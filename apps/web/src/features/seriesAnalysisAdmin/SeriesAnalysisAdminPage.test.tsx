import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeAll, describe, expect, it } from "vitest";

import { OperationsRoute } from "@/app/routeGuards";
import { SeriesAnalysisAdminPage } from "@/features/seriesAnalysisAdmin/SeriesAnalysisAdminPage";
import { seriesAnalysisKeys, seriesPlayerRadarKeys } from "@/shared/api/queryKeys";
import type { SeriesAnalysisRecalculationAccepted } from "@/shared/api/seriesAnalysis";
import { decodeSeriesAnalysisAdminOverview } from "@/shared/api/seriesAnalysisEnvelopeSchemas";
import { getAuthorization } from "@/shared/auth/authorizationQueryAdapter";
import { ToastHost } from "@/shared/ui/feedback/ToastHost";
import { AppMotionProvider } from "@/shared/ui/motion/AppMotionProvider";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { mswState } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import {
  makePlayerRadarOperation,
  makePointRadarPreview,
  makePointRadarState,
} from "@/test/msw/playerRadarFixtures";
import { makeSeriesAnalysisAdminOverview } from "@/test/msw/seriesAnalysisFixtures";
import { readyProposalHandlers } from "@/test/msw/seriesAnalysisHandlers";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";
import { uuidV4 } from "@/test/uuid";

setupMsw();
// Load both panel modules and their validators before checking which requests each tab starts.
beforeAll(() =>
  Promise.all([
    import("@/features/seriesAnalysisAdmin/radar/PlayerRadarAdministration"),
    import("@/features/seriesAnalysisAdmin/radar/PlayerRadarHistory"),
    import("@/shared/api/generatedContracts/series-analysis-radar-validators.generated"),
    decodeSeriesAnalysisAdminOverview(makeSeriesAnalysisAdminOverview()),
  ]),
);

const adminPath = "/admin/analysis?gameTitleId=gt_momotetsu_2";

function renderPage({
  guarded = false,
  initialEntries = adminPath,
}: {
  guarded?: boolean;
  initialEntries?: string | string[];
} = {}) {
  setDevUser();
  const client = createTestQueryClient();
  const page = <SeriesAnalysisAdminPage />;
  const { router } = renderWithRouter(client, initialEntries, [
    { path: "/previous", element: <p>移動前のページ</p> },
    {
      path: "/admin/analysis",
      element: (
        <AppMotionProvider>
          {guarded ? <OperationsRoute>{page}</OperationsRoute> : page}
          <ToastHost />
        </AppMotionProvider>
      ),
    },
  ]);
  return { client, router };
}

async function confirmProposal(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "変更案を編集" }));
  const apply = screen.getByRole("button", { name: "変更を適用" });
  await waitFor(() => expect(apply).toBeEnabled());
  await user.click(apply);
  const dialog = screen.getByRole("alertdialog");
  const confirm = within(dialog).getByRole("button", { name: "作品全体に適用する" });
  await waitFor(() => expect(confirm).toBeEnabled());
  await user.click(confirm);
  return dialog;
}

function twoTitlesOverview() {
  const overview = makeSeriesAnalysisAdminOverview();
  const nextTitle = { gameTitleId: "title-next", gameTitleName: "次の作品" };
  overview.titleOptions.push({ ...nextTitle, confirmedMatchCount: 0 });
  return http.get("/api/admin/series-analysis/overview", ({ request }) => {
    const isNext = new URL(request.url).searchParams.get("gameTitleId") === nextTitle.gameTitleId;
    return HttpResponse.json({
      ...overview,
      selectedTitle: isNext ? { ...overview.selectedTitle!, ...nextTitle } : overview.selectedTitle,
    });
  });
}

function rejectedCommand() {
  return HttpResponse.json(
    {
      type: "about:blank",
      title: "Unavailable",
      detail: "Do not display provider detail",
      status: 503,
      code: "SERVICE_UNAVAILABLE",
    },
    { status: 503 },
  );
}

describe("SeriesAnalysisAdminPage", () => {
  it("loads revision history directly without starting the current title's radar reads", async () => {
    const gameTitleId = "gt_momotetsu_2";
    server.use(
      http.get("/api/admin/series-analysis/radar/revisions", () =>
        HttpResponse.json({ schemaVersion: 1, items: [], nextCursor: null }),
      ),
    );
    const { client } = renderPage({ initialEntries: `${adminPath}&tab=history` });

    expect(await screen.findByText("改訂履歴はありません")).toBeVisible();
    await waitFor(() =>
      expect(client.getQueryData(seriesAnalysisKeys.adminOverview(gameTitleId))).toBeDefined(),
    );
    expect(client.getQueryState(seriesPlayerRadarKeys.state(gameTitleId))).toBeUndefined();
  });

  it("lets an unlinked operator recalculate the selected title without offering all-title commands", async () => {
    const user = userEvent.setup();
    const account = mswState.loginAccounts.find((entry) => entry.accountId === "account_ponta")!;
    account.role = "operator";
    delete account.playerMemberId;
    const submitted: unknown[] = [];
    server.use(
      http.post("/api/admin/series-analysis/recalculations", async ({ request }) => {
        submitted.push({
          body: await request.clone().json(),
          accountId: request.headers.get("X-Momo-Account-Id"),
          key: request.headers.get("Idempotency-Key"),
        });
      }),
    );
    renderPage({ guarded: true });
    const recalculate = await screen.findByRole("button", { name: "この作品を再計算" });
    expect(recalculate).toBeEnabled();
    expect(screen.queryByRole("button", { name: "全作品を再計算" })).not.toBeInTheDocument();
    await user.click(recalculate);
    expect(await screen.findByText("桃太郎電鉄2の再計算を受け付けました")).toBeVisible();
    expect(submitted).toEqual([
      {
        body: { gameTitleId: "gt_momotetsu_2" },
        accountId: "account_ponta",
        key: expect.stringMatching(uuidV4),
      },
    ]);
  });

  // This scenario crosses both tabs and authorization changes; allow for CI coverage overhead.
  it("closes the all-title confirmation on demotion while keeping the operator's radar scope", async () => {
    const user = userEvent.setup();
    const account = mswState.loginAccounts.find((entry) => entry.accountId === "account_ponta")!;
    async function leaveEditor() {
      await user.click(screen.getByRole("tab", { name: "分析の再計算" }));
      const dialog = await screen.findByRole("alertdialog", {
        name: "未保存の変更を破棄しますか？",
      });
      await user.click(within(dialog).getByRole("button", { name: "破棄して移動" }));
    }
    server.use(...readyProposalHandlers());
    const { client } = renderPage({ guarded: true });
    expect(await screen.findByRole("button", { name: "この作品を再計算" })).toBeEnabled();
    expect(client.getQueryState(seriesPlayerRadarKeys.state("gt_momotetsu_2"))).toBeUndefined();
    await user.click(screen.getByRole("tab", { name: "レーダーの採点基準" }));
    expect(screen.queryByRole("button", { name: "この作品を再計算" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "変更案を編集" }));
    await screen.findByRole("table", { name: "採点基準変更前後の比較" });
    await selectOption(user, screen.getByRole("combobox", { name: "比較するマップ" }), "map_east");
    expect(await screen.findByText(/この比較条件に対象試合はありません/u)).toBeVisible();
    await leaveEditor();
    await user.click(await screen.findByRole("button", { name: "全作品を再計算" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();

    account.role = "operator";
    await act(() => getAuthorization(client, "account_ponta").recheck());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "全作品を再計算" })).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "この作品を再計算" })).toBeEnabled();
    await user.click(screen.getByRole("tab", { name: "レーダーの採点基準" }));
    await user.click(await screen.findByRole("button", { name: "変更案を編集" }));
    expect(screen.getByRole("combobox", { name: "比較するマップ" })).toHaveTextContent("東日本編");
    expect(await screen.findByText(/この比較条件に対象試合はありません/u)).toBeVisible();
    expect(screen.queryByRole("table", { name: "採点基準変更前後の比較" })).not.toBeInTheDocument();

    account.role = "admin";
    await act(() => getAuthorization(client, "account_ponta").recheck());
    await leaveEditor();
    expect(await screen.findByRole("button", { name: "全作品を再計算" })).toBeEnabled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  }, 10_000);

  it("allows an operator command while an obsolete all-title command settles without clearing the new pending state", async () => {
    const user = userEvent.setup();
    const account = mswState.loginAccounts.find((entry) => entry.accountId === "account_ponta")!;
    const oldCommandGate = createDeferred();
    const titleCommandGate = createDeferred();
    const submitted: unknown[] = [];
    let allRequests = 0;
    server.use(
      twoTitlesOverview(),
      http.post("/api/admin/series-analysis/recalculations/all", async () => {
        allRequests += 1;
        await oldCommandGate.promise;
        return HttpResponse.json(
          {
            acceptedAt: "2026-08-09T02:00:00.000Z",
            campaign: { campaignId: "old-campaign", status: "expanding" },
            requestId: "obsolete-admin-command",
            schemaVersion: 1,
            target: null,
            targetCount: 2,
          } satisfies SeriesAnalysisRecalculationAccepted,
          { status: 202 },
        );
      }),
      http.post("/api/admin/series-analysis/recalculations", async ({ request }) => {
        submitted.push(await request.clone().json());
        await titleCommandGate.promise;
      }),
    );
    const { client } = renderPage({ guarded: true });
    await user.click(await screen.findByRole("button", { name: "全作品を再計算" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "全作品を再計算" }),
    );
    await waitFor(() => expect(allRequests).toBe(1));

    account.role = "operator";
    await act(() => getAuthorization(client, "account_ponta").recheck());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    const recalculate = screen.getByRole("button", { name: "この作品を再計算" });
    expect(recalculate).toBeEnabled();
    expect(screen.getByRole("button", { name: "状態を更新" })).toBeEnabled();
    await user.click(recalculate);
    await waitFor(() => expect(submitted).toEqual([{ gameTitleId: "gt_momotetsu_2" }]));

    await act(async () => oldCommandGate.resolve());
    await waitFor(() =>
      expect(
        client
          .getMutationCache()
          .getAll()
          .map(({ state }) => state.data),
      ).toContainEqual(expect.objectContaining({ requestId: "obsolete-admin-command" })),
    );
    await selectOption(user, screen.getByRole("combobox", { name: "対象作品" }), "title-next");
    expect(await screen.findByRole("heading", { name: "次の作品" })).toBeInTheDocument();
    const pending = screen.getByRole("button", { name: "桃太郎電鉄2を受け付け中" });
    expect(pending).toBeDisabled();
    expect(screen.getByRole("button", { name: "状態を更新" })).toBeDisabled();
    await user.click(pending);
    expect(submitted).toHaveLength(1);

    titleCommandGate.resolve();
    expect(await screen.findByText("桃太郎電鉄2の再計算を受け付けました")).toBeVisible();
    expect(screen.queryByText("2作品の再計算を受け付けました")).not.toBeInTheDocument();
    expect(allRequests).toBe(1);
    expect(submitted).toHaveLength(1);
  });

  it("retains a late radar acceptance during auth rechecking and resumes without another POST", async () => {
    const user = userEvent.setup();
    const commandGate = createDeferred();
    const authGate = createDeferred();
    const authStarted = createDeferred();
    const submitted: unknown[] = [];
    const operation = { ...makePlayerRadarOperation(), operationId: "accepted-while-checking" };
    server.use(
      ...readyProposalHandlers(),
      http.post("/api/admin/series-analysis/radar/operations", async ({ request }) => {
        submitted.push(await request.json());
        await commandGate.promise;
        return HttpResponse.json(operation, { status: 202 });
      }),
    );
    const { client } = renderPage({ guarded: true });
    await user.click(await screen.findByRole("tab", { name: "レーダーの採点基準" }));
    await confirmProposal(user);
    await waitFor(() => expect(submitted).toHaveLength(1));
    server.use(
      http.get("/api/auth/me", async () => {
        authStarted.resolve();
        await authGate.promise;
        return HttpResponse.json({
          accountId: "account_ponta",
          displayName: "ぽんた",
          role: "admin",
        });
      }),
    );
    let recheck: Promise<void> | undefined;
    await act(async () => {
      recheck = getAuthorization(client, "account_ponta").recheck();
      await authStarted.promise;
    });
    expect(screen.queryByRole("table", { name: "採点基準変更前後の比較" })).not.toBeInTheDocument();
    await act(async () => commandGate.resolve());
    await waitFor(() =>
      expect(
        client
          .getMutationCache()
          .getAll()
          .map(({ state }) => state.data),
      ).toContainEqual(operation),
    );
    expect(
      client.getQueryData(seriesPlayerRadarKeys.operation("gt_momotetsu_2", operation.operationId)),
    ).toBeUndefined();
    expect(submitted).toHaveLength(1);

    await act(async () => {
      authGate.resolve();
      await recheck;
    });
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "採点基準の適用を受け付けました" })).toBeVisible(),
    );
    expect(screen.getByRole("tab", { name: "分析の再計算" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(
      client.getQueryData(seriesPlayerRadarKeys.operation("gt_momotetsu_2", operation.operationId)),
    ).toEqual(operation);
    expect(submitted).toHaveLength(1);
  });

  it("waits for the default title route to commit before accepting a manual refresh", async () => {
    setDevUser();
    const user = userEvent.setup();
    const routeStarted = createDeferred();
    const routeGate = createDeferred();
    const requestedTitles: Array<string | null> = [];
    server.use(
      http.get("/api/admin/series-analysis/overview", ({ request }) => {
        requestedTitles.push(new URL(request.url).searchParams.get("gameTitleId"));
        const overview = makeSeriesAnalysisAdminOverview();
        for (const job of overview.recentJobs) {
          job.gameTitleName =
            requestedTitles.length === 1 ? "初回の処理履歴" : "更新済みの処理履歴";
        }
        return HttpResponse.json(overview);
      }),
    );
    renderWithRouter(createTestQueryClient(), "/admin/analysis", [
      {
        path: "/admin/analysis",
        loader: async ({ request }) => {
          if (new URL(request.url).searchParams.has("gameTitleId")) {
            routeStarted.resolve();
            await routeGate.promise;
          }
          return null;
        },
        hydrateFallbackElement: <p>読み込み中</p>,
        element: <SeriesAnalysisAdminPage />,
      },
    ]);
    expect(await screen.findByText("初回の処理履歴")).toBeVisible();
    await routeStarted.promise;
    const refresh = screen.getByRole("button", { name: "状態を更新" });
    expect(refresh).toBeDisabled();
    await user.click(refresh);
    expect(requestedTitles).toEqual([null]);

    await act(async () => routeGate.resolve());
    await waitFor(() => expect(screen.getByRole("button", { name: "状態を更新" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "状態を更新" }));
    expect(await screen.findByText("更新済みの処理履歴")).toBeVisible();
    expect(requestedTitles).toEqual([null, "gt_momotetsu_2"]);
  });

  it("opens the recalculation tab on accepted application and announces acceptance once before refresh completes", async () => {
    const user = userEvent.setup();
    const refreshGate = createDeferred();
    let accepted = false;
    const overview = makeSeriesAnalysisAdminOverview();
    const newestJob = {
      ...overview.recentJobs[0]!,
      jobId: "radar-application-job",
      status: "running" as const,
      finishedAt: null,
      elapsedMilliseconds: null,
      resultDisposition: "none" as const,
    };
    server.use(
      http.get("/api/admin/series-analysis/overview", async () => {
        if (accepted) await refreshGate.promise;
        return HttpResponse.json(
          accepted
            ? {
                ...overview,
                globalExecution: { ...overview.globalExecution, runningCount: 1 },
                recentJobs: [newestJob],
              }
            : overview,
        );
      }),
      ...readyProposalHandlers(),
      http.post("/api/admin/series-analysis/radar/operations", () => {
        accepted = true;
        return HttpResponse.json(makePlayerRadarOperation(), { status: 202 });
      }),
    );
    renderPage();
    await user.click(await screen.findByRole("tab", { name: "レーダーの採点基準" }));
    await confirmProposal(user);
    const recalculationTab = screen.getByRole("tab", { name: "分析の再計算" });
    await waitFor(() => expect(recalculationTab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    await waitFor(() => expect(recalculationTab).toHaveFocus());
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "採点基準の適用を受け付けました" })).toBeVisible(),
    );
    expect(screen.getByRole("button", { name: "状態を更新中" })).toBeDisabled();
    expect(screen.queryByText("基準の適用が完了しました")).not.toBeInTheDocument();
    refreshGate.resolve();
    const jobs = screen.getByRole("table", { name: "全作品の直近10件の実行履歴" });
    expect(await within(jobs).findByText("計算中")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "状態を更新" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "状態を更新" })).toBeEnabled());
    expect(screen.getAllByRole("dialog", { name: "採点基準の適用を受け付けました" })).toHaveLength(
      1,
    );
  });

  it("blocks back navigation during apply and moves to recalculation only after acceptance", async () => {
    const user = userEvent.setup();
    const applyGate = createDeferred();
    const submitted: Array<{ kind: string }> = [];
    server.use(
      ...readyProposalHandlers(),
      http.post("/api/admin/series-analysis/radar/operations", async ({ request }) => {
        submitted.push((await request.json()) as { kind: string });
        await applyGate.promise;
        return HttpResponse.json(makePlayerRadarOperation(), { status: 202 });
      }),
    );
    const { router } = renderPage({ initialEntries: ["/previous", `${adminPath}&tab=radar`] });
    await confirmProposal(user);
    await waitFor(() => expect(submitted.map(({ kind }) => kind)).toEqual(["apply"]));

    await act(async () => router.navigate(-1));
    expect(await screen.findByRole("dialog", { name: "処理結果を確認しています" })).toBeVisible();
    expect(router.state.location.pathname).toBe("/admin/analysis");
    expect(new URLSearchParams(router.state.location.search).get("tab")).toBe("radar");
    expect(screen.queryByRole("button", { name: "破棄して移動" })).not.toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "平均順位 2点の境界（位以下）", hidden: true }),
    ).toBeInTheDocument();
    expect(submitted.map(({ kind }) => kind)).toEqual(["apply"]);

    await act(async () => applyGate.resolve());
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "分析の再計算" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(router.state.location.pathname).toBe("/admin/analysis");
    expect(screen.queryByText("移動前のページ")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "平均順位 2点の境界（位以下）", hidden: true }),
    ).not.toBeInTheDocument();
    expect(submitted.map(({ kind }) => kind)).toEqual(["apply"]);
  });

  it("keeps an uncertain application on the radar tab until the same request is confirmed", async () => {
    const user = userEvent.setup();
    const keys: Array<string | null> = [];
    server.use(
      ...readyProposalHandlers(),
      http.post("/api/admin/series-analysis/radar/operations", ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return keys.length === 1
          ? HttpResponse.error()
          : HttpResponse.json(
              { ...makePlayerRadarOperation(), operationId: "recovered-application" },
              { status: 202 },
            );
      }),
    );
    renderPage();
    const radarTab = await screen.findByRole("tab", { name: "レーダーの採点基準" });
    await user.click(radarTab);
    const dialog = await confirmProposal(user);
    expect(await within(dialog).findByText(/操作の受付結果はまだ不明/u)).toBeVisible();
    expect(radarTab).toHaveAttribute("aria-selected", "true");
    expect(
      screen.queryByRole("dialog", { name: "採点基準の適用を受け付けました" }),
    ).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "キャンセル" }));
    await user.click(await screen.findByRole("button", { name: "操作の状態を確認する" }));
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "採点基準の適用を受け付けました" })).toBeVisible(),
    );
    const recalculationTab = screen.getByRole("tab", { name: "分析の再計算" });
    await waitFor(() => expect(recalculationTab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(recalculationTab).toHaveFocus());
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(uuidV4);
    expect(keys[1]).toBe(keys[0]);
  });

  it("closes the accepted manual editor and refreshes the applied basis before returning from recalculation", async () => {
    const user = userEvent.setup();
    const state = makePointRadarState();
    const current = state.currentBasis;
    const candidate = state.candidate;
    if (!current || !candidate?.result?.basis || !candidate.achievementCurve)
      throw new Error("Expected a radar proposal with all seven axes");
    type ManualBasis = Extract<typeof candidate.result.basis, { manual: unknown }>;
    const basis: ManualBasis = {
      ...candidate.result.basis,
      manual: {
        sourceBasisId: current.basisId,
        sourceCandidateId: null,
        monitoringSource: current.basis.source,
      },
      axes: candidate.result.basis.axes.map((axis) => {
        const thresholds = structuredClone(axis.thresholds);
        if (axis.axisId === "averageRank") thresholds[0] = 5.25;
        return { ...axis, q10: null, median: null, q90: null, thresholds };
      }) as ManualBasis["axes"],
    };
    candidate.originKind = "manual";
    candidate.manualInput = {
      achievementCurve: candidate.achievementCurve,
      axes: basis.axes.map(({ axisId, thresholds }) => ({ axisId, thresholds })),
    };
    candidate.sourceBasisId = current.basisId;
    candidate.sourceBasis = current;
    for (const axis of candidate.result.axes) {
      const entered = basis.axes.find((entry) => entry.axisId === axis.axisId);
      if (!entered) throw new Error("Missing manual axis fixture");
      Object.assign(axis, entered, { unavailableReasons: [] });
    }
    candidate.result = {
      ...candidate.result,
      basis,
      windowCount: 0,
      valuesPerAxis: 0,
    };
    const preview = makePointRadarPreview();
    // Raising the first rank boundary from 4.9 to 5.25 changes no fixture scores:
    // every real average rank is already below both boundaries. All 54 values remain present.
    const operation = makePlayerRadarOperation();
    const overview = makeSeriesAnalysisAdminOverview();
    const job = overview.recentJobs[0];
    if (!job) throw new Error("Expected an analysis job fixture");
    let accepted = false;
    let completed = false;
    let radarReads = 0;
    const submitted: unknown[] = [];
    server.use(
      http.get("/api/admin/series-analysis/overview", () =>
        HttpResponse.json({
          ...overview,
          recentJobs:
            accepted && !completed
              ? [
                  {
                    ...job,
                    status: "running",
                    finishedAt: null,
                    elapsedMilliseconds: null,
                    resultDisposition: "none",
                  },
                ]
              : overview.recentJobs,
        }),
      ),
      http.get("/api/admin/series-analysis/radar", () => {
        radarReads += 1;
        return HttpResponse.json(
          completed
            ? {
                ...state,
                currentBasis: {
                  ...current,
                  basisId: candidate.basisId,
                  achievementCurve: candidate.achievementCurve,
                  basis,
                  appliedAt: "2026-10-12T00:02:00Z",
                },
                previousBasis: current,
                candidate: { ...candidate, status: "applied" },
                operations: [
                  { ...operation, status: "succeeded", finishedAt: "2026-10-12T00:02:00Z" },
                ],
              }
            : { ...state, operations: accepted ? [operation] : [] },
        );
      }),
      http.get("/api/admin/series-analysis/radar/preview", () => HttpResponse.json(preview)),
      http.post("/api/admin/series-analysis/radar/operations", async ({ request }) => {
        submitted.push(await request.json());
        accepted = true;
        return HttpResponse.json(operation, { status: 202 });
      }),
    );
    const { client, router } = renderPage();
    await user.click(await screen.findByRole("tab", { name: "レーダーの採点基準" }));
    await user.click(await screen.findByRole("button", { name: "変更案を編集" }));
    expect(screen.getByRole("textbox", { name: "平均順位 2点の境界（位以下）" })).toHaveValue(
      "5.25",
    );
    await user.click(screen.getByRole("button", { name: "変更を適用" }));
    const confirm = within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "作品全体に適用する",
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "分析の再計算" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(submitted).toEqual([
      {
        gameTitleId: state.gameTitleId,
        kind: "apply",
        candidateId: candidate.candidateId,
        previewId: preview.previewId,
        expectedCurrentBasisId: current.basisId,
      },
    ]);
    const jobs = screen.getByRole("table", { name: "全作品の直近10件の実行履歴" });
    expect(await within(jobs).findByText("計算中")).toBeVisible();
    expect(screen.queryByText("基準の適用が完了しました")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "状態を更新" })).toBeEnabled());

    completed = true;
    const readsBeforeRefresh = radarReads;
    await user.click(screen.getByRole("button", { name: "状態を更新" }));
    await waitFor(() =>
      expect(
        client.getQueryData<ReturnType<typeof makePointRadarState>>(
          seriesPlayerRadarKeys.state(state.gameTitleId),
        )?.currentBasis?.basisId,
      ).toBe(candidate.basisId),
    );
    expect(radarReads).toBeGreaterThan(readsBeforeRefresh);
    await waitFor(() => expect(screen.getByRole("button", { name: "状態を更新" })).toBeEnabled());
    const readsBeforeReturn = radarReads;
    await user.click(screen.getByRole("tab", { name: "レーダーの採点基準" }));
    await waitFor(() => expect(radarReads).toBeGreaterThan(readsBeforeReturn));
    const criteria = await screen.findByRole("table", { name: "適用中の採点境界" });
    expect(within(criteria).getByRole("columnheader", { name: "実績達成" })).toBeVisible();
    const boundary = within(criteria).getByRole("row", { name: /^2点 /u });
    expect(within(boundary).getAllByRole("cell")).toHaveLength(7);
    expect(within(boundary).getByText("5.25位以下")).toBeVisible();
    expect(within(boundary).getByText("5pt以上")).toBeVisible();
    expect(within(criteria).queryByText("4.9位以下")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "平均順位 2点の境界（位以下）" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "変更案を編集" })).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "採点境界の変更案" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "分析の再計算" }));
    const readsBeforeHistoryReturn = radarReads;
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => expect(radarReads).toBeGreaterThan(readsBeforeHistoryReturn));
    expect(
      within(await screen.findByRole("table", { name: "適用中の採点境界" })).getByText(
        "5.25位以下",
      ),
    ).toBeVisible();
  });

  it("handles a title-command rejection and clears it when another command succeeds", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/admin/series-analysis/recalculations", rejectedCommand));
    renderPage();

    await user.click(await screen.findByRole("button", { name: "この作品を再計算" }));
    const rejection = "現在処理を完了できません。少し待ってから、もう一度実行してください。";
    expect(await screen.findByText(rejection)).toBeInTheDocument();
    expect(screen.queryByText("Do not display provider detail")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "この作品を再計算" })).toBeEnabled();

    await user.click(await screen.findByRole("button", { name: "全作品を再計算" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "全作品の再計算を予約しますか？",
    });
    await user.click(within(dialog).getByRole("button", { name: "全作品を再計算" }));
    expect(await screen.findByText("1作品の再計算を受け付けました")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.queryByText(rejection)).not.toBeInTheDocument();
  });

  it("shows an all-title failure in its confirmation dialog and supports an explicit retry", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/admin/series-analysis/recalculations/all", rejectedCommand, { once: true }),
    );
    renderPage();
    await user.click(await screen.findByRole("button", { name: "全作品を再計算" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "全作品の再計算を予約しますか？",
    });
    await user.click(within(dialog).getByRole("button", { name: "全作品を再計算" }));
    expect(
      await within(dialog).findByText(
        "現在処理を完了できません。少し待ってから、もう一度実行してください。",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Do not display provider detail")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "全作品を再計算" }));
    expect(await screen.findByText("1作品の再計算を受け付けました")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("keeps a forced run tied to its submitted title while blocking overlapping admin commands", async () => {
    const user = userEvent.setup();
    const commandGate = createDeferred();
    const submitted: unknown[] = [];
    server.use(
      twoTitlesOverview(),
      http.post("/api/admin/series-analysis/recalculations", async ({ request }) => {
        submitted.push(await request.json());
        await commandGate.promise;
        return HttpResponse.json(
          {
            acceptedAt: "2026-08-09T02:00:00.000Z",
            campaign: null,
            requestId: "request-title",
            schemaVersion: 1,
            target: {
              gameTitleId: "gt_momotetsu_2",
              jobId: null,
              requestDisposition: "forced_run_reserved",
            },
            targetCount: 1,
          } satisfies SeriesAnalysisRecalculationAccepted,
          { status: 202 },
        );
      }),
    );
    renderPage();
    await user.click(await screen.findByRole("button", { name: "この作品を再計算" }));
    await waitFor(() => expect(submitted).toEqual([{ gameTitleId: "gt_momotetsu_2" }]));
    expect(screen.getByRole("button", { name: "桃太郎電鉄2を受け付け中" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "全作品を再計算" })).toBeDisabled();

    await selectOption(user, screen.getByRole("combobox", { name: "対象作品" }), "title-next");
    expect(await screen.findByRole("heading", { name: "次の作品" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "桃太郎電鉄2を受け付け中" })).toBeDisabled();
    commandGate.resolve();

    expect(
      await screen.findByRole("heading", { name: "桃太郎電鉄2は現在の計算後に再計算します" }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "この作品を再計算" })).toBeEnabled(),
    );
    expect(screen.getByRole("heading", { name: "次の作品" })).toBeInTheDocument();
    expect(submitted).toHaveLength(1);
  });

  it("recovers an initial overview failure without offering a second reservation for a pending title", async () => {
    const user = userEvent.setup();
    const overview = makeSeriesAnalysisAdminOverview();
    overview.selectedTitle!.pendingManualRun = {
      oldestRequestedAt: "2026-08-09T02:00:00.000Z",
      requestCount: 1,
    };
    server.use(
      http.get("/api/admin/series-analysis/overview", rejectedCommand, { once: true }),
      http.get("/api/admin/series-analysis/overview", () => HttpResponse.json(overview)),
    );
    const { router } = renderPage({ initialEntries: "/admin/analysis" });
    const failure = await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "この作品を再計算" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "状態を再読み込み" }));
    expect(await screen.findByRole("button", { name: "再計算を予約済み" })).toBeDisabled();
    expect(screen.getByText(/処理待ちの手動再計算予約/u)).toBeVisible();
    expect(failure).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "状態を更新" })).toBeEnabled());
    expect(router.state.location.search).toContain("gameTitleId=gt_momotetsu_2");
  });

  it("announces initial loading and preserves successful content through a failed refresh and retry", async () => {
    const user = userEvent.setup();
    const initialGate = createDeferred();
    let requests = 0;
    server.use(
      http.get("/api/admin/series-analysis/overview", async () => {
        requests += 1;
        if (requests === 1) await initialGate.promise;
        return requests === 2
          ? rejectedCommand()
          : HttpResponse.json(makeSeriesAnalysisAdminOverview());
      }),
    );
    renderPage();
    expect(screen.getByRole("status", { name: "戦績分析管理を読み込み中" })).toHaveTextContent(
      "読み込み中",
    );
    initialGate.resolve();
    await user.click(await screen.findByRole("button", { name: "状態を更新" }));
    const retry = await screen.findByRole("button", { name: "状態を再読み込み" });
    expect(screen.getByRole("table", { name: "全作品の直近10件の実行履歴" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "この作品を再計算" })).toBeEnabled();
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "状態を更新" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "状態を再読み込み" })).not.toBeInTheDocument();
    expect(requests).toBe(3);
  });
});
