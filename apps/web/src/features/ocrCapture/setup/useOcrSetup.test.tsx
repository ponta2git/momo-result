import { QueryClientProvider } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { describe, expect, it, vi } from "vitest";

import { OcrSetupPanel } from "@/features/ocrCapture/setup/OcrSetupPanel";
import type { OcrSetupValues } from "@/features/ocrCapture/setup/ocrSetupSchema";
import { useOcrSetup } from "@/features/ocrCapture/setup/useOcrSetup";
import { heldEventKeys, masterKeys } from "@/shared/api/queryKeys";
import { createDeferred } from "@/test/deferred";
import { makeHeldEventRecordContext, makeHeldEventResponse } from "@/test/factories/heldEvents";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { selectOption } from "@/test/selectOption";

setupMsw();

const selections: OcrSetupValues = {
  gameTitleId: "gt_momotetsu_2",
  mapMasterId: "map_east",
  ownerMemberId: "member_ponta",
  seasonMasterId: "season_current",
};

function renderSetup(client: QueryClient, initial: Partial<OcrSetupValues> = {}) {
  const initialValue = { ...selections, ...initial };
  function Setup() {
    const { options, panel, resolution, value } = useOcrSetup({ enabled: true, initialValue });
    return (
      <>
        <OcrSetupPanel view={panel} />
        <output aria-label="setup value">{JSON.stringify(value)}</output>
        <button type="button" disabled={options.refreshing} onClick={options.retry}>
          選択肢を再取得
        </button>
        <button type="button" disabled={resolution.kind !== "ready"}>
          読み取りを開始
        </button>
      </>
    );
  }
  render(
    <QueryClientProvider client={client}>
      <Setup />
    </QueryClientProvider>,
  );
}

function cacheMasters(client: QueryClient, missing?: "map" | "season") {
  client.setQueryDefaults(masterKeys.all(), { staleTime: Number.POSITIVE_INFINITY });
  client.setQueryData(masterKeys.gameTitles.list(), { items: mswState.gameTitles });
  client.setQueryData(masterKeys.mapMasters.list(selections.gameTitleId), {
    items: missing === "map" ? [] : mswState.mapMasters,
  });
  client.setQueryData(masterKeys.seasonMasters.list(selections.gameTitleId), {
    items: missing === "season" ? [] : mswState.seasonMasters,
  });
}

function readSetupValue(): OcrSetupValues {
  return JSON.parse(screen.getByLabelText("setup value").textContent ?? "{}") as OcrSetupValues;
}

describe("useOcrSetup", () => {
  it.each(["map", "season"] as const)(
    "keeps OCR unavailable when the selected %s no longer exists, and recovers on reload",
    async (missing) => {
      const user = userEvent.setup();
      const queryClient = createTestQueryClient();
      cacheMasters(queryClient, missing);
      renderSetup(queryClient);
      expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeDisabled();
      expect(readSetupValue()).toEqual(selections);
      await user.click(screen.getByRole("button", { name: "選択肢を再取得" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeEnabled(),
      );
    },
  );

  it("keeps an unscoped capture unassigned and reads the directory only on opening and retry", async () => {
    const user = userEvent.setup();
    const requests: URLSearchParams[] = [];
    const eventRead = vi.fn(() => HttpResponse.error());
    const event = makeHeldEventResponse({ id: "held-picked", nextMatchNo: 2 });
    const recordContext = vi.fn(() =>
      HttpResponse.json(makeHeldEventRecordContext({ ...event, nextMatchNo: 8 })),
    );
    server.use(
      http.get("/api/held-events", ({ request }) => {
        requests.push(new URL(request.url).searchParams);
        return requests.length === 1 ? HttpResponse.error() : HttpResponse.json({ items: [event] });
      }),
      http.get("/api/held-events/held-picked/record-context", recordContext),
      http.get("/api/held-events/*", eventRead),
    );
    renderSetup(createTestQueryClient(), { mapMasterId: "", seasonMasterId: "" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeEnabled(),
    );
    expect(readSetupValue()).toEqual(selections);
    expect(requests).toHaveLength(0);
    expect(eventRead).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "開催（任意）を変更" }));
    const retry = await screen.findByRole("button", { name: "開催候補を再取得" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.get("page")).toBe("1");
    expect(requests[0]?.get("pageSize")).toBe("20");
    expect(requests[0]?.has("limit")).toBe(false);
    await user.click(retry);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "開催候補を再取得" })).not.toBeInTheDocument(),
    );
    expect(requests).toHaveLength(2);
    expect(recordContext).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("radio", { name: "2026/01/01 09:00" }));
    await waitFor(() => expect(screen.getByLabelText("試合番号")).toHaveValue(8));
    expect(readSetupValue().heldEventId).toBe("held-picked");
    expect(recordContext).toHaveBeenCalledOnce();
    expect(eventRead).not.toHaveBeenCalled();
  });

  it("retains edits made while setup choices are refreshing", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const otherMap = { ...mswState.mapMasters[0]!, id: "map_west", name: "西日本編" };
    const otherSeason = {
      ...mswState.seasonMasters[0]!,
      id: "season_previous",
      name: "前シーズン",
    };
    mswState.mapMasters.push(otherMap);
    mswState.seasonMasters.push(otherSeason);
    cacheMasters(queryClient);
    const heldEvent = makeHeldEventResponse({ id: "held-editing", nextMatchNo: 8 });
    queryClient.setQueryDefaults(heldEventKeys.all(), { staleTime: Number.POSITIVE_INFINITY });
    queryClient.setQueryData(heldEventKeys.recordContext(heldEvent.id), {
      kind: "found",
      value: makeHeldEventRecordContext(heldEvent),
    });

    const directory = vi.fn(() => HttpResponse.error());
    const refreshResponse = createDeferred();
    server.use(
      ...["/api/game-titles", "/api/map-masters", "/api/season-masters"].map((path) =>
        http.get(path, async () => {
          await refreshResponse.promise;
        }),
      ),
      http.get("/api/held-events", directory),
      http.get(`/api/held-events/${heldEvent.id}/record-context`, async () => {
        await refreshResponse.promise;
        return HttpResponse.json(makeHeldEventRecordContext({ ...heldEvent, nextMatchNo: 9 }));
      }),
    );

    renderSetup(queryClient, { heldEventId: heldEvent.id });
    await waitFor(() => expect(screen.getByLabelText("試合番号")).toHaveValue(8));

    try {
      const refresh = screen.getByRole("button", { name: "選択肢を再取得" });
      await user.click(refresh);
      await waitFor(() => expect(refresh).toBeDisabled());
      await selectOption(user, screen.getByRole("combobox", { name: "マップ" }), otherMap.id);
      await selectOption(user, screen.getByRole("combobox", { name: "シーズン" }), otherSeason.id);
      await selectOption(user, screen.getByRole("combobox", { name: "オーナー" }), "member_eu");
      await user.tripleClick(screen.getByLabelText("試合番号"));
      await user.keyboard("12");
      expect(screen.getByLabelText("試合番号")).toHaveValue(12);
    } finally {
      refreshResponse.resolve();
    }

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "選択肢を再取得" })).toBeEnabled(),
    );
    expect(directory).not.toHaveBeenCalled();
    expect(readSetupValue()).toEqual({
      gameTitleId: selections.gameTitleId,
      heldEventId: heldEvent.id,
      mapMasterId: otherMap.id,
      matchNoInEvent: 12,
      ownerMemberId: "member_eu",
      seasonMasterId: otherSeason.id,
    });
    expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeEnabled();
  });

  it.each([
    { cached: "found", status: 500 },
    { cached: "notFound", status: 404 },
  ] as const)(
    "waits for a successful context read after a cached $cached and a non-authoritative $status",
    async ({ cached, status }) => {
      const user = userEvent.setup();
      const queryClient = createTestQueryClient();
      const event = makeHeldEventResponse({ id: "held-requested", nextMatchNo: 3 });
      queryClient.setQueryData(
        heldEventKeys.recordContext(event.id),
        cached === "found"
          ? { kind: "found", value: makeHeldEventRecordContext(event) }
          : { kind: "notFound" },
      );
      queryClient.setQueryData(heldEventKeys.list({ page: 1, pageSize: 20 }), { items: [event] });
      const firstRequest = createDeferred();
      const firstResponse = createDeferred();
      server.use(
        http.get(
          "/api/held-events/held-requested/record-context",
          async () => {
            firstRequest.resolve();
            await firstResponse.promise;
            return HttpResponse.json({ detail: "temporarily unavailable" }, { status });
          },
          { once: true },
        ),
        http.get("/api/held-events/held-requested/record-context", () =>
          HttpResponse.json(makeHeldEventRecordContext({ ...event, nextMatchNo: 8 })),
        ),
      );
      renderSetup(queryClient, { heldEventId: event.id });
      try {
        await firstRequest.promise;
        expect(readSetupValue().heldEventId).toBe(event.id);
        expect(readSetupValue().matchNoInEvent).toBeUndefined();
        expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeDisabled();
      } finally {
        firstResponse.resolve();
      }
      await screen.findByText("応答を受け取れませんでした。");
      expect(readSetupValue().heldEventId).toBe(event.id);
      expect(readSetupValue().matchNoInEvent).toBeUndefined();
      if (cached === "found") {
        await user.type(screen.getByLabelText("試合番号"), "12");
      }
      expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeDisabled();

      await user.click(screen.getByRole("button", { name: "選択肢を再取得" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "読み取りを開始" })).toBeEnabled(),
      );
      expect(readSetupValue().heldEventId).toBe(event.id);
      expect(readSetupValue().matchNoInEvent).toBe(cached === "found" ? 12 : 8);
    },
  );

  it("clears a missing event even if it remains on a cached directory page", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(heldEventKeys.list({ page: 1, pageSize: 20 }), {
      items: [makeHeldEventResponse({ id: "held-missing" })],
    });
    server.use(
      http.get("/api/held-events/held-missing/record-context", () =>
        HttpResponse.json(
          {
            type: "about:blank",
            title: "Not Found",
            status: 404,
            detail: "Held event not found",
            code: "NOT_FOUND",
          },
          { status: 404 },
        ),
      ),
    );

    renderSetup(queryClient, { heldEventId: "held-missing", matchNoInEvent: 9 });
    await waitFor(() => expect(readSetupValue().heldEventId).toBe(""));
    expect(readSetupValue().matchNoInEvent).toBeUndefined();
  });
});
