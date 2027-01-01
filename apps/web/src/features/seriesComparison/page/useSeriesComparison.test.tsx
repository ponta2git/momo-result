import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Link, Outlet } from "react-router";
import { beforeAll, describe, expect, it } from "vitest";

import {
  OutlookWorkspaceProvider,
  useOutlookWorkspaceStore,
} from "@/features/seriesComparison/outlook/OutlookWorkspaceProvider";
import {
  adoptOutlookSummary,
  updateOutlookEntry,
} from "@/features/seriesComparison/outlook/outlookWorkspaceState";
import type { OutlookWorkspaceState } from "@/features/seriesComparison/outlook/outlookWorkspaceState";
import { useSeriesComparison } from "@/features/seriesComparison/page/useSeriesComparison";
import { decodeSeriesAnalysisArtifact } from "@/shared/api/seriesAnalysisArtifactDecoder";
import { seriesAnalysisMatchContextQueryOptions } from "@/shared/api/seriesAnalysisQueryOptions";
import { useAuthStatus } from "@/shared/auth/useAuthStatus";
import { canonicalResultMemberIds } from "@/shared/domain/members";
import { setDevUser } from "@/test/auth";
import { createDeferred } from "@/test/deferred";
import { setupMsw } from "@/test/msw/lifecycle";
import {
  analysisArtifact,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisExcludedMatchContext,
  makeSeriesAnalysisMatchContext,
  makeSeriesAnalysisScopeStatus,
} from "@/test/msw/seriesAnalysisFixtures";
import { makeSeriesAnalysisOutlookSummary } from "@/test/msw/seriesAnalysisOutlookFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";

setupMsw();

// Query lifecycle is the oracle here; prepare the large generated validator before timed UI waits.
beforeAll(() =>
  Promise.all([
    decodeSeriesAnalysisArtifact("aggregateV5", makeSeriesAnalysisAggregate()),
    decodeSeriesAnalysisArtifact(
      "matchContext",
      makeSeriesAnalysisExcludedMatchContext("not_in_scope"),
    ),
  ]),
);

function ComparisonHarness({
  onFocusChange,
}: {
  onFocusChange?: (matchId: string | undefined) => void;
}) {
  const comparison = useSeriesComparison();

  useEffect(
    () => onFocusChange?.(comparison.filters.selection.focusMatchId),
    [onFocusChange, comparison.filters.selection.focusMatchId],
  );

  return (
    <>
      <output aria-label="analysis readiness">
        {comparison.resource.data ? "ready" : "loading"}
      </output>
      <output aria-label="analysis focus">{comparison.filters.selection.focusMatchId ?? ""}</output>
      <output aria-label="loaded focus">{comparison.focus.data?.matchId ?? ""}</output>
      {comparison.focus.hasError ? <p>選択試合の取得失敗</p> : null}
      {comparison.focus.notice ? <p aria-label="focus notice">{comparison.focus.notice}</p> : null}
      <button type="button" onClick={() => comparison.actions.focusMatch("match-excluded")}>
        対象外の試合を選択
      </button>
    </>
  );
}

/** Pages render only after the signed-in account is known, as AuthenticatedRoute does. */
function AfterSignIn({ children }: { children: ReactNode }) {
  return useAuthStatus().isAuthenticated ? children : null;
}

const outlook = "/analytics/series?gameTitleId=gt_momotetsu_2&view=outlook";
const matchContextPath = "/api/analytics/series-comparison/v3/match-context";
const focusedUrl = "/analytics/series?gameTitleId=gt_momotetsu_2&focusMatchId=match-12&view=flow";

function contextError(status: number, code: string) {
  return HttpResponse.json(
    { type: "about:blank", title: "Unavailable", detail: "Unavailable", status, code },
    { status },
  );
}

function RetainedOutlookHarness({ initial }: { initial: OutlookWorkspaceState }) {
  const store = useOutlookWorkspaceStore();
  const state = useSyncExternalStore(store.subscribe, store.read);
  return (
    <>
      <button type="button" onClick={() => store.commit(initial)}>
        試算を用意
      </button>
      <output aria-label="retained average input">{state?.entries[0].meanDraft ?? ""}</output>
      <Link to={outlook}>同じ比較へ戻る</Link>
      <Link to="/analytics/series?gameTitleId=gt_momotetsu_2&view=outlook&seasonMasterId=season_current">
        シーズンを変更
      </Link>
      <Link to="/analytics/series?gameTitleId=gt_momotetsu_2&view=outlook&seasonMasterId=season_without_matches">
        一覧にないシーズンを指定
      </Link>
      <Link to="/analytics/series?gameTitleId=gt_momotetsu_2&view=review">目的だけ変更</Link>
      <Link
        to={`/analytics/series?gameTitleId=gt_momotetsu_2&view=review&focusMemberId=${canonicalResultMemberIds[0]}&rivalMemberId=${canonicalResultMemberIds[2]}`}
      >
        振り返りで人物を変更
      </Link>
    </>
  );
}

function waitForAnalysis() {
  return waitFor(() =>
    expect(screen.getByLabelText("analysis readiness")).toHaveTextContent("ready"),
  );
}

async function renderTrial(path = outlook) {
  const user = userEvent.setup();
  const adopted = adoptOutlookSummary(
    undefined,
    await makeSeriesAnalysisOutlookSummary(),
    "gt_momotetsu_2||",
    [canonicalResultMemberIds[0], canonicalResultMemberIds[1]],
  );
  if (!adopted) throw new Error("Synthetic fixture must contain the selected people");
  const initial = updateOutlookEntry(adopted, 0, { meanDraft: "2.30" });
  const { router } = renderWithRouter(createTestQueryClient(), path, [
    {
      element: (
        <OutlookWorkspaceProvider>
          <RetainedOutlookHarness initial={initial} />
          <Outlet />
        </OutlookWorkspaceProvider>
      ),
      children: [
        { path: "/matches", element: <p>戦績を確認中</p> },
        { path: "/analytics/series", element: <ComparisonHarness /> },
      ],
    },
  ]);
  if (path === outlook) await waitForAnalysis();
  await user.click(screen.getByRole("button", { name: "試算を用意" }));
  expect(screen.getByLabelText("retained average input")).toHaveTextContent("2.30");
  return { user, router };
}

describe("useSeriesComparison", () => {
  it.each([true, false])(
    "keeps the trial while a URL-only scope is unverified and changes it only for a valid new scope: %s",
    async (validIdentity) => {
      const identityGate = createDeferred();
      let identityRequested = false;
      server.use(
        http.get("/api/analytics/series-comparison/v2/scope-status", async ({ request }) => {
          const params = new URL(request.url).searchParams;
          const seasonMasterId = params.get("seasonMasterId");
          if (seasonMasterId !== "season_without_matches") return;
          identityRequested = true;
          await identityGate.promise;
          return HttpResponse.json(
            makeSeriesAnalysisScopeStatus({
              artifactId: params.get("artifactId"),
              seasonMasterId,
              seasonName: validIdentity ? "記録のないシーズン" : null,
              state: validIdentity ? "empty" : "invalid",
              invalidFields: validIdentity ? [] : ["seasonMasterId"],
              currentHasMatches: false,
              publishedHasMatches: false,
            }),
          );
        }),
      );
      const { user, router } = await renderTrial();
      await user.click(screen.getByRole("link", { name: "一覧にないシーズンを指定" }));
      await waitFor(() => expect(identityRequested).toBe(true));
      expect(screen.getByLabelText("retained average input")).toHaveTextContent("2.30");
      const season = () => new URLSearchParams(router.state.location.search).get("seasonMasterId");
      expect(season()).toBe("season_without_matches");
      await act(async () => identityGate.resolve());
      if (validIdentity) {
        await waitFor(() =>
          expect(screen.getByLabelText("retained average input")).toBeEmptyDOMElement(),
        );
        expect(season()).toBe("season_without_matches");
      } else {
        await waitFor(() => expect(season()).toBeNull());
        expect(screen.getByLabelText("retained average input")).toHaveTextContent("2.30");
      }
    },
  );

  it("preserves input for a purpose change but discards it when the pair changes while outlook is hidden", async () => {
    const { user } = await renderTrial();
    await user.click(screen.getByRole("link", { name: "目的だけ変更" }));
    await waitForAnalysis();
    expect(screen.getByLabelText("retained average input")).toHaveTextContent("2.30");
    await user.click(screen.getByRole("link", { name: "振り返りで人物を変更" }));
    await waitFor(() =>
      expect(screen.getByLabelText("retained average input")).toBeEmptyDOMElement(),
    );
    await user.click(screen.getByRole("link", { name: "同じ比較へ戻る" }));
    await waitForAnalysis();
    expect(screen.getByLabelText("retained average input")).toBeEmptyDOMElement();
  });

  it("retains the same comparison while uncached options reload, then discards it for a real scope change", async () => {
    const optionsGate = createDeferred();
    let optionsRequested = false;
    server.use(
      http.get("/api/analytics/series-comparison/v2/options", async () => {
        optionsRequested = true;
        await optionsGate.promise;
      }),
    );
    const { user } = await renderTrial("/matches");
    await user.click(screen.getByRole("link", { name: "同じ比較へ戻る" }));
    await waitFor(() => expect(optionsRequested).toBe(true));
    expect(screen.getByLabelText("retained average input")).toHaveTextContent("2.30");
    await act(async () => optionsGate.resolve());
    await waitForAnalysis();
    expect(screen.getByLabelText("retained average input")).toHaveTextContent("2.30");
    await user.click(screen.getByRole("link", { name: "シーズンを変更" }));
    await waitFor(() =>
      expect(screen.getByLabelText("retained average input")).toBeEmptyDOMElement(),
    );
  });

  it("clears and explains the same excluded focus every time it is selected", async () => {
    const user = userEvent.setup();
    const observedFocusMatches: string[] = [];
    const recordFocus = (matchId: string | undefined) => {
      if (matchId) observedFocusMatches.push(matchId);
    };
    server.use(
      http.get("/api/analytics/series-comparison/v3/match-context", ({ request }) => {
        return HttpResponse.json(
          makeSeriesAnalysisExcludedMatchContext(
            "not_in_scope",
            new URL(request.url).searchParams.get("matchId") ?? "match-excluded",
          ),
        );
      }),
    );
    const { router } = renderWithRouter(
      createTestQueryClient(),
      "/analytics/series?gameTitleId=gt_momotetsu_2&view=flow",
      [{ path: "/analytics/series", element: <ComparisonHarness onFocusChange={recordFocus} /> }],
    );
    await waitForAnalysis();

    const selectExcludedMatch = screen.getByRole("button", { name: "対象外の試合を選択" });
    for (const expected of [["match-excluded"], ["match-excluded", "match-excluded"]]) {
      await user.click(selectExcludedMatch);
      await waitFor(() => expect(observedFocusMatches).toEqual(expected));
      await waitFor(() => expect(router.state.location.search).not.toContain("focusMatchId"));
      expect(screen.getByLabelText("analysis focus")).toBeEmptyDOMElement();
      expect(screen.getByLabelText("focus notice")).toHaveTextContent(
        "選択した試合は現在の比較条件に含まれないため、強調表示を解除しました。",
      );
    }
  });

  it("replaces only a missing match and scopes its explanation to that visit", async () => {
    server.use(
      http.get(matchContextPath, ({ request }) => {
        if (new URL(request.url).searchParams.get("matchId") === "missing")
          return contextError(404, "NOT_FOUND");
        return HttpResponse.json(makeSeriesAnalysisMatchContext());
      }),
    );
    const remaining = "ownerMetric=assets.average&gameTitleId=gt_momotetsu_2&view=context";
    const { router } = renderWithRouter(
      createTestQueryClient(),
      [focusedUrl, `/analytics/series?${remaining}&focusMatchId=missing#metric-owner`],
      [{ path: "/analytics/series", element: <ComparisonHarness /> }],
    );
    expect(await screen.findByLabelText("focus notice")).toHaveTextContent(
      "試合が見つからないため",
    );
    expect(router.state.historyAction).toBe("REPLACE");
    expect(router.state.location).toMatchObject({ search: `?${remaining}`, hash: "#metric-owner" });
    expect(screen.queryByText("選択試合の取得失敗")).not.toBeInTheDocument();
    await act(async () => router.navigate(-1));
    await waitFor(() =>
      expect(screen.getByLabelText("loaded focus")).toHaveTextContent("match-12"),
    );
    expect(screen.queryByLabelText("focus notice")).not.toBeInTheDocument();
    await act(async () => router.navigate(1));
    expect(screen.getByLabelText("analysis focus")).toBeEmptyDOMElement();
    expect(screen.queryByLabelText("focus notice")).not.toBeInTheDocument();
  });

  it("drops the exclusion reason after a scope change even when no other match is selected", async () => {
    server.use(
      http.get(matchContextPath, () =>
        HttpResponse.json(makeSeriesAnalysisExcludedMatchContext("match_changed_since_artifact")),
      ),
    );
    const { router } = renderWithRouter(createTestQueryClient(), focusedUrl, [
      { path: "/analytics/series", element: <ComparisonHarness /> },
    ]);
    expect(await screen.findByLabelText("focus notice")).toHaveTextContent("分析後に更新");
    await act(async () =>
      router.navigate(
        "/analytics/series?gameTitleId=gt_momotetsu_2&seasonMasterId=season_current&view=flow",
      ),
    );
    expect(screen.queryByLabelText("focus notice")).not.toBeInTheDocument();
  });

  it.each([
    [410, "ANALYSIS_ARTIFACT_EXPIRED"],
    [503, "SERVICE_UNAVAILABLE"],
    [404, "OTHER"],
  ] as const)(
    "retains the selected match on %s %s and recovers an expired read once",
    async (status, code) => {
      let calls = 0;
      server.use(
        http.get(matchContextPath, () => {
          calls += 1;
          return calls === 1
            ? contextError(status, code)
            : HttpResponse.json(makeSeriesAnalysisMatchContext());
        }),
      );
      const { router } = renderWithRouter(createTestQueryClient(), focusedUrl, [
        { path: "/analytics/series", element: <ComparisonHarness /> },
      ]);
      if (status === 410) {
        await waitFor(() =>
          expect(screen.getByLabelText("loaded focus")).toHaveTextContent("match-12"),
        );
        expect(calls).toBe(2);
      } else {
        expect(await screen.findByText("選択試合の取得失敗")).toBeInTheDocument();
        expect(calls).toBe(1);
      }
      expect(new URLSearchParams(router.state.location.search).get("focusMatchId")).toBe(
        "match-12",
      );
      expect(screen.queryByLabelText("focus notice")).not.toBeInTheDocument();
    },
  );

  it("ignores a late not-found response after selecting another match", async () => {
    const gate = createDeferred();
    let waiting = false;
    server.use(
      http.get(matchContextPath, async ({ request }) => {
        if (new URL(request.url).searchParams.get("matchId") === "missing") {
          waiting = true;
          await gate.promise;
          return contextError(404, "NOT_FOUND");
        }
        return HttpResponse.json(makeSeriesAnalysisMatchContext());
      }),
    );
    const { router } = renderWithRouter(
      createTestQueryClient(),
      focusedUrl.replace("match-12", "missing"),
      [{ path: "/analytics/series", element: <ComparisonHarness /> }],
    );
    await waitFor(() => expect(waiting).toBe(true));
    await act(async () => router.navigate(focusedUrl));
    await waitFor(() =>
      expect(screen.getByLabelText("loaded focus")).toHaveTextContent("match-12"),
    );
    await act(async () => gate.resolve());
    expect(router.state.location.search).toContain("focusMatchId=match-12");
    expect(screen.queryByLabelText("focus notice")).not.toBeInTheDocument();
  });

  it.each([true, false])(
    "waits for the live response before clearing a cached not-found match (recovered: %s)",
    async (recovered) => {
      const gate = createDeferred();
      let calls = 0;
      server.use(
        http.get(matchContextPath, async () => {
          calls += 1;
          if (calls === 1) return contextError(404, "NOT_FOUND");
          await gate.promise;
          return recovered
            ? HttpResponse.json(makeSeriesAnalysisMatchContext())
            : contextError(503, "SERVICE_UNAVAILABLE");
        }),
      );
      const client = createTestQueryClient();
      await client.fetchQuery(
        seriesAnalysisMatchContextQueryOptions({
          gameTitleId: analysisArtifact.gameTitleId,
          artifactId: analysisArtifact.artifactId,
          matchId: "match-12",
        }),
      );
      const { router } = renderWithRouter(client, focusedUrl, [
        { path: "/analytics/series", element: <ComparisonHarness /> },
      ]);
      await waitFor(() => expect(calls).toBe(2));
      await act(async () => gate.resolve());
      if (recovered) {
        await waitFor(() =>
          expect(screen.getByLabelText("loaded focus")).toHaveTextContent("match-12"),
        );
      } else {
        expect(await screen.findByText("選択試合の取得失敗")).toBeInTheDocument();
      }
      expect(router.state.location.search).toContain("focusMatchId=match-12");
      expect(screen.queryByLabelText("focus notice")).not.toBeInTheDocument();
    },
  );

  it("starts an unspecified outlook from the signed-in player and writes the pair to the URL", async () => {
    setDevUser();
    const { router } = renderWithRouter(createTestQueryClient(), outlook, [
      {
        path: "/analytics/series",
        element: (
          <OutlookWorkspaceProvider>
            <AfterSignIn>
              <ComparisonHarness />
            </AfterSignIn>
          </OutlookWorkspaceProvider>
        ),
      },
    ]);
    await waitForAnalysis();
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toMatchObject({
      focusMemberId: "member_ponta",
      rivalMemberId: "member_eu",
    });
  });
});
