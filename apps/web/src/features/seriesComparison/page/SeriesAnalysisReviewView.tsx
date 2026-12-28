import { useState } from "react";
import { useLocation } from "react-router";

import { formatDateTime } from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type { SeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { ReviewChoices } from "@/features/seriesComparison/page/SeriesAnalysisReviewChoices";
import { ReviewEvidence } from "@/features/seriesComparison/page/SeriesAnalysisReviewEvidence";
import {
  purposePanelId,
  purposeTabId,
} from "@/features/seriesComparison/page/SeriesComparisonAnalysisNavigation";
import { ReviewSkeleton } from "@/features/seriesComparison/page/SeriesComparisonSkeletons";
import type {
  ReviewPlayer,
  ReviewReading,
  SeriesComparisonReviewV3,
} from "@/shared/api/seriesAnalysis";
import { orderFixedMembers } from "@/shared/domain/members";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { Notice } from "@/shared/ui/feedback/Notice";
import { SegmentedControl } from "@/shared/ui/forms/SegmentedControl";
import { readableTextWidthClass } from "@/shared/ui/layout/readableText";
import { contentText } from "@/shared/ui/typography";

const messages = {
  not_generated: "このプレーヤーと条件の組み合わせでは、まだAI考察を生成していません。",
  unsupported: "この作品では、まだAI考察を利用できません。",
  reserved: "次の通常分析をもとにAI考察を生成する予約があり、公開を待っています。",
  generating:
    "AI考察の生成を受け付けました。画面を閉じてもかまいません。あとで「表示を更新」で確認できます。",
  failed: "今回のAI考察を生成できませんでした。運用担当が再度依頼できます。",
  budget_shortfall:
    "予算が足りず、AI考察の生成を見送りました。予算に余裕ができたら運用担当が改めて依頼できます。",
} satisfies Record<Exclude<ReviewPlayer["status"], "ready">, string>;

export function ReviewView({
  contentIdentity,
  defaultMemberId,
  loading,
  onMemberChange,
  onViewChange,
  response,
}: {
  contentIdentity: string;
  defaultMemberId?: string | null | undefined;
  loading: boolean;
  onMemberChange: ((memberId: string) => void) | undefined;
  onViewChange: (view: SeriesAnalysisViewId) => void;
  response: SeriesComparisonReviewV3 | undefined;
}) {
  const { hash } = useLocation();
  const players = orderFixedMembers(response?.players ?? []);
  const selected =
    players.find(({ memberId }) => hash === `#review-member-${encodeURIComponent(memberId)}`) ??
    players.find(({ memberId }) => memberId === defaultMemberId) ??
    players[0];
  return (
    <section
      aria-labelledby={purposeTabId("review")}
      className="grid min-w-0 gap-4"
      id={purposePanelId("review")}
      role="tabpanel"
    >
      {loading ? (
        <div aria-label="「次戦に備える」を読み込み中" role="status">
          <span className="sr-only">「次戦に備える」を読み込み中</span>
          <ReviewSkeleton />
        </div>
      ) : selected && response ? (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
            <span className={contentText.heading}>対象プレーヤー</span>
            <SegmentedControl
              label="対象プレーヤー"
              presentation="plain"
              options={players.map(({ memberId, displayName }) => ({
                value: memberId,
                label: displayName,
              }))}
              value={selected.memberId}
              onValueChange={(memberId) => onMemberChange?.(memberId)}
            />
          </div>
          <section
            className="grid min-w-0 gap-3 wrap-anywhere"
            id={`review-member-${selected.memberId}`}
          >
            <h2
              className={cn(contentText.heading, "flex flex-wrap items-center gap-1")}
              tabIndex={-1}
            >
              <MemberSequenceLabel memberId={selected.memberId}>
                {selected.displayName}
              </MemberSequenceLabel>
              の次戦に向けたAI考察
            </h2>
            <PlayerReview
              key={JSON.stringify([
                selected.memberId,
                selected.current?.readingId,
                selected.previous?.reading.readingId,
              ])}
              contentIdentity={contentIdentity}
              player={selected}
              scope={response.scope.displayName}
              matchCount={response.scope.matchCount}
              onOverview={() => onViewChange("overview")}
            />
          </section>
        </>
      ) : (
        <Notice tone="danger" title="「次戦に備える」を読み込めません">
          「次戦に備える」のデータを取得できませんでした。
        </Notice>
      )}
    </section>
  );
}

function PlayerReview({
  contentIdentity,
  player,
  scope,
  matchCount,
  onOverview,
}: {
  contentIdentity: string;
  player: ReviewPlayer;
  scope: string;
  matchCount: number;
  onOverview: () => void;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const { memberId, displayName, current, status } = player;
  const previous =
    !current && (status === "generating" || status === "failed" || status === "budget_shortfall")
      ? player.previous
      : null;
  const previousKey = JSON.stringify([
    contentIdentity,
    memberId,
    previous?.artifact.artifactId,
    previous?.reading.readingId,
    "previous",
  ]);
  const [showPrevious, setShowPrevious] = useState(
    () => navigation?.isReviewExpanded(previousKey) ?? false,
  );
  const past = previous && showPrevious ? previous : null;
  const reading = current ?? past?.reading;
  const previousStamp = previous
    ? `${formatDateTime(previous.artifact.publishedAt)}公開・${previous.matchCount}戦`
    : undefined;
  const stamp = past ? `前回分・${previousStamp}` : `${matchCount}戦`;
  const identity = JSON.stringify([
    contentIdentity,
    memberId,
    past?.artifact.artifactId,
    reading?.readingId,
  ]);

  return (
    <>
      {!current && status !== "ready" ? (
        <Notice
          title={
            previous
              ? `${past ? "前回分のAI考察を表示中" : "前回分のAI考察があります"}（${scope}・${previousStamp}）`
              : undefined
          }
          tone={past ? "warning" : "info"}
          action={
            <div className="flex flex-wrap gap-2">
              {previous ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    navigation?.rememberReviewExpanded(previousKey, !showPrevious);
                    setShowPrevious(!showPrevious);
                  }}
                >
                  {past ? "最新の状態に戻る" : "前回分のAI考察を見る"}
                </Button>
              ) : null}
              <Button variant="quiet" size="sm" onClick={onOverview}>
                今の差を見る
              </Button>
            </div>
          }
        >
          {messages[status]}
        </Notice>
      ) : null}
      {reading ? (
        <Reading
          key={identity}
          reading={reading}
          description={`${displayName}・${scope}・${stamp}`}
          identity={identity}
        />
      ) : null}
    </>
  );
}

function Reading({
  reading,
  description,
  identity,
}: {
  reading: ReviewReading;
  description: string;
  identity: string;
}) {
  const navigation = useSeriesAnalysisNavigation();
  const { answer, citations } = reading;
  const previousMatchNote = citations.some(({ id }) => id === "H6") ? (
    <p className={contentText.supporting} role="note">
      ここでの「前戦」は、選んだ条件に当てはまる直前の試合です。
    </p>
  ) : null;
  const check = (
    <div className="grid gap-1">
      <h4 className={contentText.heading}>試合後に確かめること</h4>
      <p>{answer.check}</p>
    </div>
  );
  if (answer.status === "hold") {
    return (
      <div
        className={cn(contentText.body, readableTextWidthClass, "grid justify-items-start gap-3")}
      >
        <h3 className={contentText.primary}>今回は判断を保留</h3>
        {previousMatchNote}
        <ReviewEvidence
          identity={identity}
          title="保留の根拠"
          description={description}
          citations={citations}
          limitations={answer.hold}
          refs={answer.holdRefs}
        />
        {check}
      </div>
    );
  }
  const alternativeId = `${identity}:alternative`;
  return (
    <article
      className={cn(contentText.body, "grid min-w-0 items-start gap-6 lg:grid-cols-2 lg:gap-8")}
    >
      <div className={cn(readableTextWidthClass, "grid min-w-0 gap-3")}>
        <h3 className={cn(contentText.primary, "text-pretty")}>{answer.headline}</h3>
        <p>{answer.observation}</p>
        <p>{answer.mechanism}</p>
        <p>{answer.reasoning}</p>
        {previousMatchNote}
        <div className="grid justify-items-start gap-1">
          <ReviewEvidence
            identity={identity}
            title="根拠と反例"
            description={description}
            citations={citations}
            limitations={answer.limitations}
            refs={answer.evidence}
          />
          <Disclosure
            summary="別の見方"
            defaultOpen={navigation?.isReviewExpanded(alternativeId)}
            onOpenChange={(open) => navigation?.rememberReviewExpanded(alternativeId, open)}
          >
            <p>{answer.alternative}</p>
          </Disclosure>
        </div>
      </div>
      <div className={cn(readableTextWidthClass, "grid min-w-0 gap-4")}>
        <ReviewChoices
          proposal={answer}
          citations={citations}
          identity={identity}
          description={description}
        />
        {check}
      </div>
    </article>
  );
}
