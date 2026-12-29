import { useRef, useState } from "react";
import type { Ref } from "react";

import {
  formatDateTime,
  formatDecimal,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { SeriesAnalysisMatchLink } from "@/features/seriesComparison/navigation/SeriesAnalysisMatchLink";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import {
  GroupMeans,
  individualUnit,
} from "@/features/seriesComparison/page/SeriesAnalysisReviewComparison";
import { ReviewDisclosure } from "@/features/seriesComparison/page/SeriesAnalysisReviewDisclosure";
import type { ReviewCitation } from "@/shared/api/seriesAnalysis";
import { formatSeriesMatchIndex } from "@/shared/domain/matchLabels";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Dialog } from "@/shared/ui/feedback/Dialog";
import { contentText } from "@/shared/ui/typography";

function Comparison({
  citation,
  identity,
  initialFocus,
}: {
  citation: ReviewCitation;
  identity: string;
  initialFocus: Ref<HTMLAnchorElement>;
}) {
  const detailId = `${identity}:comparison:${citation.id}`;
  // Rust owns the wording, signs and denominators. A blank line separates
  // the optional breakdown from the conclusions that must remain visible.
  const [summary, ...details] = citation.comparison.split("\n\n");
  const lines = [...details.join("\n").matchAll(/[^\n]+/gu)];
  return (
    <section className="grid min-w-0 gap-3" aria-label={citation.label}>
      <div className="grid min-w-0 gap-1">
        <h3 className={contentText.compactPrimary}>{citation.label}</h3>
        <p className="whitespace-pre-line">{summary}</p>
      </div>
      {citation.groups.length > 0 ? <GroupMeans citation={citation} /> : null}
      {(["support", "counter"] as const).map((kind) => (
        <ExampleGroup
          key={kind}
          citation={citation}
          identity={identity}
          kind={kind}
          initialFocus={initialFocus}
        />
      ))}
      {lines.length > 0 ? (
        <ReviewDisclosure
          summary="比較の内訳"
          ariaLabel={`比較の内訳（${citation.label}）`}
          detailId={detailId}
          panelPadding="sm"
          presentation="framed"
        >
          <div className="grid min-w-0 gap-2">
            {lines.map((line) => (
              <p key={line.index}>{line[0]}</p>
            ))}
          </div>
        </ReviewDisclosure>
      ) : null}
    </section>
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
  const [openedByTrigger, setOpenedByTrigger] = useState(false);
  const initialFocus = useRef<HTMLAnchorElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      title={title}
      description={description}
      finalFocus={trigger}
      initialFocus={returned ? initialFocus : undefined}
      open={openedByTrigger || returned !== undefined}
      onOpenChange={(open) => {
        setOpenedByTrigger(open);
        if (returned && !open) navigation?.dismissReturnedMatch();
      }}
      trigger={
        <Button size="sm" variant="quiet" ref={trigger}>
          {title === "保留の根拠" ? "保留の根拠を見る" : title}
        </Button>
      }
    >
      <div
        className={cn(
          contentText.body,
          "grid min-w-0 gap-5 text-pretty wrap-anywhere tabular-nums",
        )}
      >
        {citations
          .filter(({ id }) => refs.includes(id))
          .map((citation) => (
            <Comparison
              key={citation.id}
              citation={citation}
              identity={identity}
              initialFocus={initialFocus}
            />
          ))}
        <div className="grid gap-1">
          <h3 className={contentText.heading}>この記録から分かる範囲</h3>
          <p>{limitations}</p>
        </div>
      </div>
    </Dialog>
  );
}

function ExampleGroup({
  citation,
  kind,
  identity,
  initialFocus,
}: {
  citation: ReviewCitation;
  kind: ReviewCitation["examples"][number]["kind"];
  identity: string;
  initialFocus: Ref<HTMLAnchorElement>;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const returned = navigation?.returnedMatch;
  const examples = citation.examples.filter((example) => example.kind === kind);
  if (examples.length === 0) return null;
  const paired = examples.length === 2;
  const title =
    kind === "support"
      ? paired
        ? "傾向に沿う組み合わせ"
        : "傾向に沿う例"
      : paired
        ? "逆の結果になった組み合わせ"
        : "反例";
  const unit = individualUnit(citation.unit);
  return (
    <div
      role="group"
      aria-label={title}
      className={cn(
        "@container/examples grid min-w-0 gap-2",
        kind === "counter" && "border-t border-border pt-3",
      )}
    >
      <h4 className={contentText.heading}>{title}</h4>
      <ul className={cn("grid min-w-0 gap-x-2 gap-y-3", paired && "@3xs/examples:grid-cols-2")}>
        {examples.map(
          ({ matchId, matchIndex, playedAt, rank, value, opponentRank, opponentValue }, index) => {
            const indexLabel = formatSeriesMatchIndex(matchIndex);
            const focused =
              returned?.dialog === identity &&
              returned.citationId === citation.id &&
              returned.matchId === matchId &&
              returned.kind === kind;
            // Rust returns each pair in the same order as its two aggregate groups.
            const group =
              paired && citation.groups.length === 2 ? citation.groups[index] : undefined;
            return (
              <li key={matchId} className="grid min-w-0 content-start justify-items-start gap-1">
                {group ? <p className={contentText.heading}>{group.label}</p> : null}
                <p>
                  {paired && opponentValue === null ? null : "本人は"}
                  {formatDecimal(value)}
                  {unit}
                  <span className="inline-block">（最終{rank}位）</span>
                </p>
                {opponentValue !== null && opponentRank !== null ? (
                  <p>
                    相手は{formatDecimal(opponentValue)}
                    {unit}
                    <span className="inline-block">（最終{opponentRank}位）</span>
                  </p>
                ) : null}
                <p className={contentText.supporting}>{formatDateTime(playedAt)}</p>
                <SeriesAnalysisMatchLink
                  ariaLabel={`${indexLabel}の試合結果を開く`}
                  presentation="text"
                  matchId={matchId}
                  ref={focused ? initialFocus : undefined}
                  onNavigate={() =>
                    navigation?.rememberReviewMatch({
                      dialog: identity,
                      citationId: citation.id,
                      matchId,
                      kind,
                    })
                  }
                >
                  {indexLabel}の試合結果{paired ? null : "を開く"}
                </SeriesAnalysisMatchLink>
              </li>
            );
          },
        )}
      </ul>
    </div>
  );
}
