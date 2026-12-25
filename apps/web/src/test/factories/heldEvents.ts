import type {
  HeldEventDetailResponse,
  HeldEventMatchResponse,
  HeldEventDraftResponse,
  HeldEventListItemResponse,
  HeldEventListPlayerResultResponse,
  HeldEventResponse,
  HeldEventRecordContextResponse,
  HeldEventSummaryResponse,
} from "@/shared/api/heldEvents";
import { canonicalResultMemberIds } from "@/shared/domain/members";
import { compact } from "@/shared/lib/compact";

const defaultHeldAt = "2026-01-01T00:00:00.000Z";

export function makeHeldEventResponse(
  overrides: Partial<HeldEventResponse> = {},
): HeldEventResponse {
  const matchCount = overrides.matchCount ?? 0;
  return {
    draftCount: 0,
    heldAt: defaultHeldAt,
    id: "held-1",
    matchCount,
    nextMatchNo: matchCount + 1,
    ...overrides,
  };
}

export function makeHeldEventRecordContext(
  event: Partial<HeldEventSummaryResponse> = {},
  previousMatch?: NonNullable<HeldEventRecordContextResponse["previousMatch"]>,
): HeldEventRecordContextResponse {
  return { event: makeHeldEventResponse(event), ...(previousMatch && { previousMatch }) };
}

/** A list row; `averageRanks` lists canonical members' averages, deriving plausible rank counts. */
export function makeHeldEventListItem(
  overrides: Partial<HeldEventListItemResponse> & { averageRanks?: readonly number[] } = {},
): HeldEventListItemResponse {
  const { averageRanks, ...rest } = overrides;
  const base = makeHeldEventResponse(rest);
  return {
    ...base,
    playerResults: averageRanks ? makeHeldEventListPlayerResults(averageRanks) : [],
    ...rest,
  };
}

export function makeHeldEventListPlayerResults(
  averageRanks: readonly number[],
): HeldEventListPlayerResultResponse[] {
  return canonicalResultMemberIds.slice(0, averageRanks.length).map((memberId, index) => {
    const averageRank = averageRanks[index] ?? 2.5;
    const rank = Math.min(4, Math.max(1, Math.round(averageRank)));
    return {
      averageRank,
      memberId,
      rankCounts: [1, 2, 3, 4].map((candidate) => (candidate === rank ? 1 : 0)),
    };
  });
}

function withNames<T extends HeldEventMatchResponse | HeldEventDraftResponse>(entry: T) {
  return {
    ...compact({
      gameTitleName: entry.gameTitleId === "gt_momotetsu_2" ? "桃太郎電鉄2" : undefined,
      seasonName: entry.seasonMasterId === "season_current" ? "今シーズン" : undefined,
      mapName: entry.mapMasterId === "map_east" ? "東日本編" : undefined,
    }),
    ...entry,
  };
}

export function makeHeldEventDetailResponse(
  overrides: Partial<HeldEventDetailResponse> = {},
): HeldEventDetailResponse {
  return {
    draftCount: 0,
    heldAt: defaultHeldAt,
    id: "held-1",
    matchCount: 0,
    nextMatchNo: 1,
    navigation: {},
    ...overrides,
    matches: (overrides.matches ?? []).map(withNames),
    drafts: (overrides.drafts ?? []).map(withNames),
  };
}
