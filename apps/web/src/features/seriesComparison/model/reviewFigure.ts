import type { ReviewCitation, ReviewReading } from "@/shared/api/seriesAnalysis";

type Figure = NonNullable<ReviewCitation["figure"]>;
export type ReviewMetric = Figure["metrics"][number];

type Metric = ReviewMetric["metric"];
export type ReviewTopic =
  | Metric
  | "assets"
  | "order"
  | "ginji"
  | "momentum"
  | "shopArrival"
  | "opponent";

// Only the cited condition and its chosen metric are relevant. H8 combines
// two incidents, so neither incident by itself represents that condition.
const conditions = new Map<string, { metrics: Metric[]; topic?: ReviewTopic }>([
  ["H1", { metrics: ["D", "M", "S"], topic: "R" }],
  ["H2", { metrics: ["R", "M", "S"], topic: "D" }],
  ["H3", { metrics: ["R", "D", "M"], topic: "assets" }],
  ["H4", { metrics: ["R", "M", "S"], topic: "order" }],
  ["H5", { metrics: ["R", "D", "M"], topic: "ginji" }],
  ["H6", { metrics: ["R", "M", "S"], topic: "momentum" }],
  ["H7", { metrics: ["R", "D", "M"], topic: "D" }],
  ["H8", { metrics: ["R", "D"] }],
]);

function topics(metric?: Metric, condition?: ReviewTopic): ReviewTopic[] {
  const items: ReviewTopic[] = metric ? [metric] : [];
  if (condition && condition !== metric) items.push(condition);
  return items;
}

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

// Resolve the figure and the full-scope links together. A malformed figure
// must never turn into an apparently valid small-sample recommendation.
export function reviewPresentation({ answer, citations }: ReviewReading, matchCount: number) {
  const [citation] = citations;
  if (
    answer.status !== "proposal" ||
    !answer.observation.trim() ||
    !citation ||
    citations.length !== 1 ||
    answer.evidence.length !== 1 ||
    answer.evidence[0] !== citation.id ||
    !citation.label.trim() ||
    !citation.comparison.trim()
  )
    return;
  const { id, label, unit, groups, figure } = citation;
  const [positive, negative] = groups;
  if (
    groups.length !== 2 ||
    !positive ||
    !negative ||
    !validCount(matchCount) ||
    !groups.every((g) => validCount(g.count) && g.count >= 3 && Number.isFinite(g.mean)) ||
    positive.mean === null ||
    negative.mean === null
  )
    return;
  const total = positive.count + negative.count;
  if (total > matchCount || positive.mean === negative.mean) return;

  // X/Y/Z are local aliases, never member IDs. The gap already has the
  // favorable sign for the subject, including for revenue and minus stops.
  if (/^[XYZ]-[RDMS]$/u.test(id)) {
    const metric = id.slice(2) as Metric;
    if (
      figure ||
      total !== matchCount ||
      positive.label !== "相手より上位" ||
      negative.label !== "相手より下位" ||
      unit !== (metric === "R" ? "差（位）" : "差（回）") ||
      positive.mean <= negative.mean ||
      (metric === "R" && Math.max(Math.abs(positive.mean), Math.abs(negative.mean)) > 3)
    )
      return;
    return { figure: undefined, topics: topics(metric, "opponent") };
  }

  const win = id === "H1";
  if (
    positive.label !== (win ? "優勝" : "入賞") ||
    negative.label !== (win ? "優勝以外" : "下位") ||
    positive.mean < 0 ||
    negative.mean < 0
  )
    return;
  if (id === "P-S" || id === "N-S") {
    if (
      figure ||
      unit !== "回" ||
      positive.mean <= negative.mean ||
      (id === "P-S" && total !== matchCount)
    )
      return;
    return { figure: undefined, topics: topics("S", "shopArrival") };
  }
  const condition = conditions.get(id);
  if (!condition) return;
  // The Worker requires a favorable difference in the selected metric.
  // With 6–7 games it publishes no figure. Only link a metric if its unit
  // and direction leave exactly one candidate (e.g. never guess D vs S in H1).
  const lower = positive.mean < negative.mean;
  const matches = (metric: Metric) =>
    (metric === "R" ? unit === "位" : unit === "回") &&
    lower === (metric === "R" || metric === "M");
  if (total < 8) {
    if (figure || (unit === "位" && (positive.mean < 1 || negative.mean > 4))) return;
    const possible = condition.metrics.filter(matches);
    if (possible.length === 0) return;
    return {
      figure: undefined,
      topics: topics(possible.length === 1 ? possible[0] : undefined, condition.topic),
    };
  }
  if (!figure) return;
  const { metrics, revenueRanks } = figure;
  const pairs = positive.count * negative.count;
  const choice = selectedMetric(condition.metrics, metrics, pairs);
  if (!choice || !matches(choice.metric)) return;
  const distribution = rankRows(revenueRanks, choice, positive, negative);
  if (!distribution) return;
  return {
    figure: { label, win, positive, negative, pairs, metrics, distribution, choice },
    topics: topics(choice.metric, condition.topic),
  };
}

function selectedMetric(expected: Metric[], metrics: ReviewMetric[], pairs: number) {
  const selected = metrics.filter((row) => row.decision === "selected");
  const [choice] = selected;
  if (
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
