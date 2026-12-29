import { describe, expect, it } from "vitest";

import { reviewFigure } from "@/features/seriesComparison/model/reviewFigure";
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
    expect(reviewFigure(reading, 8)?.choice).toBe(chosen);
    expect(reviewFigure(reading, 7)).toBeUndefined();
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
      expect(reviewFigure(reading, 8)).toBeUndefined();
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
      expect(reviewFigure(reading, 8)).toBeUndefined();
    }
    figure.revenueRanks = [first, second, last];
    positive.mean = 1.5 + Number.EPSILON;
    expect(reviewFigure(reading, 8)?.distribution).toHaveLength(3);
    positive.mean = 1.501;
    expect(reviewFigure(reading, 8)).toBeUndefined();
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
    expect(reviewFigure(reading, 8)?.distribution).toEqual([]);
  });
  it("keeps a lower minus count favorable and never attaches revenue rows to it", () => {
    const { reading, citation, figure, chosen, other, shop } = sample();
    citation.unit = "回";
    figure.metrics = [{ ...chosen, metric: "M" }, { ...other, metric: "R" }, shop];
    expect(reviewFigure(reading, 8)).toBeUndefined();
    figure.revenueRanks = [];
    expect(reviewFigure(reading, 8)?.choice.metric).toBe("M");
    delete citation.figure;
    expect(reviewFigure(reading, 8)).toBeUndefined();
  });
});
