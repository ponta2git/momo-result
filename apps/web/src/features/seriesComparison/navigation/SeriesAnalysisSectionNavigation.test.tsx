import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useEffect, useState } from "react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { beforeAll, describe, expect, it } from "vitest";

import {
  changeSeriesAnalysisSelection,
  normalizeSeriesAnalysisSelection,
} from "@/features/seriesComparison/model/seriesAnalysisSelection";
import { SeriesAnalysisNavigation } from "@/features/seriesComparison/navigation/SeriesAnalysisNavigation";
import {
  useSeriesAnalysisLocationRequest,
  useSeriesAnalysisLocationState,
} from "@/features/seriesComparison/navigation/useSeriesAnalysisLocationState";
import { SeriesAnalysisContent } from "@/features/seriesComparison/page/SeriesAnalysisContent";
import { createDeferred } from "@/test/deferred";
import {
  makeFourPlayerSeriesAnalysisReview,
  makeOwnerComparisonAggregate,
  makeSeriesAnalysisOptions,
} from "@/test/msw/seriesAnalysisFixtures";
import { createTestQueryClient } from "@/test/queryClient";
import { selectOption } from "@/test/selectOption";

// Navigation assertions start after real lazy view modules are available.
beforeAll(() =>
  Promise.all([
    import("@/features/seriesComparison/page/SeriesAnalysisContextView"),
    import("@/features/seriesComparison/page/SeriesAnalysisDriversView"),
    import("@/features/seriesComparison/page/SeriesAnalysisOverviewView"),
  ]),
);

const options = makeSeriesAnalysisOptions();
const review = makeFourPlayerSeriesAnalysisReview();
const aggregate = makeOwnerComparisonAggregate();
const initialUrl = "/analytics/series?gameTitleId=gt_momotetsu_2&focusMatchId=match-12";

function Harness({
  gate,
  response,
}: {
  gate?: Promise<void> | undefined;
  response: typeof review;
}) {
  const request = useSeriesAnalysisLocationRequest();
  const location = useSeriesAnalysisLocationState({
    request,
    normalizedSelection: normalizeSeriesAnalysisSelection(options, request.selection),
    canonicalizationEnabled: true,
    changeSelection: (current, change) =>
      normalizeSeriesAnalysisSelection(options, changeSeriesAnalysisSelection(current, change)),
  });
  const [ready, setReady] = useState(!gate);
  useEffect(() => {
    let mounted = true;
    void gate?.then(() => {
      if (mounted) setReady(true);
      return undefined;
    });
    return () => {
      mounted = false;
    };
  }, [gate]);
  return (
    <SeriesAnalysisNavigation displayIntent={location.displayIntent}>
      <button type="button">別の操作</button>
      <SeriesAnalysisContent
        ownerMetric={location.selection.ownerMetric}
        onOwnerMetricChange={location.actions.updateOwnerMetric}
        expectedRankGapMemberId={location.selection.expectedRankGapMemberId}
        onExpectedRankGapMemberChange={location.actions.updateExpectedRankGapMember}
        bundle={
          location.activeView === "review"
            ? { kind: "review", view: "review", review: response, matchContext: undefined }
            : {
                kind: "analysis",
                view: location.activeView === "outlook" ? "overview" : location.activeView,
                aggregate,
                matchContext: undefined,
              }
        }
        navigationReady={ready}
        onArtifactExpired={() => undefined}
        onClearFocusedMatch={location.actions.clearFocusedMatch}
        onFocusMatch={location.actions.focusMatch}
        onViewChange={location.actions.updateView}
      />
    </SeriesAnalysisNavigation>
  );
}

async function setup({
  gate,
  url = initialUrl,
  response = review,
}: { gate?: Promise<void>; url?: string; response?: typeof review } = {}) {
  const router = createMemoryRouter(
    [
      { path: "/matches", element: <p>試合一覧</p> },
      { path: "/matches/:matchId", element: <p>試合の結果</p> },
      { path: "/analytics/series", element: <Harness gate={gate} response={response} /> },
    ],
    { initialEntries: ["/matches", url], initialIndex: 1 },
  );
  await act(async () => {
    render(
      <StrictMode>
        <QueryClientProvider client={createTestQueryClient()}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </StrictMode>,
    );
  });
  return router;
}

function primaryEvidenceLink() {
  const player = screen.getByRole("heading", { level: 2, name: "ぽんた" }).closest("section");
  if (!player) throw new Error("Ponta's playbook section is required");
  return within(player).getByRole("link", { name: "物件収益の根拠を見る" });
}

describe("series analysis section navigation", () => {
  it.each(["before", "after"])(
    "does not reopen a cancelled match when leaving %s arrival",
    async (when) => {
      const user = userEvent.setup();
      const gate = createDeferred<void>();
      const router = await setup({ url: `${initialUrl}&view=review`, gate: gate.promise });
      const trigger = screen.getAllByRole("button", { name: "根拠・注意・試合後の確認" }).at(0);
      if (!trigger) throw new Error("missing review trigger");
      await user.click(trigger);
      const dialog = within(await screen.findByRole("dialog"));
      await user.click(dialog.getByRole("button", { name: "根拠と反例の試合" }));
      await user.click(dialog.getByRole("link", { name: "第7戦の試合結果を開く" }));
      expect(await screen.findByText("試合の結果")).toBeVisible();
      await act(async () => router.navigate(-1));
      await user.click(screen.getByRole("button", { name: "別の操作" }));
      if (when === "after") await act(async () => gate.resolve());
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

      await act(async () => router.navigate("/matches"));
      if (when === "before") await act(async () => gate.resolve());
      await act(async () => router.navigate(-1));
      expect(await screen.findByRole("tabpanel", { name: "次戦に備える" })).toBeVisible();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it.each([
    { section: "secondary", link: "第10戦の試合結果を開く" },
    { section: "related", link: "第7戦の試合結果を開く" },
    { section: "counter", link: "第7戦の試合結果を開く" },
  ])(
    "returns to the exact $section example after the comparison unmounts",
    async ({ section, link }) => {
      const user = userEvent.setup();
      const response = structuredClone(review);
      const router = await setup({ url: `${initialUrl}&view=review`, response });
      const player = screen.getByRole("heading", { level: 2, name: "ぽんた" }).closest("section");
      if (!player) throw new Error("missing player");
      if (section === "secondary")
        await user.click(within(player).getByRole("button", { name: "ぽんたのほかの仮説" }));
      const card = within(player).getAllByRole("article")[section === "secondary" ? 1 : 0];
      if (!card) throw new Error("missing card");
      await user.click(within(card).getByRole("button", { name: "根拠・注意・試合後の確認" }));
      const dialog = within(await screen.findByRole("dialog"));
      await user.click(dialog.getByRole("button", { name: "指標の採用理由と確からしさ" }));
      if (section === "related")
        await user.click(dialog.getByRole("button", { name: /同じ行動を試せるほかの条件/u }));
      const evidence =
        section === "related"
          ? within(dialog.getByRole("region", { name: "銀次の被害またはマイナス駅あり" }))
          : dialog;
      await user.click(evidence.getByRole("button", { name: "根拠と反例の試合" }));
      await user.click(evidence.getByRole("link", { name: link }));
      expect(await screen.findByText("試合の結果")).toBeInTheDocument();
      await act(async () => router.navigate(-1));
      const restored = within(await screen.findByRole("dialog"));
      await waitFor(() => expect(restored.getByRole("link", { name: link })).toHaveFocus());
      expect(
        restored.getAllByRole("button", { name: "指標の採用理由と確からしさ" })[0],
      ).toHaveAttribute("aria-expanded", "true");
      expect(restored.queryByRole("heading", { name: "反例" }) !== null).toBe(
        section === "counter",
      );
      await user.click(restored.getByRole("link", { name: link }));
      expect(await screen.findByText("試合の結果")).toBeInTheDocument();
      if (section === "related") {
        response.scope = { ...response.scope, kind: "season", seasonMasterId: "other-season" };
      } else if (section === "secondary") {
        response.artifact.artifactId = "new-publication";
      }
      if (section === "counter") {
        // Same URL and publication, but a new history entry.
        await act(async () => router.navigate(`${initialUrl}&view=review`));
      } else {
        await act(async () => router.navigate(-1));
      }
      expect(await screen.findByRole("tabpanel", { name: "次戦に備える" })).toBeVisible();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "ぽんたのほかの仮説" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
    },
  );

  it("restores the gap subject through URL navigation and switches it without losing focus", async () => {
    const user = userEvent.setup();
    const router = await setup({
      url: `${initialUrl}&view=drivers&expectedRankGapMemberId=member_ponta`,
    });
    expect(screen.getByRole("radio", { name: "ぽんた" })).toBeChecked();
    expect(
      screen.getByRole("table", { name: "記録別の見込みとの差（ぽんた）" }),
    ).toBeInTheDocument();
    const overall = screen.getByRole("radio", { name: "場全体" });
    await user.click(overall);
    expect(overall).toHaveFocus();
    expect(overall).toBeChecked();
    expect(router.state.location.search).not.toContain("expectedRankGapMemberId");
    expect(router.state.location.search).toContain("focusMatchId=match-12");
    expect(router.state.location.hash).toBe("#metric-expected-rank-gap-items");

    await user.click(screen.getByRole("radio", { name: "ぽんた" }));
    await act(async () => router.navigate("/matches"));
    await act(async () => router.navigate(-1));
    expect(screen.getByRole("radio", { name: "ぽんた" })).toBeChecked();
    expect(
      screen.getByRole("table", { name: "記録別の見込みとの差（ぽんた）" }),
    ).toBeInTheDocument();
    await act(async () => router.navigate(-1));
    expect(screen.getByText("試合一覧")).toBeInTheDocument();
  });

  it("changes the actual owner select without a new arrival or history entry under Strict Mode", async () => {
    const user = userEvent.setup();
    const router = await setup({ url: `${initialUrl}&view=context#metric-play-order` });
    const select = await screen.findByRole("combobox", { name: "オーナー比較の指標" });
    // Arrive by ordinary scrolling rather than by the owner's table-of-contents link.
    await selectOption(user, select, "ginji.average");
    await waitFor(() => expect(router.state.location.hash).toBe("#metric-owner"));
    expect(new URLSearchParams(router.state.location.search).get("ownerMetric")).toBe(
      "ginji.average",
    );
    expect(select).toHaveFocus();
    expect(screen.getAllByText("1.5回/試合")).toHaveLength(4);
    expect(new URLSearchParams(router.state.location.search).get("focusMatchId")).toBe("match-12");
    expect(
      screen
        .getByRole("table", { name: "オーナー別の銀次遭遇回数（1試合平均）" })
        .closest("[inert]"),
    ).toBeNull();
    await selectOption(user, select, "ginji.encounterRate");
    expect(select).toHaveFocus();
    expect(screen.getByRole("table", { name: "オーナー別の銀次遭遇率" })).toHaveTextContent("50%");
    await act(async () => router.navigate(-1));
    expect(screen.getByText("試合一覧")).toBeInTheDocument();
  });

  it("reaches evidence and returns to the expanded hypothesis with exactly one history entry", async () => {
    const user = userEvent.setup();
    const restoration = window.history.scrollRestoration;
    const router = await setup();
    expect(window.history.scrollRestoration).toBe("manual");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.history.scrollRestoration).toBe(restoration);
    window.dispatchEvent(new Event("pageshow"));
    expect(window.history.scrollRestoration).toBe("manual");
    await user.click(screen.getByRole("button", { name: "ぽんたのほかの仮説" }));
    const card = screen.getByRole("heading", { name: "ぽんたの補助仮説1。" }).closest("article");
    if (!card) throw new Error("secondary hypothesis fixture is required");
    const link = within(card).getByRole("link", { name: "目的地の根拠を見る" });
    const linkId = link.id;
    expect(link).toHaveAttribute(
      "href",
      "/analytics/series?gameTitleId=gt_momotetsu_2&focusMatchId=match-12&view=drivers#metric-destination-outcome",
    );
    await user.click(link);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "目的地到着と順位" })).toHaveFocus(),
    );
    expect(router.state.location.hash).toBe("#metric-destination-outcome");
    await act(async () => router.navigate(-1));
    expect(screen.getByRole("button", { name: "ぽんたのほかの仮説" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(document.getElementById(linkId)).toHaveFocus();
    expect(router.state.location.search).toBe(initialUrl.slice(initialUrl.indexOf("?")));
    await act(async () => router.navigate(-1));
    expect(screen.getByText("試合一覧")).toBeInTheDocument();
    expect(window.history.scrollRestoration).toBe(restoration);
  });

  it("finishes arrival when the current body becomes ready", async () => {
    const user = userEvent.setup();
    const gate = createDeferred<void>();
    await setup({ gate: gate.promise });
    await user.click(primaryEvidenceLink());
    const heading = await screen.findByRole("heading", { name: "物件収益と最終順位" });
    expect(heading).not.toHaveFocus();
    await act(async () => gate.resolve());
    expect(heading).toHaveFocus();
  });

  it("waits for the current body and cancels arrival when the user moves to another control", async () => {
    const user = userEvent.setup();
    const gate = createDeferred<void>();
    await setup({ gate: gate.promise });
    await user.click(primaryEvidenceLink());
    const heading = await screen.findByRole("heading", { name: "物件収益と最終順位" });
    expect(heading).not.toHaveFocus();
    await user.click(screen.getByRole("button", { name: "別の操作" }));
    await act(async () => gate.resolve());
    expect(screen.getByRole("button", { name: "別の操作" })).toHaveFocus();
  });

  it("preserves the section through URL canonicalization on direct entry", async () => {
    const router = await setup({
      url: `${initialUrl}&view=drivers&unused=1#metric-revenue-outcome`,
    });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "物件収益と最終順位" })).toHaveFocus(),
    );
    expect(router.state.location.hash).toBe("#metric-revenue-outcome");
    expect(router.state.location.search).not.toContain("unused");
    expect(router.state.location.search).toContain("focusMatchId=match-12");
  });
});
