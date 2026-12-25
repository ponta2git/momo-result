import type { HeldEventListItemResponse, HeldEventListResponse } from "@/shared/api/heldEvents";
import type { MatchListResponse, MatchSummaryResponse } from "@/shared/api/matches";
import { compact } from "@/shared/lib/compact";

function paginate<T>(items: readonly T[], page: number, pageSize: number) {
  const offset = (page - 1) * pageSize;
  const totalPages = Math.ceil(items.length / pageSize);
  return {
    items: items.slice(offset, offset + pageSize),
    pagination: {
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1 && totalPages > 0,
      page,
      pageSize,
      totalItems: items.length,
      totalPages,
    },
  };
}

export function makeHeldEventListPage(
  items: readonly HeldEventListItemResponse[],
  page: number,
  pageSize: number,
  latestHeldEventId = items[0]?.id,
): HeldEventListResponse {
  return {
    ...paginate(items, page, pageSize),
    ...compact({ latestHeldEventId }),
    totalMatchCount: items.reduce((sum, item) => sum + item.matchCount, 0),
  };
}

export function makeMatchListPage(
  items: readonly MatchSummaryResponse[],
  page: number,
  pageSize: number,
): MatchListResponse {
  const result = paginate(items, page, pageSize);
  const { totalPages, hasNextPage, hasPreviousPage } = result.pagination;
  return {
    items: result.items,
    pagination: {
      ...result.pagination,
      ...compact({
        lastCursor: totalPages > 1 ? `mock-cursor-${totalPages}` : undefined,
        nextCursor: hasNextPage ? `mock-cursor-${page + 1}` : undefined,
        previousCursor: hasPreviousPage ? `mock-cursor-${page - 1}` : undefined,
      }),
    },
  };
}
