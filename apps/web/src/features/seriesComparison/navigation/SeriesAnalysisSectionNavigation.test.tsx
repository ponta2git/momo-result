import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useEffect, useState } from "react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
        onReviewMemberChange={location.actions.updateReviewMember}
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

describe("series analysis section navigation", () => {
  it("keeps open details local to the reading while switching players without resetting their defaults", async () => {
    const user = userEvent.setup();
    await setup({ url: `${initialUrl}&view=review#review-member-member_ponta` });
    await screen.findByRole("heading", { name: /ぽんたの次戦に向けて/u });
    const errors = vi.spyOn(console, "error");
    try {
      const reason = screen.getByRole("button", { name: /別の見方/u });
      const action = screen.getAllByRole("button", { name: /手番後の確認・根拠/u }).at(0);
      if (!action) throw new Error("missing action");
      await user.click(reason);
      await user.click(action);
      expect(reason).toHaveAttribute("aria-expanded", "true");
      expect(action).toHaveAttribute("aria-expanded", "true");
      await user.click(screen.getByRole("tab", { name: "いーゆー" }));
      await screen.findByRole("heading", { name: /いーゆーの次戦に向けて/u });
      expect(screen.getByRole("button", { name: /別の見方/u })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      for (const detail of screen.getAllByRole("button", { name: /手番後の確認・根拠/u })) {
        expect(detail).toHaveAttribute("aria-expanded", "false");
      }
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it("opens both related statistics and restores the player, details and original link on Back", async () => {
    const user = userEvent.setup();
    const scope = initialUrl + "&expectedRankGapMemberId=member_eu";
    const player = "#review-member-member_ponta";
    const router = await setup({ url: scope + player });
    await user.click(screen.getByRole("button", { name: /別の見方/u }));
    for (const [label, hash] of [
      ["目的地到着と順位", "#metric-destination-outcome"],
      ["物件収益と最終順位", "#metric-revenue-outcome"],
    ] as const) {
      const nav = screen.getByRole("navigation", { name: "選択範囲の全試合で確かめる" });
      const link = within(nav).getByRole("link", { name: label });
      expect(link).toHaveAttribute("href", scope + "&view=drivers" + hash);
      await user.click(link);
      await waitFor(() => expect(screen.getByRole("heading", { name: label })).toHaveFocus());
      await act(async () => router.navigate(-1));
      await waitFor(() => expect(screen.getByRole("link", { name: label })).toHaveFocus());
      expect(router.state.location.hash).toBe(player);
      expect(screen.getByRole("button", { name: /別の見方/u })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    }
  });

  it.each([
    ["X-M", "マイナス駅の有無と見込みとの差", "マイナス駅（ぽんた）", "minus_station"],
    ["P-S", "売り場の停車回数と見込みとの差", "カード売り場（ぽんた）", "card_shop"],
  ])(
    "opens %s at the reviewed player even when a different subject is in the URL",
    async (id, label, heading, item) => {
      const user = userEvent.setup();
      const response = structuredClone(review);
      const reading = response.players.find((entry) => entry.memberId === "member_ponta")?.current;
      const citation = reading?.citations[0];
      if (!citation || reading?.answer.status !== "proposal") throw new Error("Missing proposal");
      const shop = id === "P-S";
      delete citation.figure;
      citation.id = id;
      citation.unit = shop ? "回" : "差（回）";
      citation.groups = [
        { label: shop ? "入賞" : "相手より上位", count: 6, mean: 2 },
        { label: shop ? "下位" : "相手より下位", count: 6, mean: 1 },
      ];
      reading.answer.evidence = [id];
      const router = await setup({
        url: initialUrl + "&expectedRankGapMemberId=member_eu#review-member-member_ponta",
        response,
      });
      const nav = screen.getByRole("navigation", { name: "選択範囲の全試合で確かめる" });
      const link = within(nav).getByRole("link", { name: label });
      const other = within(nav).getByRole("link", { name: shop ? /売り場への停車/u : /直接対決/u });
      expect(other).toHaveAttribute(
        "href",
        initialUrl +
          "&expectedRankGapMemberId=member_eu" +
          (shop
            ? "&view=context#metric-card-shop-destination"
            : "&view=overview#metric-head-to-head"),
      );
      await user.click(link);
      await waitFor(() => expect(screen.getByRole("heading", { name: heading })).toHaveFocus());
      expect(router.state.location.hash).toBe(
        "#metric-expected-rank-gap-" + item + "-member_ponta",
      );
      expect(screen.getByRole("radio", { name: "ぽんた" })).toBeChecked();
      await act(async () => router.navigate(-1));
      expect(router.state.location.search).toContain("expectedRankGapMemberId=member_eu");
      await waitFor(() => expect(screen.getByRole("link", { name: label })).toHaveFocus());
    },
  );

  it("falls back to the gap section if the item fragment belongs to a different player", async () => {
    await setup({
      url:
        initialUrl +
        "&view=drivers&expectedRankGapMemberId=member_ponta#metric-expected-rank-gap-card_shop-member_eu",
    });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "見込みとの差" })).toHaveFocus(),
    );
  });

  it("does not restore a link from a superseded reading with the same metric", async () => {
    const user = userEvent.setup();
    const response = structuredClone(review);
    const reading = response.players.find((entry) => entry.memberId === "member_ponta")?.current;
    if (!reading) throw new Error("Missing player");
    const originalId = reading.readingId;
    const router = await setup({ url: initialUrl + "#review-member-member_ponta", response });
    await user.click(screen.getByRole("button", { name: /別の見方/u }));
    const link = screen.getByRole("link", { name: "目的地到着と順位" });
    await user.click(link);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "目的地到着と順位" })).toHaveFocus(),
    );
    reading.readingId = "new-publication";
    await act(async () => router.navigate(-1));
    const replacement = await screen.findByRole("link", { name: "目的地到着と順位" });
    expect(replacement.id).not.toBe(link.id);
    expect(replacement).not.toHaveFocus();

    // The same history entry now belongs to the replacement. Even a rollback
    // must not bring back the discarded reading's expanded sections.
    await user.click(replacement);
    await screen.findByRole("heading", { name: "目的地到着と順位" });
    reading.readingId = originalId;
    await act(async () => router.navigate(-1));
    expect(await screen.findByRole("button", { name: /別の見方/u })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("opens the full-scope outcomes from a hold and restores the match, player and link on Back", async () => {
    const user = userEvent.setup();
    const scope =
      "/analytics/series?gameTitleId=gt_momotetsu_2&seasonMasterId=season_current&mapMasterId=map_east&focusMatchId=match-12";
    const player = "#review-member-member_akane_mami";
    const router = await setup({ url: scope + player });
    for (const [label, heading, hash] of [
      ["物件収益と最終順位", "物件収益と最終順位", "#metric-revenue-outcome"],
      ["目的地と順位", "目的地到着と順位", "#metric-destination-outcome"],
    ] as const) {
      const links = screen.getByRole("navigation", { name: "選択範囲の全試合を分析" });
      expect(within(links).getAllByRole("link")).toHaveLength(2);
      const link = within(links).getByRole("link", { name: label });
      expect(link).toHaveAttribute("href", `${scope}&view=drivers${hash}`);
      await user.click(link);
      await waitFor(() => expect(screen.getByRole("heading", { name: heading })).toHaveFocus());
      expect(router.state.location.hash).toBe(hash);
      await act(async () => router.navigate(-1));
      await waitFor(() => expect(screen.getByRole("link", { name: label })).toHaveFocus());
      expect(router.state.location.pathname + router.state.location.search).toBe(scope);
      expect(router.state.location.hash).toBe(player);
      expect(screen.getByRole("tab", { name: "あかねまみ" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    }
  });

  it.each(["before", "after"])(
    "does not reopen a cancelled match when leaving %s arrival",
    async (when) => {
      const user = userEvent.setup();
      const gate = createDeferred<void>();
      const router = await setup({ url: `${initialUrl}&view=review`, gate: gate.promise });
      const trigger = screen.getAllByRole("button", { name: "根拠と反例" }).at(0);
      if (!trigger) throw new Error("missing review trigger");
      await user.click(trigger);
      const dialog = within(await screen.findByRole("dialog"));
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

  it.each(["different scope", "new publication", "new reading", "new visit"])(
    "restores the counterexample but discards the dialog for a %s",
    async (change) => {
      const user = userEvent.setup();
      const response = structuredClone(review);
      const router = await setup({ url: initialUrl, response });
      await user.click(screen.getByRole("tab", { name: "ぽんた" }));
      expect(router.state.location.hash).toBe("#review-member-member_ponta");
      // The router can publish its hash before React replaces the previous player's buttons.
      expect(await screen.findByRole("heading", { name: /ぽんたの次戦に向けて/u })).toBeVisible();
      const alternative = screen.getByRole("button", { name: /別の見方/u });
      await user.click(alternative);
      expect(alternative).toHaveAttribute("aria-expanded", "true");
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      const link = { name: "第10戦の試合結果を開く" };
      await user.click(within(await screen.findByRole("dialog")).getByRole("link", link));
      expect(await screen.findByText("試合の結果")).toBeInTheDocument();
      await act(async () => router.navigate(-1));
      const restored = within(await screen.findByRole("dialog"));
      await waitFor(() => expect(restored.getByRole("link", link)).toHaveFocus());
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.getByRole("button", { name: "根拠と反例" })).toHaveFocus());
      expect(screen.getByRole("button", { name: /別の見方/u })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      expect(screen.getByRole("tab", { name: "ぽんた" })).toHaveAttribute("aria-selected", "true");
      await user.click(screen.getByRole("button", { name: "根拠と反例" }));
      await user.click(within(await screen.findByRole("dialog")).getByRole("link", link));
      expect(await screen.findByText("試合の結果")).toBeInTheDocument();

      if (change === "different scope") {
        response.scope = { ...response.scope, kind: "season", seasonMasterId: "other-season" };
      } else if (change === "new publication") {
        response.artifact.artifactId = "new-publication";
      } else if (change === "new reading") {
        const reading = response.players.find((item) => item.memberId === "member_ponta")?.current;
        if (!reading) throw new Error("Missing published reading");
        reading.readingId = "new-reading";
      }
      if (change === "new visit") {
        await act(async () => router.navigate(`${initialUrl}#review-member-member_ponta`));
      } else {
        await act(async () => router.navigate(-1));
      }
      expect(await screen.findByRole("tabpanel", { name: "次戦に備える" })).toBeVisible();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /別の見方/u })).toHaveAttribute(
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

  it("changes the reviewed player without inserting a second history entry", async () => {
    const user = userEvent.setup();
    const restoration = window.history.scrollRestoration;
    const router = await setup();
    expect(window.history.scrollRestoration).toBe("manual");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.history.scrollRestoration).toBe(restoration);
    window.dispatchEvent(new Event("pageshow"));
    expect(window.history.scrollRestoration).toBe("manual");
    const choice = screen.getByRole("tab", { name: "ぽんた" });
    await user.click(choice);
    await waitFor(() => expect(choice).toHaveAttribute("aria-selected", "true"));
    expect(choice).toHaveFocus();
    expect(router.state.location.search).toBe(initialUrl.slice(initialUrl.indexOf("?")));
    await act(async () => router.navigate(-1));
    expect(screen.getByText("試合一覧")).toBeInTheDocument();
    expect(window.history.scrollRestoration).toBe(restoration);
  });

  it("finishes arrival when the current body becomes ready", async () => {
    const gate = createDeferred<void>();
    await setup({ gate: gate.promise, url: `${initialUrl}&view=drivers#metric-revenue-outcome` });
    const heading = await screen.findByRole("heading", { name: "物件収益と最終順位" });
    expect(heading).not.toHaveFocus();
    await act(async () => gate.resolve());
    expect(heading).toHaveFocus();
  });

  it("waits for the current body and cancels arrival when the user moves to another control", async () => {
    const user = userEvent.setup();
    const gate = createDeferred<void>();
    await setup({ gate: gate.promise, url: `${initialUrl}&view=drivers#metric-revenue-outcome` });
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
