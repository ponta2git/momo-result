import { useRef } from "react";

import {
  formatDateTime,
  formatDecimal,
  formatInteger,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisMatchLink } from "@/features/seriesComparison/navigation/SeriesAnalysisMatchLink";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import type { ReviewCitation } from "@/shared/api/seriesAnalysis";
import { formatSeriesMatchIndex } from "@/shared/domain/matchLabels";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Dialog } from "@/shared/ui/feedback/Dialog";
import { contentText } from "@/shared/ui/typography";

const precise = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 4 });

function GroupMeans({ groups, unit }: Pick<ReviewCitation, "groups" | "unit">) {
  const means = groups.flatMap(({ mean }) => (mean === null ? [] : [mean]));
  const rounded = new Set(means.map(formatDecimal)).size < new Set(means).size;
  const format = rounded ? precise.format : formatDecimal;
  const indistinct = rounded && new Set(means.map(format)).size < new Set(means).size;
  return (
    <>
      <dl className="grid gap-1">
        {groups.map(({ label, count, mean }) => (
          <div
            key={label}
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3"
          >
            <dt>
              {label}（{formatInteger(count)}戦）
            </dt>
            <dd>{mean === null ? "比較できません" : `平均 ${format(mean)}${unit}`}</dd>
          </div>
        ))}
      </dl>
      {indistinct ? <p className={contentText.supporting}>丸めると同じ値になります。</p> : null}
    </>
  );
}

export function ReviewEvidence({
  identity,
  title,
  description,
  refs,
  citations,
  limitations,
}: {
  identity: string;
  title: string;
  description: string;
  refs: string[];
  citations: ReviewCitation[];
  limitations: string;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const returned =
    navigation?.returnedMatch?.dialog === identity ? navigation.returnedMatch : undefined;
  const initialFocus = useRef<HTMLAnchorElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      title={title}
      description={description}
      finalFocus={trigger}
      initialFocus={returned ? initialFocus : undefined}
      open={returned ? true : undefined}
      onOpenChange={(open) => {
        if (returned && !open) navigation?.dismissReturnedMatch();
      }}
      trigger={
        <Button size="sm" variant="quiet" ref={trigger}>
          {title === "保留の根拠" ? "保留の根拠を見る" : title}
        </Button>
      }
    >
      <div className={cn(contentText.body, "grid min-w-0 gap-5 wrap-anywhere tabular-nums")}>
        {citations
          .filter(({ id }) => refs.includes(id))
          .map(({ id, label, comparison, groups, unit, examples }) => (
            <section className="grid min-w-0 gap-2" key={id} aria-label={label}>
              <h3 className={contentText.compactPrimary}>{label}</h3>
              <p>{comparison}</p>
              {groups.length > 0 ? <GroupMeans groups={groups} unit={unit} /> : null}
              {examples.map(
                ({
                  kind,
                  matchId,
                  matchIndex,
                  playedAt,
                  rank,
                  value,
                  opponentRank,
                  opponentValue,
                }) => {
                  const indexLabel = formatSeriesMatchIndex(matchIndex);
                  const focused =
                    returned?.citationId === id &&
                    returned.matchId === matchId &&
                    returned.kind === kind;
                  return (
                    <div
                      key={`${kind}:${matchId}`}
                      className="grid min-w-0 gap-1 border-t border-border pt-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-x-3">
                        <h4 className={contentText.heading}>
                          {kind === "support" ? "傾向に沿う例" : "反例"}
                        </h4>
                        <SeriesAnalysisMatchLink
                          ariaLabel={`${indexLabel}の試合結果を開く`}
                          presentation="text"
                          matchId={matchId}
                          ref={focused ? initialFocus : undefined}
                          onNavigate={() =>
                            navigation?.rememberReviewMatch({
                              dialog: identity,
                              citationId: id,
                              matchId,
                              kind,
                            })
                          }
                        >
                          {indexLabel}の試合結果を開く
                        </SeriesAnalysisMatchLink>
                      </div>
                      <p className={contentText.supporting}>{formatDateTime(playedAt)}</p>
                      <p>
                        本人は{formatDecimal(value)}
                        {unit}（最終{rank}位）
                      </p>
                      {opponentValue !== null && opponentRank !== null ? (
                        <p>
                          相手は{formatDecimal(opponentValue)}
                          {unit}（最終{opponentRank}位）
                        </p>
                      ) : null}
                    </div>
                  );
                },
              )}
            </section>
          ))}
        <div className="grid gap-1">
          <h3 className={contentText.heading}>この記録から分かる範囲</h3>
          <p>{limitations}</p>
        </div>
      </div>
    </Dialog>
  );
}
