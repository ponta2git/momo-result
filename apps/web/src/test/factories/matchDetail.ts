import type { components } from "@/shared/api/generated";
import type { MatchIdentityResponse } from "@/shared/api/matches";

export type IncidentCountsResponse = components["schemas"]["IncidentCountsResponse"];
export type PlayerResultResponse = components["schemas"]["PlayerResultResponse"];
export type MatchDetailResponse = components["schemas"]["MatchDetailResponse"];

export function zeroIncidents(): IncidentCountsResponse {
  return {
    destination: 0,
    plusStation: 0,
    minusStation: 0,
    cardStation: 0,
    cardShop: 0,
    suriNoGinji: 0,
  };
}

export function makeIncidents(
  overrides: Partial<IncidentCountsResponse> = {},
): IncidentCountsResponse {
  return { ...zeroIncidents(), ...overrides };
}

const defaultMemberOrder = [
  "member_ponta",
  "member_akane_mami",
  "member_otaka",
  "member_eu",
] as const;

export function makePlayerResult(
  overrides: Partial<PlayerResultResponse> & { playOrder: number },
): PlayerResultResponse {
  const { incidents: incidentsOverride, ...rest } = overrides;
  return {
    memberId: defaultMemberOrder[overrides.playOrder - 1] ?? "member_ponta",
    rank: overrides.playOrder,
    totalAssetsManYen: 100 - (overrides.playOrder - 1) * 10,
    revenueManYen: 10 - (overrides.playOrder - 1),
    ...rest,
    incidents: { ...zeroIncidents(), ...incidentsOverride },
  };
}

export function makeFourPlayerResults(
  overrides: Array<Partial<PlayerResultResponse>> = [],
): PlayerResultResponse[] {
  return [1, 2, 3, 4].map((playOrder) =>
    makePlayerResult({ playOrder, ...overrides[playOrder - 1] }),
  );
}

export function makeMatchIdentity(
  overrides: Partial<MatchIdentityResponse> = {},
): MatchIdentityResponse {
  return {
    matchId: "match-1",
    gameTitleId: "gt_momotetsu_2",
    mapMasterId: "map_east",
    version: "0",
    matchNoInEvent: 1,
    playedAt: "2026-01-01T00:00:00.000Z",
    gameTitleName: "桃太郎電鉄2",
    seasonName: "今シーズン",
    ...overrides,
  };
}

export function makeMatchDetail(overrides: Partial<MatchDetailResponse> = {}): MatchDetailResponse {
  return {
    ...makeMatchIdentity({ playedAt: "2026-04-04T12:34:56.000Z" }),
    heldAt: "2026-04-04T12:34:56.000Z",
    mapName: "東日本編",
    heldEventId: "held-1",
    layoutFamily: "default",
    seasonMasterId: "season_current",
    ownerMemberId: "member_ponta",
    createdByAccountId: "account_ponta",
    createdByMemberId: "member_ponta",
    createdAt: "2026-04-04T13:00:00.000Z",
    note: { version: "0" },
    navigation: {},
    ...overrides,
  };
}
