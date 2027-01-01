import { ArrowLeftRight } from "lucide-react";
import { useId, useMemo } from "react";

import type { SeriesAnalysisSelection } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { outlookStanding } from "@/features/seriesComparison/outlook/outlookPresentation";
import { buildOutlookComparisonView } from "@/features/seriesComparison/outlook/outlookProjections";
import { initialOutlookHorizon } from "@/features/seriesComparison/outlook/outlookWorkspaceState";
import { OutlookComparisonLayout } from "@/features/seriesComparison/outlook/workspace/OutlookWorkspaceLayout";
import type { SeriesAnalysisOutlookSummary } from "@/shared/api/seriesAnalysis";
import { orderFixedMembers } from "@/shared/domain/members";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { IconButton } from "@/shared/ui/actions/IconButton";
import { cn } from "@/shared/ui/cn";
import { SelectField } from "@/shared/ui/forms/SelectField";
import { contentText } from "@/shared/ui/typography";

/** Who is compared and where they stand now. It reads only the summary and the URL selection. */
export function OutlookComparisonRow({
  summary,
  selection,
  onMemberChange,
  onPairChange,
}: {
  summary: SeriesAnalysisOutlookSummary;
  selection: SeriesAnalysisSelection;
  onMemberChange?: ((role: "focus" | "rival", memberId: string) => void) | undefined;
  onPairChange?: ((focusMemberId: string, rivalMemberId: string) => void) | undefined;
}) {
  const { memberIds, names, displayRoles, cumulative } = useMemo(
    () => buildOutlookComparisonView(summary, selection.focusMemberId, selection.rivalMemberId),
    [summary, selection.focusMemberId, selection.rivalMemberId],
  );
  const resetHint = useId();
  const { averages, standing } = outlookStanding(cumulative, names);
  return (
    <OutlookComparisonLayout
      people={([0, 1] as const).map((role) => (
        <SelectField
          aria-describedby={resetHint}
          key={role}
          label={role === 0 ? "注目する人" : "比較する相手"}
          value={memberIds[role]}
          options={orderFixedMembers(summary.players).map((player) => ({
            label: player.displayName,
            value: player.memberId,
            disabled: player.memberId === memberIds[role === 0 ? 1 : 0],
          }))}
          onValueChange={(id) => onMemberChange?.(role === 0 ? "focus" : "rival", id)}
        />
      ))}
      swap={
        <IconButton
          variant="quiet"
          icon={<ArrowLeftRight className="rotate-90 @min-[20.75rem]/pair:rotate-0" />}
          aria-label="注目する人と比較する相手を入れ替える"
          aria-describedby={resetHint}
          tooltip="入れ替える"
          onClick={() => onPairChange?.(memberIds[1], memberIds[0])}
        />
      }
      hint={
        <p id={resetHint} className={cn(contentText.supporting, "text-balance")}>
          変更・入れ替えで、2人の平均は直近の成績に、目標は{initialOutlookHorizon}戦に戻ります。
        </p>
      }
      standing={
        <div className="grid min-w-0 gap-2">
          <p className={contentText.supporting}>
            {selection.seasonMasterId ? "今のシーズン総合平均" : "今の総合平均"}（
            {summary.scope.matchCount}戦）
          </p>
          <p
            className={cn(
              contentText.body,
              "flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1 tabular-nums",
            )}
          >
            {displayRoles.map(({ memberId, role }) => (
              <span key={memberId} className="inline-flex items-center">
                <MemberSequenceLabel memberId={memberId}>{names[role]}</MemberSequenceLabel>
                <span className="ml-1.5">{averages[role]}位</span>
              </span>
            ))}
            <span className="text-text-primary">{standing}</span>
          </p>
        </div>
      }
    />
  );
}
