import { ArrowRight } from "lucide-react";

import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { ReviewEvidence } from "@/features/seriesComparison/page/SeriesAnalysisReviewEvidence";
import type { ReviewCitation, ReviewProposal } from "@/shared/api/seriesAnalysis";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { FactList } from "@/shared/ui/data/FactList";
import { contentText } from "@/shared/ui/typography";

const headings = {
  branch: "状況で選ぶ手",
  tradeoff: "目的ごとの得失を比べる",
  single: "試してみる手",
  list: "選べる手",
} satisfies Record<ReviewProposal["presentation"], string>;

export function ReviewChoices({
  proposal,
  citations,
  identity,
  description,
}: {
  proposal: ReviewProposal;
  citations: ReviewCitation[];
  identity: string;
  description: string;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const { actions, presentation } = proposal;
  const compare = presentation === "tradeoff";
  const branch = presentation === "branch";
  return (
    <section aria-label={headings[presentation]} className="@container/choices grid min-w-0 gap-2">
      <h3 className={cn(contentText.heading, "flex items-center gap-2")}>
        {branch || compare ? (
          <svg
            aria-hidden="true"
            className="size-5 shrink-0 text-text-secondary"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path
              d={
                branch
                  ? "M2 3v11q0 2 2 2h12m-14-12q0 2 2 2h12m-3-3 3 3-3 3m0 4 3 3-3 3"
                  : "M2 3h16v14H2zM2 8h16M2 13h16M10 3v14"
              }
            />
          </svg>
        ) : null}
        {headings[presentation]}
      </h3>
      {compare ? <p>{actions[0]?.when}</p> : null}
      <ul
        className={cn(
          "grid min-w-0",
          compare
            ? "gap-x-5 gap-y-2 border-y border-border @sm/choices:grid-cols-2"
            : branch
              ? "ml-2"
              : "divide-y divide-border",
        )}
      >
        {actions.map((action, index) => {
          const actionKey = `${identity}:action:${index}`;
          return (
            <li
              key={actionKey}
              className={cn(
                "relative min-w-0",
                compare &&
                  "row-span-4 grid grid-rows-subgrid border-t border-border py-3 first:border-0 @sm/choices:border-0",
                branch && "pl-5",
              )}
            >
              {branch ? (
                <span aria-hidden="true" className="absolute top-0 left-0 w-5">
                  <span className="absolute top-0 left-0 h-5 border-l border-border-strong" />
                  <ArrowRight className="absolute top-3 -left-px size-4 text-text-secondary" />
                </span>
              ) : null}
              {branch && index === 0 ? (
                <span
                  aria-hidden="true"
                  className="absolute top-5 bottom-0 left-0 border-l border-border-strong"
                />
              ) : null}
              {compare ? (
                <>
                  <h4 className={contentText.compactPrimary}>{action.goal}</h4>
                  <p>
                    <span className={cn(contentText.supporting, "block")}>選ぶ手</span>
                    {action.choose}
                  </p>
                  <p>
                    <span className={cn(contentText.supporting, "block")}>引き受けるリスク</span>
                    {action.concession}
                  </p>
                </>
              ) : null}
              <Disclosure
                defaultOpen={navigation?.isReviewExpanded(actionKey)}
                onOpenChange={(open) => navigation?.rememberReviewExpanded(actionKey, open)}
                panelPadding="sm"
                summary={
                  compare ? (
                    <span>
                      利点と手番直後の判断<span className="sr-only">（{action.goal}）</span>
                    </span>
                  ) : (
                    <span className="grid gap-1">
                      <span className={contentText.body}>{action.when}</span>
                      <span className={contentText.compactPrimary}>{action.choose}</span>
                      <span className={contentText.supporting}>得失と手番直後の判断</span>
                    </span>
                  )
                }
              >
                <FactList
                  ariaLabel={`${action.choose}の詳しい判断`}
                  items={[
                    ...(compare ? [] : [{ id: "goal", label: "狙い", value: action.goal }]),
                    { id: "benefit", label: "利点", value: action.benefit },
                    ...(compare
                      ? []
                      : [{ id: "risk", label: "引き受けるリスク", value: action.concession }]),
                    { id: "watch", label: "手番の直後", value: action.watch },
                    { id: "switch", label: "手を変える目安", value: action.switch },
                  ]}
                />
                <ReviewEvidence
                  title="この手の根拠"
                  identity={actionKey}
                  description={`${description}・${action.choose}`}
                  refs={action.refs}
                  citations={citations}
                  limitations={proposal.limitations}
                />
              </Disclosure>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
