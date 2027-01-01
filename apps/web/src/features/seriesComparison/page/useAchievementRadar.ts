import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import { achievementPageHref } from "@/shared/achievements/achievementPresentation";
import { achievementResourceQueryOptions } from "@/shared/api/achievementQueryOptions";
import type { AchievementResource } from "@/shared/api/achievements";
import {
  analysisWithdrawal,
  seriesAnalysisStatusQueryOptions,
} from "@/shared/api/seriesAnalysisQueryOptions";
import { useAnalysisArtifactRecovery } from "@/shared/api/useAnalysisArtifactRecovery";
import type { PlayerRadarDisplay } from "@/shared/seriesAnalysis/playerRadarPresentation";

type AcceptedRadar = {
  identity: string;
  artifact: AchievementResource["artifact"];
  summary: AchievementResource["summaries"][number];
  achievementCurve: AchievementResource["achievementCurve"];
  radar: PlayerRadarDisplay | undefined;
};

export function useAchievementRadar(
  gameTitleId: string,
  artifactId: string | undefined,
  mapMasterId: string | undefined,
  seasonMasterId: string | undefined,
  radar: PlayerRadarDisplay | undefined,
) {
  const queryClient = useQueryClient();
  const query = useQuery(achievementResourceQueryOptions(gameTitleId, artifactId));
  const refreshPublication = useCallback(async () => {
    const status = await queryClient.fetchQuery({
      ...seriesAnalysisStatusQueryOptions(gameTitleId),
      staleTime: 0,
    });
    return status.currentArtifact?.artifactId;
  }, [gameTitleId, queryClient]);
  const { refetch } = query;
  const refreshResource = useCallback(async () => {
    await refetch();
  }, [refetch]);
  const recovering = useAnalysisArtifactRecovery({
    artifactId,
    error: query.error,
    resourceId: JSON.stringify(["achievement-radar", gameTitleId, artifactId]),
    refreshPublication,
    refreshResource,
  });
  // A failed refetch can leave data in the query cache, even for a withdrawn publication.
  const withdrawal = analysisWithdrawal(query.error);
  const data =
    query.isSuccess &&
    !query.isPlaceholderData &&
    query.data.gameTitleId === gameTitleId &&
    query.data.artifact.artifactId === artifactId
      ? query.data
      : undefined;
  const summary = data?.summaries.find(
    (value) => (value.mapMasterId ?? "") === (mapMasterId ?? ""),
  );
  // A publication's six axes are immutable within a scope. Its display object may be
  // recreated by the parent, but an empty scope must never borrow a populated radar.
  const identity = JSON.stringify([gameTitleId, mapMasterId, seasonMasterId, Boolean(radar)]);
  const [accepted, setAccepted] = useState<AcceptedRadar>();
  // Keep the whole snapshot only during a temporary failure or publication change.
  const previous =
    !summary &&
    artifactId &&
    !withdrawal &&
    (query.isFetching || query.isError) &&
    accepted?.identity === identity
      ? accepted
      : undefined;
  if (summary && data) {
    if (
      accepted?.identity !== identity ||
      accepted.artifact !== data.artifact ||
      accepted.summary !== summary ||
      accepted.achievementCurve !== data.achievementCurve
    )
      setAccepted({
        identity,
        artifact: data.artifact,
        summary,
        achievementCurve: data.achievementCurve,
        radar,
      });
  } else if (accepted && !previous) {
    setAccepted(undefined);
  }
  const displaySummary = summary ?? previous?.summary;
  const displayRadar = previous?.radar ?? radar;
  const achievementCurve = previous?.achievementCurve ?? data?.achievementCurve;
  const players = displaySummary?.players.map(({ memberId, displayName, earnedPoints, score }) => ({
    memberId,
    displayName,
    earnedPoints,
    score,
    totalPoints: displaySummary.totalPoints,
  }));
  const href = `${achievementPageHref(gameTitleId)}${mapMasterId ? `&mapMasterId=${encodeURIComponent(mapMasterId)}` : ""}`;
  return {
    accessDenied: withdrawal?.status === 401 || withdrawal?.status === 403,
    failed: query.isError && !recovering && !query.isFetching,
    loading: query.isFetching || recovering,
    hasCurrentScores: summary !== undefined,
    players,
    href,
    radar: displayRadar && achievementCurve ? { ...displayRadar, achievementCurve } : displayRadar,
    retainedAt: previous?.artifact.publishedAt,
  };
}
