import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";

import { MatchDetailPage } from "@/features/matches/detail/MatchDetailPage";
import type { MatchDetailResponse } from "@/shared/api/matches";
import { matchKeys } from "@/shared/api/queryKeys";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { makeMatchDetail } from "@/test/factories";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { uuidV4 } from "@/test/uuid";

setupMsw();

function matchWithNote(body: string, version: string): MatchDetailResponse {
  return makeMatchDetail({
    note: {
      body,
      updatedAt: "2026-04-04T13:10:00.000Z",
      updatedByDisplayName: "ぽんた",
      version,
    },
  });
}

const draft = "編集中のメモ";
const originalSave = { body: draft, expectedVersion: "baseline" };

function renderNote() {
  server.use(
    http.get("/api/matches/match-1", () =>
      HttpResponse.json(matchWithNote("保存済みメモ", "baseline")),
    ),
  );
  const queryClient = createTestQueryClient();
  const { router } = renderWithRouter(
    queryClient,
    ["/origin", "/matches/match-1"],
    [
      { path: "/matches/:matchId", element: <MatchDetailPage /> },
      { path: "/origin", element: <p>起点へ戻りました</p> },
    ],
  );
  return { queryClient, router };
}

function conflict() {
  return HttpResponse.json(
    {
      code: "MATCH_NOTE_VERSION_CONFLICT",
      detail: "conflict",
      type: "about:blank",
      title: "Conflict",
      status: 409,
    },
    { status: 409 },
  );
}

function saved() {
  return HttpResponse.json({ matchId: "match-1", version: "committed" });
}

let user: ReturnType<typeof userEvent.setup>;

async function editNote() {
  await user.click(await screen.findByRole("button", { name: "編集" }));
  const input = screen.getByRole("textbox", { name: "試合メモ" });
  expect(input).toHaveFocus();
  await user.clear(input);
  await user.type(input, draft);
  return input;
}

describe("MatchNoteSection", () => {
  beforeEach(() => {
    setDevUser();
    user = userEvent.setup();
  });

  it("waits for explicit discard before leaving with an unsaved note", async () => {
    const { router } = renderNote();
    await editNote();
    await act(() => router.navigate(-1));
    const dialog = await screen.findByRole("alertdialog", { name: "未保存の変更を破棄しますか？" });
    expect(router.state.location.pathname).toBe("/matches/match-1");
    await user.click(within(dialog).getByRole("button", { name: "破棄して移動" }));
    expect(await screen.findByText("起点へ戻りました")).toBeInTheDocument();
  });

  it.each(["save", "delete"] as const)(
    "blocks Back during %s, then allows leaving while only the display refresh waits",
    async (operation) => {
      const { router } = renderNote();
      await screen.findByText("保存済みメモ");
      const response = createDeferred();
      const display = createDeferred();
      const requests: unknown[] = [];
      server.use(
        http.put("/api/matches/match-1/note", async ({ request }) => {
          requests.push(await request.json());
          await response.promise;
          return saved();
        }),
        http.get("/api/matches/match-1", async () => {
          await display.promise;
          return new HttpResponse(null, { status: 503 });
        }),
      );
      if (operation === "save") {
        await editNote();
        await user.click(screen.getByRole("button", { name: "保存" }));
      } else {
        await user.click(screen.getByRole("button", { name: "メモを削除" }));
        const dialog = await screen.findByRole("alertdialog", { name: "試合メモを削除しますか？" });
        expect(requests).toHaveLength(0);
        await user.click(within(dialog).getByRole("button", { name: "削除する" }));
      }

      await act(() => router.navigate(-1));
      const waiting = await screen.findByRole("dialog", { name: "処理結果を確認しています" });
      expect(
        within(waiting).queryByRole("button", { name: "破棄して移動" }),
      ).not.toBeInTheDocument();
      expect(router.state.location.pathname).toBe("/matches/match-1");
      await user.click(within(waiting).getByRole("button", { name: "このページで待つ" }));
      response.resolve();
      await screen.findByText(operation === "save" ? "保存しました" : "メモを削除しました");
      expect(requests).toEqual([
        operation === "save" ? originalSave : { expectedVersion: "baseline" },
      ]);
      expect(
        await screen.findByText(operation === "save" ? draft : "まだメモはありません。"),
      ).toBeInTheDocument();
      expect(screen.getByText("メモの最新表示を確認しています。")).toBeInTheDocument();
      await act(() => router.navigate(-1));
      expect(await screen.findByText("起点へ戻りました")).toBeInTheDocument();
      await act(async () => display.resolve());
    },
  );

  it("replays the failed save once and retries only the read if attribution cannot be refreshed", async () => {
    renderNote();
    const input = await editNote();
    const requests: Array<{ body: unknown; key: string | null }> = [];
    server.use(
      http.put("/api/matches/match-1/note", async ({ request }) => {
        requests.push({ body: await request.json(), key: request.headers.get("Idempotency-Key") });
        return requests.length === 1 ? new HttpResponse(null, { status: 500 }) : saved();
      }),
      http.get("/api/matches/match-1", () => new HttpResponse(null, { status: 503 })),
    );
    const save = screen.getByRole("button", { name: "保存" });
    await user.click(save);
    await screen.findByRole("alert");
    expect(input).toHaveValue(draft);
    await user.click(save);
    await screen.findByText("保存後の表示を更新できませんでした");
    expect(screen.getByText("保存しました")).toBeInTheDocument();
    expect(screen.getByText(draft)).toBeInTheDocument();
    expect(screen.queryByText(/ぽんたが/u)).not.toBeInTheDocument();
    expect(requests[0]?.body).toEqual(originalSave);
    expect(requests[0]?.key).toMatch(uuidV4);
    expect(requests[1]).toEqual(requests[0]);

    server.use(
      http.get("/api/matches/match-1", () => HttpResponse.json(matchWithNote(draft, "committed"))),
    );
    await user.click(screen.getByRole("button", { name: "メモの表示を再取得" }));
    expect(await screen.findByText(/ぽんたが/u)).toBeInTheDocument();
    expect(screen.queryByText("保存後の表示を更新できませんでした")).not.toBeInTheDocument();
    expect(requests).toHaveLength(2);
  });

  it("does not label cached data as latest or change versions when a conflict refresh fails", async () => {
    renderNote();
    const input = await editNote();
    const requests: unknown[] = [];
    server.use(
      http.put("/api/matches/match-1/note", async ({ request }) => {
        requests.push(await request.json());
        return conflict();
      }),
      http.get("/api/matches/match-1", () => new HttpResponse(null, { status: 503 })),
    );
    await user.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText(/最新版を取得できませんでした/u);
    expect(screen.queryByText("保存済みの最新版")).not.toBeInTheDocument();
    expect(input).toHaveValue(draft);
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(requests).toEqual([originalSave, originalSave]));
  });

  it("keeps the original edit version across a refresh and uses the conflict version only on explicit retry", async () => {
    const { queryClient } = renderNote();
    const input = await editNote();
    let current = matchWithNote("編集中に更新されたメモ", "intermediate");
    const requests: unknown[] = [];
    const keys: Array<string | null> = [];
    server.use(
      http.get("/api/matches/match-1", () => HttpResponse.json(current)),
      http.put("/api/matches/match-1/note", async ({ request }) => {
        requests.push(await request.json());
        keys.push(request.headers.get("Idempotency-Key"));
        if (requests.length === 1) {
          current = matchWithNote("別の利用者のメモ", "latest");
          return conflict();
        }
        current = matchWithNote(draft, "committed");
        return saved();
      }),
    );
    await act(() => queryClient.invalidateQueries({ queryKey: matchKeys.detail("match-1") }));
    expect(input).toHaveValue(draft);
    await user.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText("別の利用者のメモ");
    expect(input).toHaveValue(draft);
    expect(requests).toEqual([originalSave]);
    await user.click(screen.getByRole("button", { name: "この入力で再試行" }));
    await screen.findByText("保存しました");
    expect(requests).toEqual([originalSave, { body: draft, expectedVersion: "latest" }]);
    expect(keys[1]).toMatch(uuidV4);
    expect(keys[1]).not.toEqual(keys[0]);
  });
});
