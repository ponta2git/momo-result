import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SeriesAnalysisStatusFeedback } from "@/features/seriesComparison/page/SeriesAnalysisStatusFeedback";
import type { SeriesAnalysisStatusResponse } from "@/shared/api/seriesAnalysis";
import { makeSeriesAnalysisStatus } from "@/test/msw/seriesAnalysisFixtures";

type Calculation = NonNullable<SeriesAnalysisStatusResponse["calculation"]>;

function calculation(status: Calculation["status"] | null): Calculation | null {
  if (!status) return null;
  return {
    finishedAt: status === "queued" || status === "running" ? null : "2026-08-09T02:10:00.000Z",
    requestedAt: "2026-08-09T02:00:00.000Z",
    startedAt: status === "queued" ? null : "2026-08-09T02:00:01.000Z",
    status,
    trigger: "manual",
  };
}

function renderFeedback(
  status: SeriesAnalysisStatusResponse | undefined,
  {
    confirmedMatchCount = 12,
    displayedPublishedAt,
    hasError = false,
  }: { confirmedMatchCount?: number; displayedPublishedAt?: string; hasError?: boolean } = {},
) {
  const onRefresh = vi.fn();
  render(
    <SeriesAnalysisStatusFeedback
      confirmedMatchCount={confirmedMatchCount}
      displayedPublishedAt={displayedPublishedAt}
      hasError={hasError}
      loading={false}
      refreshing={false}
      status={status}
      onRefresh={onRefresh}
    />,
  );
  return onRefresh;
}

describe("SeriesAnalysisStatusFeedback", () => {
  it("describes the displayed artifact while a newer publication is held", () => {
    renderFeedback(
      makeSeriesAnalysisStatus({ artifactFreshness: "stale", calculation: calculation("running") }),
      { displayedPublishedAt: "2026-08-08T01:02:00.000Z" },
    );
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("2026/08/08 10:02更新のデータ");
    expect(notice).not.toHaveTextContent("2026/08/09 10:02");
  });

  it.each([
    ["current", "queued", "分析データの再計算を待っています"],
    ["current", "running", "分析データを再計算中です"],
    ["stale", "queued", "新しい戦績データの計算を待っています"],
    ["stale", "running", "新しい戦績データを計算中です"],
    ["stale", "failed", "分析データを再計算できませんでした"],
    ["stale", "timed_out", "分析データの再計算が時間内に完了しませんでした"],
    ["stale", null, "新しい試合結果はまだ反映されていません"],
  ] as const)(
    "keeps the displayed timestamp for %s results during %s",
    (artifactFreshness, state, title) => {
      renderFeedback(
        makeSeriesAnalysisStatus({ artifactFreshness, calculation: calculation(state) }),
      );
      const notice = screen.getByRole("status");
      expect(notice).toHaveTextContent(title);
      expect(notice).toHaveTextContent("2026/08/09 10:02更新のデータ");
      expect(notice).not.toHaveTextContent(/表示して|表示しま/u);
    },
  );

  it.each([
    ["queued", 12, "戦績データの計算を待っています"],
    ["running", 12, "戦績データを計算中です"],
    ["failed", 12, "戦績データを計算できませんでした"],
    ["timed_out", 12, "戦績データの計算が時間内に完了しませんでした"],
    [null, 0, "対戦データがありません"],
    [null, 12, "表示できる分析データがありません"],
  ] as const)(
    "explains why no results are available for %s with %i confirmed matches",
    (state, confirmedMatchCount, title) => {
      renderFeedback(
        makeSeriesAnalysisStatus({
          artifactFreshness: "unavailable",
          calculation: calculation(state),
          currentArtifact: null,
        }),
        { confirmedMatchCount },
      );
      expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "状態を再確認" })).toBeEnabled();
    },
  );

  it("identifies which data remains visible after a failed status update", () => {
    renderFeedback(makeSeriesAnalysisStatus(), {
      hasError: true,
      displayedPublishedAt: "2026-08-08T01:02:00.000Z",
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "2026/08/08 10:02更新のデータを表示しています",
    );
  });

  it.each([true, false])(
    "offers retry after a status read fails with a cached publication: %s",
    async (cached) => {
      const user = userEvent.setup();
      const retry = renderFeedback(cached ? makeSeriesAnalysisStatus() : undefined, {
        hasError: true,
      });
      if (cached) expect(screen.getByRole("status")).toHaveTextContent("計算状態を確認できません");
      else
        expect(
          screen.getByRole("heading", { name: "戦績データを取得できません" }),
        ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "状態を再確認" }));
      expect(retry).toHaveBeenCalledOnce();
    },
  );
});
