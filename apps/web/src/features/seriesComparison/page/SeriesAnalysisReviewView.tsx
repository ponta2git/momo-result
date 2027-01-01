import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useLocation } from "react-router";

import { reviewPresentation } from "@/features/seriesComparison/model/reviewFigure";
import { formatDateTime } from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import type { SeriesAnalysisViewId } from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { useSeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import { ReviewChoices } from "@/features/seriesComparison/page/SeriesAnalysisReviewChoices";
import { ReviewDisclosure } from "@/features/seriesComparison/page/SeriesAnalysisReviewDisclosure";
import { ReviewEvidence } from "@/features/seriesComparison/page/SeriesAnalysisReviewEvidence";
import { ReviewFigure } from "@/features/seriesComparison/page/SeriesAnalysisReviewFigure";
import {
  ReviewAnalysisLinks,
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
import { FactList } from "@/shared/ui/data/FactList";
import { Notice } from "@/shared/ui/feedback/Notice";
import { TabsList, TabsRoot, TabsTab } from "@/shared/ui/forms/Tabs";
import { readableTextWidthClass } from "@/shared/ui/layout/readableText";
import { contentText } from "@/shared/ui/typography";

const messages = {
  not_generated: "今回の分析で表示できる考察はありません。",
  unsupported: "この作品では、まだ考察を利用できません。",
  reserved: "次の分析での考察を予約済みです。画面を閉じてもかまいません。",
  generating:
    "考察の生成を受け付けました。画面を閉じてもかまいません。あとで「表示を更新」で確認できます。",
  failed: "今回の考察を生成できませんでした。運用担当が再度依頼できます。",
  budget_shortfall:
    "予算が足りず、考察の生成を見送りました。予算に余裕ができたら運用担当が改めて依頼できます。",
} satisfies Record<Exclude<ReviewPlayer["status"], "ready">, string>;

function useReviewReading(
  player: ReviewPlayer | undefined,
  review: SeriesComparisonReviewV3 | undefined,
  scopeIdentity: string,
) {
  const navigation = useSeriesAnalysisNavigation();
  const candidate = player?.previous;
  const previous =
    candidate &&
    review &&
    !player.current &&
    player.status !== "unsupported" &&
    player.status !== "ready" &&
    candidate.artifact.gameTitleId === review.artifact.gameTitleId &&
    candidate.artifact.artifactId !== review.artifact.artifactId &&
    candidate.matchCount > 0 &&
    candidate.matchCount <= review.scope.matchCount
      ? candidate
      : null;
  // Bind disclosure and focus to the answer's source. The surrounding analysis can be
  // republished several times while this same verified answer remains available.
  const reading = player?.current ?? previous?.reading;
  const identity = JSON.stringify([
    scopeIdentity,
    player?.memberId,
    previous?.artifact.artifactId ?? review?.artifact.artifactId,
    reading?.readingId,
  ]);
  const automatic = player?.status === "not_generated" || player?.status === "reserved";
  // A new request must not interrupt reading. Keep an explicit close distinct
  // from an undecided visit, including on return from a cited match.
  const initialChoice = () => ({
    identity,
    open: player?.current
      ? true
      : (navigation?.readingChoice(identity) ?? (automatic ? true : undefined)),
  });
  const [choice, setChoice] = useState(initialChoice);
  if (choice.identity !== identity || (automatic && choice.open === undefined)) {
    setChoice(initialChoice());
  }
  useEffect(() => {
    if (reading) navigation?.rememberReading(choice.identity, choice.open);
  }, [choice, navigation, reading]);
  const past = choice.identity === identity && choice.open ? previous : null;
  function toggle() {
    setChoice({ identity, open: !past });
  }
  return { identity, previous, past, toggle };
}

export function ReviewView({
  scopeIdentity,
  defaultMemberId,
  loading,
  onMemberChange,
  onViewChange,
  response,
  selectedMatch,
}: {
  scopeIdentity: string;
  defaultMemberId?: string | null | undefined;
  loading: boolean;
  onMemberChange: ((memberId: string) => void) | undefined;
  onViewChange: (view: SeriesAnalysisViewId) => void;
  response: SeriesComparisonReviewV3 | undefined;
  selectedMatch?: ReactNode;
}) {
  const { hash } = useLocation();
  const players = orderFixedMembers(response?.players ?? []);
  const selected =
    players.find(({ memberId }) => hash === `#review-member-${encodeURIComponent(memberId)}`) ??
    players.find(({ memberId }) => memberId === defaultMemberId) ??
    players[0];
  const history = useReviewReading(selected, response, scopeIdentity);
  return (
    <section
      aria-labelledby={purposeTabId("review")}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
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
          <TabsRoot
            value={selected.memberId}
            onValueChange={(value) => {
              if (typeof value === "string") onMemberChange?.(value);
            }}
          >
            <TabsList activateOnFocus={false} aria-label="対象プレーヤー" variant="underline">
              {players.map(({ memberId, displayName }) => (
                <TabsTab
                  aria-controls={`review-member-${memberId}`}
                  id={`review-tab-${memberId}`}
                  key={memberId}
                  value={memberId}
                >
                  {displayName}
                </TabsTab>
              ))}
            </TabsList>
          </TabsRoot>
          <section
            aria-labelledby={`review-tab-${selected.memberId}`}
            className="grid min-w-0 gap-4"
            id={`review-member-${selected.memberId}`}
            role="tabpanel"
          >
            <PlayerReview
              history={history}
              selectedMatch={selectedMatch}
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
  history,
  selectedMatch,
  player,
  scope,
  matchCount,
  onOverview,
}: {
  history: ReturnType<typeof useReviewReading>;
  selectedMatch?: ReactNode;
  player: ReviewPlayer;
  scope: string;
  matchCount: number;
  onOverview: () => void;
}) {
  const { memberId, displayName, current, status } = player;
  const { identity, previous, past, toggle } = history;
  const added = previous ? matchCount - previous.matchCount : 0;
  const reading = current ?? past?.reading;
  const previousStamp = previous
    ? `${formatDateTime(previous.artifact.publishedAt)}公開の分析・${previous.matchCount}戦`
    : undefined;
  const stamp = past ? `前回分・${previousStamp}` : `${matchCount}戦`;

  return (
    <>
      <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className={cn(contentText.heading, "min-w-0 text-balance")} tabIndex={-1}>
          <MemberSequenceLabel memberId={memberId}>{displayName}の次戦に向けて</MemberSequenceLabel>
        </h2>
        {current || previous ? (
          <span className={contentText.supporting}>考察は戦績をもとにAIが生成</span>
        ) : null}
      </header>
      {!current && status !== "ready" ? (
        <Notice
          title={
            previous
              ? `${past ? "前回の考察を表示中" : "前回の考察があります"}（${scope}・${previousStamp}）`
              : undefined
          }
          tone={status === "failed" || status === "budget_shortfall" ? "warning" : "info"}
          action={
            <div className="flex flex-wrap gap-2">
              {previous ? (
                <Button variant="secondary" size="sm" onClick={toggle}>
                  {past ? "最新の状態に戻る" : "前回の考察を見る"}
                </Button>
              ) : null}
              {past ? null : (
                <Button variant="quiet" size="sm" onClick={onOverview}>
                  今の差を見る
                </Button>
              )}
            </div>
          }
        >
          {previous && (past || status !== "not_generated") && (
            <p>
              {added > 0
                ? `今回の分析は${matchCount}戦です。追加の${added}戦は、前回の考察に含まれていません。`
                : `今回の分析も、対象は同じ${matchCount}戦です。`}
            </p>
          )}
          {past && status === "not_generated" ? null : <p>{messages[status]}</p>}
        </Notice>
      ) : null}
      {!past && selectedMatch}
      {reading ? (
        <Reading
          key={identity}
          memberId={memberId}
          isCurrent={!past && status === "ready"}
          matchCount={past?.matchCount ?? matchCount}
          reading={reading}
          description={`${displayName}・${scope}・${stamp}`}
          identity={identity}
        />
      ) : null}
    </>
  );
}

function Reading({
  memberId,
  reading,
  matchCount,
  description,
  identity,
  isCurrent,
}: {
  memberId: string;
  reading: ReviewReading;
  matchCount: number;
  description: string;
  identity: string;
  isCurrent: boolean;
}) {
  const { answer, citations } = reading;
  const previousMatchNote = citations.some(({ id }) => id === "H6") ? (
    <p className={contentText.supporting} role="note">
      ここでの「前戦」は、選んだ条件に当てはまる直前の試合です。
    </p>
  ) : null;
  const check = (
    <div className="grid gap-1 border-t border-border pt-3">
      <h4 className={cn(contentText.heading, "text-balance")}>試合後に確かめること</h4>
      <p>{answer.check}</p>
    </div>
  );
  if (answer.status === "hold") {
    return (
      <div
        className={cn(
          contentText.body,
          readableTextWidthClass,
          "grid min-w-0 gap-3 text-pretty wrap-anywhere",
        )}
      >
        <h3 className={cn(contentText.primary, "text-balance")}>
          {isCurrent ? "今回は判断を保留" : "前回は判断を保留"}
        </h3>
        <p>{answer.hold}</p>
        {previousMatchNote}
        <div>
          <ReviewEvidence
            identity={identity}
            title="保留の根拠"
            description={description}
            citations={citations}
            limitations={answer.hold}
            refs={answer.holdRefs}
          />
        </div>
        {isCurrent ? (
          <ReviewAnalysisLinks identity={identity} memberId={memberId} matchCount={matchCount} />
        ) : null}
        {check}
      </div>
    );
  }
  const presentation = reviewPresentation(reading, matchCount);
  const alternativeId = `${identity}:alternative`;
  return (
    <article
      className={cn(
        contentText.body,
        "grid min-w-0 items-start gap-4 text-pretty wrap-anywhere lg:grid-cols-2 lg:gap-8",
      )}
    >
      <header className={cn(readableTextWidthClass, "grid min-w-0 gap-2")}>
        <h3 className={cn(contentText.primary, "text-balance")}>{answer.headline}</h3>
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-x-3">
            <h4 className={contentText.heading}>戦績に見られる傾向</h4>
            <ReviewEvidence
              identity={identity}
              title="根拠と反例"
              description={description}
              citations={citations}
              limitations={answer.limitations}
              refs={answer.evidence}
            />
          </div>
          <p>{answer.observation}</p>
          {previousMatchNote}
          {presentation?.figure && (
            <ReviewFigure identity={identity} summary={presentation.figure} />
          )}
          {isCurrent && presentation && (
            <ReviewAnalysisLinks
              identity={identity}
              memberId={memberId}
              topics={presentation.topics}
              matchCount={matchCount}
            />
          )}
        </div>
        <div className="grid gap-1">
          <h4 className={contentText.heading}>考えられる理由</h4>
          <p>{answer.mechanism}</p>
        </div>
        <ReviewDisclosure
          summary="別の見方と判断の手掛かり"
          detailId={alternativeId}
          panelPadding="xs"
        >
          {answer.reasoning === answer.mechanism ? (
            <p>{answer.alternative}</p>
          ) : (
            <FactList
              ariaLabel="判断の背景"
              items={[
                { id: "reasoning", label: "判断の手掛かり", value: answer.reasoning },
                { id: "alternative", label: "別の見方", value: answer.alternative },
              ]}
            />
          )}
        </ReviewDisclosure>
      </header>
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
