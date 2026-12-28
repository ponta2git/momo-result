import type { components } from "@/shared/api/generated";

export type SeriesComparisonReviewV3 = components["schemas"]["SeriesAnalysisReviewV3Response"];
export type ReviewPlayer = SeriesComparisonReviewV3["players"][number];
export type ReviewReading = NonNullable<ReviewPlayer["current"]>;
export type ReviewProposal = Extract<ReviewReading["answer"], { status: "proposal" }>;
export type ReviewCitation = ReviewReading["citations"][number];
