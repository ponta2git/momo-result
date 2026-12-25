import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { beforeAll, describe, expect, it } from "vitest";

import { SeriesComparisonPage } from "@/features/seriesComparison/page/SeriesComparisonPage";
import { seriesAnalysisKeys } from "@/shared/api/queryKeys";
import { decodeSeriesAnalysisArtifact } from "@/shared/api/seriesAnalysisArtifactDecoder";
import {
  seriesAnalysisAggregateQueryOptions,
  seriesAnalysisMatchContextQueryOptions,
  seriesAnalysisOptionsQueryOptions,
  seriesAnalysisStatusQueryOptions,
} from "@/shared/api/seriesAnalysisQueryOptions";
import { seriesAnalysisScopeStatusQueryOptions } from "@/shared/api/seriesPlayerRadarQueryOptions";
import { createDeferred } from "@/test/deferred";
import { setupMsw } from "@/test/msw/lifecycle";
import {
  analysisArtifact,
  makeFourPlayerSeriesAnalysisMatchContext,
  makeOwnerComparisonAggregate,
  makeSeriesAnalysisAggregate,
  makeSeriesAnalysisStatus,
} from "@/test/msw/seriesAnalysisFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";
import { selectOption } from "@/test/selectOption";

setupMsw();
beforeAll(() => decodeSeriesAnalysisArtifact("aggregateV5", makeSeriesAnalysisAggregate()));

describe("SeriesComparisonPage", () => {
  it("keeps owner metrics usable across changes and clears only the selected match", async () => {
    const user = userEvent.setup();
    let aggregateReads = 0;
    let contextReads = 0;
    server.use(
      http.get("/api/analytics/series-comparison/v5/aggregate", () => {
        aggregateReads += 1;
        return HttpResponse.json(makeOwnerComparisonAggregate());
      }),
      http.get("/api/analytics/series-comparison/v3/match-context", () => {
        contextReads += 1;
        return HttpResponse.json(
          makeFourPlayerSeriesAnalysisMatchContext({ ownerMemberId: "member_akane_mami" }),
        );
      }),
    );
    const queryClient = createTestQueryClient();
    // This regression starts from a loaded, fresh snapshot. Await the real queries (including
    // their generated decoders) and lazy view before timing UI interactions under coverage.
    queryClient.setQueryDefaults(seriesAnalysisKeys.all(), { staleTime: Infinity });
    const query = {
      artifactId: analysisArtifact.artifactId,
      gameTitleId: analysisArtifact.gameTitleId,
    };
    await Promise.all([
      queryClient.fetchQuery(seriesAnalysisOptionsQueryOptions()),
      queryClient.fetchQuery(seriesAnalysisStatusQueryOptions(query.gameTitleId)),
      queryClient.fetchQuery(seriesAnalysisScopeStatusQueryOptions(query)),
      queryClient.fetchQuery(seriesAnalysisAggregateQueryOptions(query)),
      queryClient.fetchQuery(
        seriesAnalysisMatchContextQueryOptions({ ...query, matchId: "match-12" }),
      ),
      import("@/features/seriesComparison/page/SeriesAnalysisContextView"),
    ]);
    const { router } = renderWithRouter(
      queryClient,
      "/analytics/series?gameTitleId=gt_momotetsu_2&view=context&focusMatchId=match-12",
      [{ path: "/analytics/series", Component: SeriesComparisonPage }],
    );
    const selected = within(await screen.findByRole("region", { name: "選択中の試合" }));
    expect(selected.getByRole("link", { name: "第12戦の試合結果を見る" })).toHaveAttribute(
      "href",
      "/matches/match-12",
    );
    const ledger = selected.getByRole("list", { name: "選択中の試合の順位と成績" });
    expect(within(ledger).getAllByRole("listitem")).toHaveLength(4);
    expect(selected.getByText("上位が接戦")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const select = await screen.findByRole("combobox", { name: "オーナー比較の指標" });
    expect(select.closest("[inert]")).toBeNull();
    expect(
      screen.getByRole("columnheader", { name: /あかねまみ.*この試合のオーナー/u }),
    ).toHaveAttribute("data-highlighted", "true");
    let blockedOwnerControl = false;
    const observer = new MutationObserver((records) => {
      blockedOwnerControl ||= records.some(
        (record) =>
          record.oldValue === null &&
          record.target instanceof HTMLElement &&
          record.target.contains(select),
      );
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["inert"],
      attributeOldValue: true,
      subtree: true,
    });
    try {
      for (const [metric, label] of [
        ["rank.distribution", "順位分布"],
        ["assets.average", "平均総資産"],
      ] as const) {
        await selectOption(user, select, metric);
        await screen.findByRole("table", { name: `オーナー別の${label}` });
        expect(screen.getByRole("combobox", { name: "オーナー比較の指標" })).toBe(select);
        expect(select).toHaveFocus();
        expect(blockedOwnerControl).toBe(false);
        expect(
          screen.getByRole("columnheader", { name: /あかねまみ.*この試合のオーナー/u }),
        ).toHaveAttribute("data-highlighted", "true");
        expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toMatchObject(
          {
            ownerMetric: metric,
            focusMatchId: "match-12",
          },
        );
        expect(router.state.location.hash).toBe("#metric-owner");
      }
    } finally {
      observer.disconnect();
    }

    await user.click(selected.getByRole("button", { name: "この試合の選択を解除" }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "選択中の試合" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText("この試合のオーナー")).not.toBeInTheDocument();
    const search = new URLSearchParams(router.state.location.search);
    expect(search.has("focusMatchId")).toBe(false);
    expect(search.get("ownerMetric")).toBe("assets.average");
    expect(screen.getByRole("table", { name: "オーナー別の平均総資産" })).toBeInTheDocument();
    expect(aggregateReads).toBe(1);
    expect(contextReads).toBe(1);
  });

  it("keeps navigation usable while replacement results are pending", async () => {
    const user = userEvent.setup();
    const aggregate = makeSeriesAnalysisAggregate();
    const refresh = createDeferred();
    const requests: Array<string | null> = [];
    let statusRequests = 0;
    const nextArtifact = { ...analysisArtifact, artifactId: "artifact-next", inputRevision: "13" };
    server.use(
      http.get("/api/analytics/series-comparison/v2/status", () => {
        statusRequests += 1;
        return HttpResponse.json(
          makeSeriesAnalysisStatus({
            currentArtifact: statusRequests === 1 ? analysisArtifact : nextArtifact,
          }),
        );
      }),
      http.get("/api/analytics/series-comparison/v5/aggregate", async ({ request }) => {
        const id = new URL(request.url).searchParams.get("artifactId");
        requests.push(id);
        if (id !== nextArtifact.artifactId) return;
        await refresh.promise;
        return HttpResponse.json({ ...aggregate, artifact: nextArtifact });
      }),
    );
    renderWithRouter(
      createTestQueryClient(),
      "/analytics/series?gameTitleId=gt_momotetsu_2&view=overview",
      [{ path: "/analytics/series", Component: SeriesComparisonPage }],
    );
    const heading = await screen.findByRole("heading", { name: "順位と基礎比較" });
    await user.click(await screen.findByRole("button", { name: "表示を更新" }));
    await waitFor(() =>
      expect(requests).toEqual([analysisArtifact.artifactId, nextArtifact.artifactId]),
    );
    await waitFor(() => expect(heading.closest("[inert]")).not.toBeNull());

    const flowTab = screen.getByRole("tab", { name: "推移" });
    const reviewTab = screen.getByRole("tab", { name: "次戦に備える" });
    const metricGuide = screen.getByRole("button", { name: "指標の読み方" });
    expect(flowTab.closest("[inert]")).toBeNull();
    expect(reviewTab.closest("[inert]")).toBeNull();
    expect(metricGuide.closest("[inert]")).toBeNull();
    expect(heading).toBeVisible();

    await user.click(metricGuide);
    expect(await screen.findByRole("dialog", { name: "指標の読み方" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "ダイアログを閉じる" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(flowTab);
    expect(flowTab).toHaveAttribute("aria-selected", "true");
    expect(flowTab).toHaveFocus();

    await act(async () => refresh.resolve());
    const flowHeading = await screen.findByRole("heading", { name: "直近順位と累積推移" });
    await waitFor(() => expect(flowHeading.closest("[inert]")).toBeNull());
    expect(flowTab).toHaveFocus();
  });
});
