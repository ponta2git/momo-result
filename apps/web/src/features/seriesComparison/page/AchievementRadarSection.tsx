import { formatDateTime } from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import { PlayerRadarSection } from "@/features/seriesComparison/page/PlayerRadarSection";
import { AnalysisSection } from "@/features/seriesComparison/page/SeriesAnalysisViewPrimitives";
import { useAchievementRadar } from "@/features/seriesComparison/page/useAchievementRadar";
import { AchievementScoreTable } from "@/shared/achievements/AchievementScoreTable";
import type { PlayerRadarDisplay } from "@/shared/seriesAnalysis/playerRadarPresentation";
import { LinkButton } from "@/shared/ui/actions/LinkButton";
import { Notice } from "@/shared/ui/feedback/Notice";
import { Skeleton } from "@/shared/ui/feedback/Skeleton";
import { contentText } from "@/shared/ui/typography";

/** Uses exactly the displayed six-axis artifact; empty comparison scopes need no fake aggregate. */
export function AchievementRadarSection({
  gameTitleId,
  artifactId,
  mapMasterId,
  seasonMasterId,
  radar: currentRadar,
}: {
  gameTitleId: string;
  artifactId: string | undefined;
  mapMasterId?: string | undefined;
  seasonMasterId?: string | undefined;
  radar?: PlayerRadarDisplay | undefined;
}) {
  const { accessDenied, failed, loading, hasCurrentScores, players, href, radar, retainedAt } =
    useAchievementRadar(gameTitleId, artifactId, mapMasterId, seasonMasterId, currentRadar);
  const retained = retainedAt
    ? `${formatDateTime(retainedAt)}公開の${radar ? "レーダー" : "実績"}を表示しています。`
    : "";
  const notice = (
    <>
      {failed ? (
        <Notice tone="warning" title="実績達成の数値を取得できません">
          {retained}
          {accessDenied
            ? "実績を表示する権限を確認できませんでした。"
            : "「表示を更新」で実績を読み込み直してください。"}
        </Notice>
      ) : hasCurrentScores ? null : (
        <p className={contentText.supporting} role="status">
          {retained}
          {loading ? "実績達成を読み込み中です。" : "実績達成は集計待ちです。"}
        </p>
      )}
      {players && (seasonMasterId || mapMasterId || !radar) ? (
        <p className={contentText.supporting}>
          実績達成は全シーズンの通算です。
          {mapMasterId ? "選択中のマップの実績には、全マップ共通の項目も含みます。" : null}
        </p>
      ) : null}
    </>
  );
  if (radar)
    return (
      <PlayerRadarSection
        radar={radar}
        achievements={players}
        achievementsHref={href}
        notice={notice}
      />
    );
  return (
    <AnalysisSection id="metric-player-radar" title="実績達成">
      <div className="grid min-w-0 gap-4">
        <p className={contentText.supporting}>
          この比較範囲には、成績6軸の対象となる試合がありません。
        </p>
        {notice}
        {players ? (
          <AchievementScoreTable players={players} />
        ) : loading ? (
          <Skeleton className="h-36" />
        ) : null}
        {accessDenied ? null : (
          <div>
            <LinkButton size="sm" to={href} variant="quiet">
              実績リストを開く
            </LinkButton>
          </div>
        )}
      </div>
    </AnalysisSection>
  );
}
