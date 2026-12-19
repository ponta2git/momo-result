import { http, HttpResponse } from "msw/http";

import type { CreateMatchDraftRequest, MatchDraftResponse } from "@/shared/api/matchDrafts";
import { compact } from "@/shared/lib/compact";
import {
  makeFourPlayerResults,
  makeMatchDetail,
  makeMatchIdentity,
} from "@/test/factories/matchDetail";
import { makeMatchDraftReviewResponse } from "@/test/factories/matchDraftReview";
import { makeMatchListPage } from "@/test/factories/pagination";
import { makeMatchDraftSourceImageResponses } from "@/test/factories/sourceImages";
import { mswState, now } from "@/test/msw/fixtures";
import type { MatchListEntry } from "@/test/msw/fixtures";

function withProjectedNames(item: MatchListEntry): MatchListEntry {
  return {
    ...item,
    ...compact({
      heldAt: item.heldEventId === "held-1" ? now : item.playedAt,
      gameTitleName: mswState.gameTitles.find((title) => title.id === item.gameTitleId)?.name,
      seasonName: mswState.seasonMasters.find((season) => season.id === item.seasonMasterId)?.name,
      mapName: mswState.mapMasters.find((map) => map.id === item.mapMasterId)?.name,
    }),
  };
}

export const matchHandlers = [
  http.get("/api/match-drafts/:draftId/review", ({ params }) =>
    HttpResponse.json(makeMatchDraftReviewResponse(String(params["draftId"]))),
  ),
  http.post("/api/match-drafts", async ({ request }) => {
    const body = (await request.json()) as CreateMatchDraftRequest;
    return HttpResponse.json<MatchDraftResponse>({
      createdAt: now,
      matchDraftId: "draft-created-1",
      status: body.status ?? "draft_ready",
      updatedAt: now,
    });
  }),
  http.post("/api/match-drafts/:draftId/cancel", ({ params }) =>
    HttpResponse.json({
      matchDraftId: params["draftId"],
      status: "cancelled",
    }),
  ),
  http.get("/api/match-drafts/:draftId", ({ params }) => {
    const draftId = String(params["draftId"]);
    return HttpResponse.json({
      createdAt: now,
      gameTitleId: "gt_momotetsu_2",
      heldEventId: "held-1",
      incidentLogDraftId: `${draftId}-incident`,
      incidentLogImageId: `${draftId}-img-incident`,
      mapMasterId: "map_east",
      matchDraftId: draftId,
      matchNoInEvent: 3,
      ownerMemberId: "member_ponta",
      playedAt: now,
      revenueDraftId: `${draftId}-revenue`,
      revenueImageId: `${draftId}-img-revenue`,
      seasonMasterId: "season_current",
      status: draftId === "draft-running-1" ? "ocr_running" : "needs_review",
      totalAssetsDraftId: `${draftId}-total`,
      totalAssetsImageId: `${draftId}-img-total`,
      updatedAt: now,
    });
  }),
  http.get("/api/match-drafts/:draftId/source-images", ({ params }) =>
    HttpResponse.json({
      items: makeMatchDraftSourceImageResponses(String(params["draftId"])),
    }),
  ),
  http.get(
    "/api/match-drafts/:draftId/source-images/:kind",
    () =>
      new HttpResponse("mock-image", {
        headers: {
          "Content-Type": "image/png",
        },
        status: 200,
      }),
  ),
  // Confirmation and update responses belong to each scenario, together with their payload oracle.
  http.get("/api/matches", ({ request }) => {
    const url = new URL(request.url);
    const heldEventId = url.searchParams.get("heldEventId");
    const gameTitleId = url.searchParams.get("gameTitleId");
    const seasonMasterId = url.searchParams.get("seasonMasterId");
    const status = url.searchParams.get("status");
    const kind = url.searchParams.get("kind");
    const cursor = url.searchParams.get("cursor");
    const page = cursor?.startsWith("mock-cursor-")
      ? Number(cursor.slice("mock-cursor-".length))
      : 1;
    const pageSize = Number(url.searchParams.get("pageSize") ?? "100");

    const items = mswState.matchList.filter((item) => {
      if (heldEventId && item.heldEventId !== heldEventId) return false;
      if (gameTitleId && item.gameTitleId !== gameTitleId) return false;
      if (seasonMasterId && item.seasonMasterId !== seasonMasterId) return false;
      if (kind && item.kind !== kind) return false;

      if (!status || status === "all") return true;
      if (status === "confirmed") return item.status === "confirmed";
      if (status === "ocr_running") return item.status === "ocr_running";
      if (status === "needs_review") return item.status === "needs_review";
      if (status === "pre_confirm") {
        return (
          item.status === "ocr_failed" ||
          item.status === "draft_ready" ||
          item.status === "needs_review"
        );
      }
      if (status === "incomplete") return item.status !== "confirmed";

      return true;
    });

    const result = makeMatchListPage(items, page, pageSize);
    return HttpResponse.json({ ...result, items: result.items?.map(withProjectedNames) });
  }),
  http.get("/api/matches/summary", ({ request }) => {
    const url = new URL(request.url);
    const heldEventId = url.searchParams.get("heldEventId");
    const gameTitleId = url.searchParams.get("gameTitleId");
    const seasonMasterId = url.searchParams.get("seasonMasterId");
    const items = mswState.matchList.filter((item) => {
      if (heldEventId && item.heldEventId !== heldEventId) return false;
      if (gameTitleId && item.gameTitleId !== gameTitleId) return false;
      if (seasonMasterId && item.seasonMasterId !== seasonMasterId) return false;
      return item.kind === "match_draft";
    });
    return HttpResponse.json({
      incompleteCount: items.filter((item) => item.status !== "confirmed").length,
      needsReviewCount: items.filter((item) => item.status === "needs_review").length,
      ocrRunningCount: items.filter((item) => item.status === "ocr_running").length,
      preConfirmCount: items.filter((item) =>
        ["draft_ready", "needs_review", "ocr_failed"].includes(item.status),
      ).length,
    });
  }),
  http.get("/api/matches/:matchId/identity", ({ params }) =>
    HttpResponse.json(makeMatchIdentity({ matchId: String(params["matchId"]), playedAt: now })),
  ),
  http.get("/api/matches/:matchId", ({ params }) =>
    HttpResponse.json(
      makeMatchDetail({
        createdAt: now,
        heldAt: now,
        playedAt: now,
        layoutFamily: "momotetsu_2",
        matchId: String(params["matchId"]),
        players: makeFourPlayerResults([
          { revenueManYen: 200, totalAssetsManYen: 1000 },
          { revenueManYen: 150, totalAssetsManYen: 800 },
          { revenueManYen: 100, totalAssetsManYen: 600 },
          { revenueManYen: 50, totalAssetsManYen: 400 },
        ]),
      }),
    ),
  ),
  http.delete("/api/matches/:matchId", ({ params }) =>
    HttpResponse.json({ deleted: true, matchId: params["matchId"] }),
  ),
];
