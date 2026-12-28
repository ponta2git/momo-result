import { ArrowRight } from "lucide-react";

import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { ReviewEvidence } from "@/features/seriesComparison/page/SeriesAnalysisReviewEvidence";
import type { ReviewCitation, ReviewProposal } from "@/shared/api/seriesAnalysis";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { FactList } from "@/shared/ui/data/FactList";
import { contentText } from "@/shared/ui/typography";

const headings = {
  branch: "状況で使い分ける手",
  tradeoff: "目的ごとの得失を比べる",
  single: "試してみる手",
  list: "選べる手",
} satisfies Record<ReviewProposal["presentation"], string>;

function ActionFact({ label, value }: { label: string; value: string }) {
  return (
    <p className="grid min-w-0 gap-0.5">
      <span className={contentText.supporting}>{label}</span>
      <span>{value}</span>
    </p>
  );
}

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
  const { actions, presentation, question } = proposal;
  const compare = presentation === "tradeoff";
  const branch = presentation === "branch";
  const list = presentation === "list";
  const first = actions[0];
  const sharedWhen = compare || (list && actions.every(({ when }) => when === first?.when));
  const sharedSwitch =
    actions.length > 1 && actions.every((action) => action.switch === first?.switch);
  const details = compare ? "利点と手番直後の判断" : "得失と手番直後の判断";
  return (
    <section aria-label={headings[presentation]} className="@container/choices grid min-w-0 gap-2">
      <h3 className={cn(contentText.heading, "flex min-w-0 items-start gap-2 text-pretty")}>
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
        {compare ? headings.tradeoff : question}
      </h3>
      {compare ? <p>{question}</p> : null}
      {sharedWhen && first && first.when !== question ? (
        <ActionFact label="共通の場面" value={first.when} />
      ) : null}
      {list && !sharedWhen ? (
        <p>
          複数の条件が同時に当てはまるときは、何を優先するか、どこで手を変えるかを比べましょう。
        </p>
      ) : null}
      <ul
        className={cn(
          "grid min-w-0 gap-y-2",
          compare
            ? "gap-x-5 border-y border-border @sm/choices:grid-cols-2"
            : branch
              ? "ml-2 gap-y-0"
              : "divide-y divide-border",
        )}
      >
        {actions.map((action, index) => {
          const actionKey = `${identity}:action:${index}`;
          return (
            <li
              key={actionKey}
              className={cn(
                "relative grid min-w-0 content-start gap-2 pt-2",
                compare &&
                  "grid-rows-subgrid border-t border-border py-3 first:border-0 @sm/choices:border-0",
                compare && (sharedSwitch ? "row-span-4" : "row-span-5"),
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
                  <ActionFact label="選ぶ手" value={action.choose} />
                  <ActionFact label="引き受けるリスク" value={action.concession} />
                </>
              ) : (
                <>
                  {sharedWhen || action.when === question ? null : <p>{action.when}</p>}
                  <h4 className={contentText.compactPrimary}>{action.choose}</h4>
                  {list ? <ActionFact label="優先すること" value={action.goal} /> : null}
                </>
              )}
              {sharedSwitch ? null : <ActionFact label="手を変える目安" value={action.switch} />}
              <Disclosure
                defaultOpen={navigation?.isReviewExpanded(actionKey)}
                onOpenChange={(open) => navigation?.rememberReviewExpanded(actionKey, open)}
                panelPadding="sm"
                summary={details}
                ariaLabel={`${details}（${compare ? action.goal : action.choose}）`}
              >
                <FactList
                  ariaLabel={`${action.choose}の詳しい判断`}
                  items={[
                    ...(compare || list ? [] : [{ id: "goal", label: "狙い", value: action.goal }]),
                    { id: "benefit", label: "利点", value: action.benefit },
                    ...(compare
                      ? []
                      : [{ id: "risk", label: "引き受けるリスク", value: action.concession }]),
                    { id: "watch", label: "手番直後の判断", value: action.watch },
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
      {sharedSwitch && first ? <ActionFact label="手を変える目安" value={first.switch} /> : null}
    </section>
  );
}
