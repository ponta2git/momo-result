import {
  directionLabel,
  formatRankDistance,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { cn } from "@/shared/ui/cn";
import { compactBadgeClass, badgeToneClass } from "@/shared/ui/status/badgeRecipes";

export type ChangeDirection =
  | "declined"
  | "first_observation"
  | "improved"
  | "unavailable"
  | "unchanged";

export function ChangeBadge({
  direction,
  magnitude,
}: {
  direction: ChangeDirection;
  magnitude: number | null;
}) {
  const value =
    (direction === "improved" || direction === "declined") && magnitude !== null && magnitude !== 0
      ? `${formatRankDistance(magnitude)} `
      : "";
  return (
    <span className={cn(compactBadgeClass, "w-fit tabular-nums", changeTone(direction))}>
      {value}
      {directionLabel(direction)}
    </span>
  );
}

export function deltaDirection(value: number | null): ChangeDirection {
  if (value === null) return "unavailable";
  if (value < 0) return "improved";
  if (value > 0) return "declined";
  return "unchanged";
}

export function rankDeltaLabel(delta: number | null): string {
  if (delta === null) return "初戦";
  if (delta === 0) return "維持";
  return `${delta < 0 ? -delta : delta}位・${delta < 0 ? "改善" : "後退"}`;
}

/** Improvement and decline keep the analysis colors; only their border and surface override the recipe. */
function changeTone(direction: ChangeDirection): string {
  if (direction === "improved") {
    return "border-analysis-positive/45 bg-analysis-positive/10";
  }
  if (direction === "declined") {
    return "border-analysis-negative/45 bg-analysis-negative/10";
  }
  return badgeToneClass.neutral;
}
