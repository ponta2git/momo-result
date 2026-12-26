import { useRef } from "react";

import {
  classificationLabel,
  formatInteger,
  playbookCategoryLabel,
  playbookConditions,
  playbookOutcomes,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type { SeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { SeriesAnalysisSectionLink } from "@/features/seriesComparison/navigation/SeriesAnalysisSectionLink";
import {
  CommonTopicEvidence,
  SeriesAnalysisReviewEvidence,
} from "@/features/seriesComparison/page/SeriesAnalysisReviewEvidence";
import { SeriesAnalysisReviewHelpDialog } from "@/features/seriesComparison/page/SeriesAnalysisReviewHelpDialog";
import {
  purposePanelId,
  purposeTabId,
} from "@/features/seriesComparison/page/SeriesComparisonAnalysisNavigation";
import { ReviewSkeleton } from "@/features/seriesComparison/page/SeriesComparisonSkeletons";
import {
  lowEvidenceStrengthWarningLabel,
  SeriesAnalysisEvidenceStrengthWarning,
} from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import type {
  SeriesAnalysisPlaybookCard,
  SeriesAnalysisPlaybookComparison,
  SeriesAnalysisPlaybookUncompared,
  SeriesComparisonReviewV3,
} from "@/shared/api/seriesAnalysis";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { PlayOrderMark } from "@/shared/matches/PlayOrderMark";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { FactList } from "@/shared/ui/data/FactList";
import { Dialog } from "@/shared/ui/feedback/Dialog";
import { Notice } from "@/shared/ui/feedback/Notice";
import { compactBadgeClass, badgeToneClass } from "@/shared/ui/status/badgeRecipes";
import { contentText } from "@/shared/ui/typography";

export function ReviewView({
  contentIdentity = "",
  loading,
  onViewChange,
  response,
  showError,
}: {
  contentIdentity?: string;
  loading: boolean;
  onViewChange: (view: SeriesAnalysisViewId, options?: { replace?: boolean }) => void;
  response: SeriesComparisonReviewV3 | undefined;
  showError: boolean;
}) {
  const navigation = useSeriesAnalysisNavigation();
  if (loading) {
    return (
      <div aria-labelledby={purposeTabId("review")} id={purposePanelId("review")} role="tabpanel">
        <div aria-label="次戦の準備を読み込み中" role="status">
          <span className="sr-only">次戦の準備を読み込み中</span>
          <ReviewSkeleton />
        </div>
      </div>
    );
  }
  if (showError || !response) {
    return (
      <Notice tone="danger" title="次戦の準備を読み込めません">
        次戦に向けた振り返りデータを取得できませんでした。
      </Notice>
    );
  }
  const playbookByPlayer = response.playbookByPlayer;
  return (
    <section
      aria-labelledby={purposeTabId("review")}
      className="grid gap-6"
      id={purposePanelId("review")}
      role="tabpanel"
    >
      <section
        aria-labelledby={
          response.commonPlaybookTopics.length > 0 ? "common-playbook-heading" : undefined
        }
        className="grid gap-2"
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          {response.commonPlaybookTopics.length > 0 ? (
            <h2 className={cn(contentText.heading, "mr-auto")} id="common-playbook-heading">
              複数人に共通する論点
            </h2>
          ) : null}
          <SeriesAnalysisReviewHelpDialog />
        </div>
        {response.commonPlaybookTopics.length > 0 ? (
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {response.commonPlaybookTopics.map((topic) => (
              <CommonTopic
                key={topic.topicId}
                identity={`${contentIdentity}:${topic.topicId}`}
                topic={topic}
                entries={playbookByPlayer.filter(({ player }) =>
                  topic.playerIds.includes(player.memberId),
                )}
              />
            ))}
          </div>
        ) : null}
      </section>
      {/* Each player spans three shared rows. The primary card row aligns every column's actions,
          and expanding one player's other hypotheses grows only the last row. */}
      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
        {playbookByPlayer.map((entry) => (
          <section
            className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-2"
            key={entry.player.memberId}
            id={`review-member-${entry.player.memberId}`}
          >
            <h2 className={contentText.heading} tabIndex={-1}>
              <MemberSequenceLabel memberId={entry.player.memberId}>
                {entry.player.displayName}
              </MemberSequenceLabel>
            </h2>
            {entry.primaryCard ? (
              <PlaybookCard
                card={entry.primaryCard}
                cardIdentity={`${contentIdentity}:${entry.primaryCard.cardId}`}
                comparisons={entry.comparisons}
                emphasis
                playerName={entry.player.displayName}
              />
            ) : (
              <div className="flex min-w-0 flex-col items-start justify-between gap-2">
                <p className={contentText.body}>今回は無理に作戦を変えず、現在の差を確認します。</p>
                <Button size="sm" variant="secondary" onClick={() => onViewChange("overview")}>
                  今の差を見る
                </Button>
              </div>
            )}
            {entry.secondaryCards.length > 0 || entry.uncompared.length > 0 ? (
              <div className="grid min-w-0 content-start gap-1 pt-4">
                {entry.secondaryCards.length > 0 ? (
                  <Disclosure
                    ariaLabel={`${entry.player.displayName}のほかの仮説`}
                    defaultOpen={navigation?.isMemberExpanded(
                      `${contentIdentity}:${entry.player.memberId}`,
                    )}
                    onOpenChange={(open) => {
                      navigation?.rememberMemberExpanded(
                        `${contentIdentity}:${entry.player.memberId}`,
                        open,
                      );
                    }}
                    panelPadding="sm"
                    summary={`ほかの仮説（${entry.secondaryCards.length}件）`}
                  >
                    <div className="grid gap-6">
                      {entry.secondaryCards.map((card) => (
                        <PlaybookCard
                          card={card}
                          cardIdentity={`${contentIdentity}:${card.cardId}`}
                          comparisons={entry.comparisons}
                          key={card.cardId}
                          playerName={entry.player.displayName}
                        />
                      ))}
                    </div>
                  </Disclosure>
                ) : null}
                {entry.uncompared.length > 0 ? (
                  <UncomparedConditionsDialog
                    key={contentIdentity}
                    conditions={entry.uncompared}
                    playerName={entry.player.displayName}
                  />
                ) : null}
              </div>
            ) : null}
          </section>
        ))}
      </div>
    </section>
  );
}

const uncomparedReasons = {
  no_matches: "該当する試合は0戦です。",
  too_few: "比較には3戦以上必要です。",
  one_sided: "結果が一方のグループに限られます。",
  insufficient_orders: "3戦以上ある番手が2つに満たず、番手を比べられません。",
  tied_orders: "3戦以上ある番手のうち、平均順位が最も悪い番手が複数あります。",
} satisfies Record<SeriesAnalysisPlaybookUncompared["reason"], string>;

function uncomparedFact({
  category,
  split,
  playOrder,
  positiveCount,
  negativeCount,
  reason,
}: SeriesAnalysisPlaybookUncompared) {
  const groups = playbookOutcomes[split];
  const counts =
    positiveCount === null || negativeCount === null || reason === "no_matches"
      ? ""
      : `${groups.positive}${formatInteger(positiveCount)}戦、${groups.negative}${formatInteger(negativeCount)}戦。`;
  const label = category === "playOrder" ? "番手" : playbookConditions[category];
  return {
    id: category,
    label:
      playOrder === null ? (
        label
      ) : (
        <span className="inline-flex flex-wrap items-center gap-x-2">
          <PlayOrderMark playOrder={playOrder} />
          <span>{playbookConditions.playOrder}</span>
        </span>
      ),
    value: counts + uncomparedReasons[reason],
  };
}

function UncomparedConditionsDialog({
  conditions,
  playerName,
}: {
  conditions: readonly SeriesAnalysisPlaybookUncompared[];
  playerName: string;
}) {
  const title = `${playerName}の比較できなかった条件`;
  return (
    <div className="justify-self-start">
      <Dialog
        title={title}
        description="試合数や番手の条件がそろわず、成績による違いを判断できなかった項目です。"
        trigger={
          <Button aria-label={title} size="sm" variant="quiet">
            比較できなかった条件
          </Button>
        }
      >
        <FactList ariaLabel="条件と比較できなかった理由" items={conditions.map(uncomparedFact)} />
      </Dialog>
    </div>
  );
}

function useEvidenceDialog(identity: string) {
  const navigation = useSeriesAnalysisNavigation();
  const returned =
    navigation?.returnedMatch?.dialog === identity ? navigation.returnedMatch : undefined;
  const initialFocus = useRef<HTMLAnchorElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return {
    trigger,
    links: { dialog: identity, returned, initialFocus },
    dialog: {
      finalFocus: trigger,
      initialFocus: returned ? initialFocus : undefined,
      open: returned ? true : undefined,
      onOpenChange: (open: boolean) => {
        if (returned && !open) navigation?.dismissReturnedMatch();
      },
    },
  };
}

function CommonTopic({
  entries,
  identity,
  topic,
}: {
  entries: SeriesComparisonReviewV3["playbookByPlayer"];
  identity: string;
  topic: SeriesComparisonReviewV3["commonPlaybookTopics"][number];
}) {
  const { dialog, trigger, links } = useEvidenceDialog(identity);
  return (
    <article className="grid min-w-0 content-start justify-items-start gap-1">
      <h3 className={cn(contentText.compactPrimary, "flex flex-wrap items-baseline gap-x-2")}>
        {topic.heading}
        <span className={contentText.supporting}>{topic.playerIds.length}人</span>
      </h3>
      <p className={contentText.supporting}>
        {entries.map(({ player }) => player.displayName).join("、")}
      </p>
      <Dialog
        {...dialog}
        title={topic.heading}
        description={topic.detail}
        trigger={
          <Button
            aria-label={`${topic.heading}の内訳を見る`}
            ref={trigger}
            size="sm"
            variant="quiet"
          >
            内訳を見る
          </Button>
        }
      >
        <CommonTopicEvidence category={topic.category} entries={entries} links={links} />
      </Dialog>
    </article>
  );
}

function PlaybookCard({
  card,
  cardIdentity,
  comparisons,
  emphasis = false,
  playerName,
}: {
  card: SeriesAnalysisPlaybookCard;
  cardIdentity: string;
  comparisons: readonly SeriesAnalysisPlaybookComparison[];
  emphasis?: boolean;
  playerName: string;
}) {
  const { dialog, trigger, links } = useEvidenceDialog(cardIdentity);
  return (
    <article className={cn("flex min-w-0 flex-col", emphasis ? "gap-6" : "gap-4 py-1")}>
      <div className="grid gap-2">
        <h3 className={emphasis ? contentText.compactPrimary : contentText.heading}>
          {card.actionHypothesis}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn(compactBadgeClass, badgeToneClass.neutral)}>
            {classificationLabel(card.classification)}
          </span>
          <span className={contentText.supporting}>
            {playbookCategoryLabel(card.category)}・{card.targetCount}戦
          </span>
          <SeriesAnalysisEvidenceStrengthWarning strength={card.evidenceStrength} />
        </div>
      </div>
      <FactList
        ariaLabel="試合中の行動"
        items={[
          { id: "trigger", label: "発動条件", value: card.triggerCondition },
          { id: "action", label: "やること", value: card.recommendedAction },
        ]}
        layout="plain"
      />
      <div className="mt-auto grid justify-items-start">
        <Dialog
          {...dialog}
          description={[
            playerName,
            classificationLabel(card.classification),
            lowEvidenceStrengthWarningLabel(card.evidenceStrength),
          ]
            .filter((entry): entry is string => entry !== null)
            .join("・")}
          title="根拠・注意・試合後の確認"
          trigger={
            <Button ref={trigger} size="sm" variant="quiet">
              根拠・注意・試合後の確認
            </Button>
          }
        >
          <div className={cn(contentText.body, "grid gap-4")}>
            <FactList
              ariaLabel="行動の注意と理由"
              items={[
                { id: "avoid", label: "避けること", value: card.avoidAction },
                { id: "reason", label: "データ上の理由", value: card.dataReason },
              ]}
              layout="plain"
            />
            <SeriesAnalysisReviewEvidence card={card} comparisons={comparisons} links={links} />
            <FactList
              ariaLabel="試合後の検証"
              items={[{ id: "check", label: "試合後の検証", value: card.postMatchCheck }]}
              layout="plain"
            />
          </div>
        </Dialog>
        <SeriesAnalysisSectionLink card={card} />
      </div>
    </article>
  );
}
