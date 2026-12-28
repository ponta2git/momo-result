import { ArrowRight, Columns2, GitFork, List, MoveRight } from "lucide-react";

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

const indicators = {
  branch: GitFork,
  tradeoff: Columns2,
  single: MoveRight,
  list: List,
} satisfies Record<ReviewProposal["presentation"], typeof ArrowRight>;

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
  // The worker accepts equivalent endings such as 「とき」 and 「場合」 for tradeoffs.
  // Keep the first condition as supplied instead of normalizing the text again.
  const sharedWhen = compare || (list && actions.every(({ when }) => when === first?.when));
  const sharedGoal = list && actions.every(({ goal }) => goal === first?.goal);
  const title = headings[presentation];
  const Icon = indicators[presentation];
  const showQuestion = question !== proposal.headline && question !== title;
  const sharedSwitch =
    actions.length > 1 && actions.every((action) => action.switch === first?.switch);
  const details = compare ? "利点と手番直後の判断" : "得失と手番直後の判断";
  return (
    <section aria-label={title} className="@container/choices grid min-w-0 gap-3">
      <h3 className={cn(contentText.primary, "text-balance")}>{showQuestion ? question : title}</h3>
      {showQuestion ? (
        <p className={cn(contentText.heading, "flex items-center gap-2")}>
          <Icon aria-hidden="true" className="size-4 shrink-0 text-text-secondary" />
          {title}
        </p>
      ) : null}
      {sharedWhen && first && first.when !== question && first.when !== proposal.headline ? (
        <ActionFact label="共通の場面" value={first.when} />
      ) : null}
      {sharedGoal && first ? <ActionFact label="共通の狙い" value={first.goal} /> : null}
      {list && !sharedWhen && !sharedGoal ? (
        <p>複数の条件が同時に当てはまるときは、何を優先するかで手を選びます。</p>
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
          // Branches answer the question by condition. Tradeoffs share a situation
          // and lists may overlap, so distinguish the latter two by their goals.
          const showWhen =
            !sharedWhen && action.when !== question && action.when !== proposal.headline;
          const criterion =
            compare || (list && !sharedGoal) ? action.goal : showWhen ? action.when : undefined;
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
              {criterion && criterion !== action.choose ? (
                <h4 className={cn(contentText.heading, "text-balance")}>{criterion}</h4>
              ) : null}
              {list && showWhen && action.when !== criterion && action.when !== action.choose ? (
                <ActionFact label="場面" value={action.when} />
              ) : null}
              <p className={contentText.compactPrimary}>{action.choose}</p>
              {compare ? <ActionFact label="引き受けるリスク" value={action.concession} /> : null}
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
                    ...(compare || list || action.goal === action.choose
                      ? []
                      : [{ id: "goal", label: "狙い", value: action.goal }]),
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
