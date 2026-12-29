import type { ReviewCitation, ReviewReading } from "@/shared/api/seriesAnalysis";

type Figure = NonNullable<ReviewCitation["figure"]>;
export type ReviewMetric = Figure["metrics"][number];

// Same eligible metrics as the standard conditions. Never compare across different splits.
const candidates = new Map([
  ["H1", "DMS"],
  ["H2", "RMS"],
  ["H3", "RDM"],
  ["H4", "RMS"],
  ["H5", "RDM"],
  ["H6", "RMS"],
  ["H7", "RDM"],
  ["H8", "RD"],
]);

function validCount(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function rankRows(
  rows: Figure["revenueRanks"],
  selected: ReviewMetric,
  positive: ReviewCitation["groups"][number],
  negative: ReviewCitation["groups"][number],
) {
  if (selected.metric !== "R") return rows.length === 0 ? [] : undefined;
  let prior = 0;
  let podiums = 0;
  let others = 0;
  let podiumSum = 0;
  let otherSum = 0;
  let favorable = 0;
  let tied = 0;
  const distribution = [];
  for (const { rank, counts } of rows) {
    const [first, second, third, fourth] = counts;
    if (
      !Number.isInteger(2 * rank) ||
      rank < 1 ||
      rank > 4 ||
      rank <= prior ||
      counts.length !== 4 ||
      !counts.every(validCount) ||
      first === undefined ||
      second === undefined ||
      third === undefined ||
      fourth === undefined
    )
      return;
    const podium = first + second;
    const other = third + fourth;
    const total = podium + other;
    if (total === 0) return;
    // In ascending revenue rank order, all earlier podiums beat this row's non-podiums.
    favorable += podiums * other;
    tied += podium * other;
    podiums += podium;
    others += other;
    podiumSum += rank * podium;
    otherSum += rank * other;
    prior = rank;
    distribution.push({ rank, counts, total, podium, rate: total >= 3 ? podium / total : null });
  }
  if (
    podiums !== positive.count ||
    others !== negative.count ||
    selected.favorable !== favorable ||
    selected.tied !== tied ||
    positive.mean === null ||
    negative.mean === null ||
    Math.abs(podiumSum / podiums - positive.mean) > 1e-9 ||
    Math.abs(otherSum / others - negative.mean) > 1e-9
  )
    return;
  return distribution.filter((row) => row.rate !== null).length >= 2 ? distribution : [];
}

export function reviewFigure({ answer, citations }: ReviewReading, matchCount: number) {
  const [citation] = citations;
  if (
    answer.status !== "proposal" ||
    !answer.observation.trim() ||
    !citation?.figure ||
    citations.length !== 1 ||
    answer.evidence.length !== 1 ||
    answer.evidence[0] !== citation.id ||
    !citation.label.trim() ||
    !citation.comparison.trim()
  )
    return;
  const {
    id,
    label,
    groups,
    unit,
    figure: { metrics, revenueRanks },
  } = citation;
  const [positive, negative] = groups;
  const win = id === "H1";
  if (
    groups.length !== 2 ||
    !positive ||
    !negative ||
    positive.label !== (win ? "優勝" : "入賞") ||
    negative.label !== (win ? "優勝以外" : "下位") ||
    !groups.every(
      (g) =>
        validCount(g.count) &&
        g.count >= 3 &&
        g.mean !== null &&
        Number.isFinite(g.mean) &&
        g.mean >= 0,
    ) ||
    positive.count + negative.count < 8 ||
    positive.count + negative.count > matchCount
  )
    return;

  const pairs = positive.count * negative.count;
  const choice = selectedMetric(id, metrics, pairs);
  if (
    !choice ||
    unit !== (choice.metric === "R" ? "位" : "回") ||
    positive.mean === null ||
    negative.mean === null
  )
    return;
  const lowerIsBetter = choice.metric === "R" || choice.metric === "M";
  if (lowerIsBetter ? positive.mean >= negative.mean : positive.mean <= negative.mean) return;
  const distribution = rankRows(revenueRanks, choice, positive, negative);
  if (!distribution) return;
  return { label, win, positive, negative, pairs, metrics, distribution, choice };
}

function selectedMetric(id: string, metrics: ReviewMetric[], pairs: number) {
  const expected = candidates.get(id);
  const selected = metrics.filter((row) => row.decision === "selected");
  const [choice] = selected;
  if (
    !expected ||
    expected.length !== metrics.length ||
    new Set(metrics.map((row) => row.metric)).size !== metrics.length ||
    !Number.isSafeInteger(pairs) ||
    !metrics.every(
      ({ metric, favorable, tied, unfavorable }) =>
        expected.includes(metric) &&
        [favorable, tied, unfavorable].every(validCount) &&
        favorable + tied + unfavorable === pairs,
    ) ||
    selected.length !== 1 ||
    !choice
  )
    return;
  // Check the published relationships in exact pair counts, not rounded percentages.
  const best = choice.favorable - choice.unfavorable;
  if (
    best <= 0 ||
    metrics.some(
      (row) =>
        (row.decision === "tie_break" && row.favorable - row.unfavorable !== best) ||
        (row.decision === "weaker" && row.favorable - row.unfavorable >= best),
    )
  )
    return;
  return choice;
}
