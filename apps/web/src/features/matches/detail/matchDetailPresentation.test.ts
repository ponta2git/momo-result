// @vitest-environment node
import { describe, expect, it } from "vitest";

import { buildMatchFeatureBadges } from "@/features/matches/detail/matchDetailPresentation";
import type { SeriesAnalysisMatchContextV3 } from "@/shared/api/seriesAnalysis";
type AnalysisFeature = NonNullable<SeriesAnalysisMatchContextV3["match"]>["features"][number];

function feature(
  featureCode: AnalysisFeature["featureCode"],
  tone: AnalysisFeature["tone"] = "neutral",
): AnalysisFeature {
  return { evidence: [], featureCode, memberIds: [], priority: 1, source: "match", tone };
}

describe("match detail feature badges", () => {
  it("maps every worker-selected feature in artifact order without reprioritizing", () => {
    const badges = buildMatchFeatureBadges({
      features: [
        feature("asset_blowout", "notice"),
        feature("close_finish"),
        feature("ginji_storm", "notice"),
        feature("negative_assets", "notice"),
        feature("no_destination"),
        feature("revenue_top_no_win"),
      ],
    });

    expect(badges).toMatchObject([
      { id: "asset_blowout", label: "大差", tone: "notice" },
      { id: "close_finish", label: "接戦", tone: "neutral" },
      { id: "ginji_storm", label: "スリの銀次多発", tone: "notice" },
      { id: "negative_assets", label: "借金あり", tone: "notice" },
      { id: "no_destination", label: "目的地0回の社長あり", tone: "neutral" },
      { id: "revenue_top_no_win", label: "物件収益ねじれ", tone: "neutral" },
    ]);
  });

  it("does not derive fallback badges from the mutable match record", () => {
    expect(buildMatchFeatureBadges({ features: undefined })).toEqual([]);
  });
});
