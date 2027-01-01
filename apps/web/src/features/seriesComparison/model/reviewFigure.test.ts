import { describe, expect, it } from "vitest";

import { reviewPresentation } from "@/features/seriesComparison/model/reviewFigure";
import { makeSeriesAnalysisReview, setRevenueComparison } from "@/test/msw/seriesAnalysisFixtures";

function sample() {
  const reading = makeSeriesAnalysisReview().players[0]?.current;
  if (!reading) throw new Error("Missing reading");
  setRevenueComparison(reading);
  const citation = reading.citations[0];
  const figure = citation?.figure;
  const [chosen, other, shop] = figure?.metrics ?? [];
  const [first, second, last] = figure?.revenueRanks ?? [];
  const [positive, negative] = citation?.groups ?? [];
  if (
    !citation ||
    !figure ||
    !chosen ||
    !other ||
    !shop ||
    !positive ||
    !negative ||
    !first ||
    !second ||
    !last
  )
    throw new Error("Missing distribution");
  return {
    reading,
    citation,
    figure,
    chosen,
    other,
    shop,
    first,
    second,
    last,
    positive,
    negative,
  };
}

describe("reviewFigure", () => {
  it("keeps the published tie and does not let a positive pair gap override a rejected mean", () => {
    const { reading, figure, chosen, other, shop } = sample();
    figure.metrics = [{ ...chosen, metric: shop.metric, decision: "tie_break" }, other, chosen];
    expect(reviewPresentation(reading, 8)?.figure?.choice).toBe(chosen);
    expect(reviewPresentation(reading, 7)).toBeUndefined();
  });
  it("rejects mixed or incomplete candidates, contradictory choices and invalid pair totals", () => {
    const { reading, figure, chosen, other, shop } = sample();
    for (const patch of [
      [chosen, other],
      [chosen, other, other],
      [chosen, other, { ...shop, metric: "D" }],
      [chosen, other, { ...shop, decision: "selected" }],
      [chosen, other, { ...shop, decision: "tie_break" }],
      [chosen, other, { ...shop, favorable: 12, unfavorable: 1 }],
      [chosen, other, { ...shop, tied: 4 }],
      [chosen, other, { ...shop, tied: -1, unfavorable: 8 }],
      [{ ...chosen, favorable: 11, tied: 3 }, other, shop],
    ] as const) {
      figure.metrics = [...patch];
      expect(reviewPresentation(reading, 8)).toBeUndefined();
    }
  });
  it("checks ordering, half-ranks, row totals, denominators and unrounded means", () => {
    const { reading, figure, positive, first, second, last } = sample();
    for (const rows of [
      [],
      [first, second],
      [second, first, last],
      [first, first, last],
      [first, second, { ...last, rank: 3.25 }],
      [first, second, last, { rank: 4, counts: [0, 0, 0, 0] }],
      [first, second, { ...last, counts: [1, 0, 0, 1] }],
      [first, second, { ...last, counts: [0, 0, 2] }],
    ]) {
      figure.revenueRanks = rows;
      expect(reviewPresentation(reading, 8)).toBeUndefined();
    }
    figure.revenueRanks = [first, second, last];
    positive.mean = 1.5 + Number.EPSILON;
    expect(reviewPresentation(reading, 8)?.figure?.distribution).toHaveLength(3);
    positive.mean = 1.501;
    expect(reviewPresentation(reading, 8)).toBeUndefined();
  });
  it("keeps the comparison alone when only one revenue rank has three or more games", () => {
    const { reading, figure, chosen, positive, negative } = sample();
    figure.revenueRanks = [
      { rank: 1, counts: [2, 0, 0, 0] },
      { rank: 2, counts: [0, 2, 2, 0] },
      { rank: 3, counts: [0, 0, 0, 2] },
    ];
    Object.assign(chosen, { favorable: 12, tied: 4, unfavorable: 0 });
    positive.mean = 1.5;
    negative.mean = 2.5;
    expect(reviewPresentation(reading, 8)?.figure?.distribution).toEqual([]);
  });
  it("keeps a lower minus count favorable and never attaches revenue rows to it", () => {
    const { reading, citation, figure, chosen, other, shop } = sample();
    citation.unit = "回";
    figure.metrics = [{ ...chosen, metric: "M" }, { ...other, metric: "R" }, shop];
    expect(reviewPresentation(reading, 8)).toBeUndefined();
    figure.revenueRanks = [];
    expect(reviewPresentation(reading, 8)?.figure?.choice.metric).toBe("M");
    delete citation.figure;
    expect(reviewPresentation(reading, 8)).toBeUndefined();
  });
});

describe("review statistics", () => {
  it.each([
    ["H1", "回", 2, 1, ["R"]],
    ["H1", "回", 1, 2, ["M", "R"]],
    ["H3", "回", 2, 1, ["D", "assets"]],
    ["H7", "回", 2, 1, ["D"]],
    ["H2", "回", 2, 1, ["S", "D"]],
    ["H2", "位", 1.5, 2, ["R", "D"]],
    ["H3", "位", 1.5, 2, ["R", "assets"]],
    ["H4", "回", 1, 2, ["M", "order"]],
    ["H5", "回", 1, 2, ["M", "ginji"]],
    ["H6", "回", 1, 2, ["M", "momentum"]],
    ["H7", "位", 1, 2, ["R", "D"]],
    ["H8", "位", 1, 2, ["R"]],
    ["H8", "回", 2, 1, ["D"]],
    ["H1", "位", 1, 2, undefined],
    ["H2", "位", 2, 1, undefined],
    ["H8", "回", 1, 2, undefined],
    ["N-S", "回", 2, 1, ["S", "shopArrival"]],
    ["P-S", "回", 2, 1, undefined],
    ["../drivers", "回", 2, 1, undefined],
  ] as const)(
    "uses only unambiguous relationships for %s / %s (%i vs %i)",
    (id, unit, a, b, expected) => {
      const { reading, citation } = sample();
      if (reading.answer.status !== "proposal") throw new Error("Missing proposal");
      reading.answer.evidence = [id];
      citation.id = id;
      citation.unit = unit;
      delete citation.figure;
      citation.groups = [
        { label: id === "H1" ? "優勝" : "入賞", count: 3, mean: a },
        { label: id === "H1" ? "優勝以外" : "下位", count: 4, mean: b },
      ];
      expect(reviewPresentation(reading, 15)?.topics).toEqual(expected);
    },
  );

  it("prefers the selected metric and deduplicates the condition", () => {
    const { reading, citation, figure, chosen, other, shop, positive, negative } = sample();
    if (reading.answer.status !== "proposal") throw new Error("Missing proposal");
    expect(reviewPresentation(reading, 15)?.topics).toEqual(["R", "D"]);
    reading.answer.evidence = ["H7"];
    citation.id = "H7";
    citation.unit = "回";
    positive.mean = 2;
    negative.mean = 1;
    figure.revenueRanks = [];
    figure.metrics = [{ ...chosen, metric: "D" }, other, { ...shop, metric: "R" }];
    expect(reviewPresentation(reading, 15)?.topics).toEqual(["D"]);
    citation.id = "H2";
    reading.answer.evidence = ["H2"];
    expect(reviewPresentation(reading, 15)).toBeUndefined();
    delete citation.figure;
    expect(reviewPresentation(reading, 15)).toBeUndefined();
  });

  it("validates the subject and the gap units without resolving opponent aliases as player ids", () => {
    const { reading, citation } = sample();
    if (reading.answer.status !== "proposal") throw new Error("Missing proposal");
    delete citation.figure;
    citation.groups = [
      { label: "相手より上位", count: 4, mean: 0.5 },
      { label: "相手より下位", count: 4, mean: -1 },
    ];
    for (const [id, unit, expected] of [
      ["X-R", "差（位）", ["R", "opponent"]],
      ["Y-S", "差（回）", ["S", "opponent"]],
      ["Z-M", "差（回）", ["M", "opponent"]],
      ["Z-D", "差（回）", ["D", "opponent"]],
      ["Z-D", "差（位）", undefined],
      ["X-R", "差（回）", undefined],
      ["A-S", "差（回）", undefined],
    ] as const) {
      citation.id = id;
      reading.answer.evidence = [id];
      citation.unit = unit;
      expect(reviewPresentation(reading, 8)?.topics).toEqual(expected);
      expect(reviewPresentation(reading, 9)).toBeUndefined();
    }
  });
});
