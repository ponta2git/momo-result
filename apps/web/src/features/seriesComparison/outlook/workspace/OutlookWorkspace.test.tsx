import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw/http";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";

import { OutlookWorkspaceProvider } from "@/features/seriesComparison/outlook/OutlookWorkspaceProvider";
import { OutlookWorkspaceView } from "@/features/seriesComparison/outlook/workspace/OutlookWorkspaceView";
import type { SeriesAnalysisOutlookSummary } from "@/shared/api/seriesAnalysis";
import { setDevUser } from "@/test/auth";
import { setupMsw } from "@/test/msw/lifecycle";
import {
  makeCorrectedOutlookSummary,
  makeSeriesAnalysisOutlookExamples,
  makeSeriesAnalysisOutlookSummary,
  makeSeriesAnalysisOutlookWindow,
} from "@/test/msw/seriesAnalysisOutlookFixtures";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";

setupMsw();
beforeEach(() => setDevUser());

const focusName = "いーゆー";
const rivalName = "ぽんた";

/** Keep the pair controlled and the workspace mounted across swaps and new publications. */
function Workspace({ summary }: { summary: SeriesAnalysisOutlookSummary }) {
  const [people, setPeople] = useState<readonly [string, string]>(["member_eu", "member_ponta"]);
  return (
    <OutlookWorkspaceView
      summary={summary}
      selection={{
        gameTitleId: summary.artifact.gameTitleId,
        view: "outlook",
        focusMemberId: people[0],
        rivalMemberId: people[1],
      }}
      onPairChange={(focus, rival) => setPeople([focus, rival])}
    />
  );
}

async function renderWorkspace() {
  const user = userEvent.setup();
  const initial = await makeSeriesAnalysisOutlookSummary();
  const queryClient = createTestQueryClient();
  const { rerender } = render(<Workspace summary={initial} />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={["/analytics/series?gameTitleId=gt_momotetsu_2&view=outlook"]}
        >
          <OutlookWorkspaceProvider>{children}</OutlookWorkspaceProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
  return {
    user,
    publishCorrection: async () =>
      rerender(<Workspace summary={await makeCorrectedOutlookSummary(initial)} />),
  };
}

const meanField = (name = focusName) =>
  screen.getByRole("textbox", { name: `${name}のこれからの平均順位` });
const trend = () => within(screen.getByRole("region", { name: "この平均が続くと" }));
/** The visible answer; a screen-reader copy announces it once a gesture settles. */
const visible = { ignore: "[aria-live], script, style" };
const goal = (name = focusName) =>
  within(screen.getByRole("region", { name: `目標の戦数で${name}が上にいるには` }));

async function typeMean(user: ReturnType<typeof userEvent.setup>, value: string, name = focusName) {
  const input = meanField(name);
  await user.clear(input);
  await user.type(input, value);
}

describe("OutlookWorkspace", () => {
  it("commits a mean only with Enter or its button, keeps it on blur, and cancels with Escape", async () => {
    const { user } = await renderWorkspace();
    expect(meanField()).toHaveValue("2.85");
    expect(meanField(rivalName)).toHaveValue("2.45");
    expect(trend().getByText("11戦後にぽんたが上回ります", visible)).toBeVisible();
    expect(goal().getByText("平均 2.48位以下")).toBeVisible();

    await typeMean(user, "2.60");
    await user.click(meanField(rivalName));
    expect(meanField()).toHaveValue("2.60");
    expect(trend().getByText("11戦後にぽんたが上回ります", visible)).toBeVisible();
    await user.click(screen.getByRole("button", { name: `${focusName}の平均順位を反映` }));
    expect(trend().getByText("27戦後にぽんたが上回ります", visible)).toBeVisible();

    await typeMean(user, "2.40");
    await user.keyboard("{Escape}");
    expect(meanField()).toHaveValue("2.60");
    await typeMean(user, "2.70{Enter}");
    expect(meanField()).toHaveValue("2.70");
    expect(trend().getByText("17戦後にぽんたが上回ります", visible)).toBeVisible();
  });

  it("ignores Enter and Escape while an IME composition is active", async () => {
    const { user } = await renderWorkspace();
    await typeMean(user, "2.60");
    const input = meanField();
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(input).toHaveValue("2.60");
    expect(trend().getByText("11戦後にぽんたが上回ります", visible)).toBeVisible();
    fireEvent.compositionEnd(input);
    await user.keyboard("{Enter}");
    expect(trend().getByText("27戦後にぽんたが上回ります", visible)).toBeVisible();
  });

  it("returns one person to the recent results and keeps focus on that person's input", async () => {
    const { user } = await renderWorkspace();
    await typeMean(user, "2.60{Enter}");
    await user.click(screen.getByRole("button", { name: `${focusName}を直近の成績に戻す` }));
    expect(meanField()).toHaveValue("2.85");
    expect(meanField()).toHaveFocus();
    expect(
      screen.queryByRole("button", { name: `${focusName}を直近の成績に戻す` }),
    ).not.toBeInTheDocument();
  });

  it("shows the opponent and keeps a refused reset actionable without invalidating the active average", async () => {
    const { user } = await renderWorkspace();
    const slider = screen.getByRole("slider", { name: `${focusName}の平均順位を動かす` });
    expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("相手 2.45位"));
    await typeMean(user, "3.65{Enter}");
    await typeMean(user, "1.00{Enter}", rivalName);
    expect(meanField(rivalName)).toHaveValue("1.00");
    expect(screen.getByText("← 相手 1.00位")).toBeVisible();
    const restore = screen.getByRole("button", { name: `${focusName}を直近の成績に戻す` });
    await user.click(restore);
    expect(screen.getByRole("alert")).toHaveTextContent("1位");
    expect(meanField()).toHaveValue("3.65");
    expect(meanField()).not.toHaveAttribute("aria-invalid", "true");
    expect(restore).toBeEnabled();
    expect(screen.queryByText(/未反映・結果/u)).not.toBeInTheDocument();
    await typeMean(user, "2.45{Enter}", rivalName);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(restore);
    expect(meanField()).toHaveValue("2.85");
  });

  it("rounds both readout averages from their rank sums at the half step", async () => {
    await renderWorkspace();
    const graph = trend().getByRole("slider");
    fireEvent.focus(graph);
    fireEvent.keyDown(graph, { key: "Home" });
    for (let i = 0; i < 5; i++) fireEvent.keyDown(graph, { key: "PageUp" });
    fireEvent.keyDown(graph, { key: "ArrowLeft" });
    fireEvent.keyDown(graph, { key: "ArrowLeft" });
    expect(graph).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining("いーゆー 2.64・ぽんた 2.45"),
    );
  });

  it("applies the goal's required mean to the focus person only and waits for the rival's pending input", async () => {
    const { user } = await renderWorkspace();
    await typeMean(user, "2.30", rivalName);
    const apply = goal().getByRole("button", { name: `${focusName}を 2.48位で試す` });
    expect(apply).toBeDisabled();
    await user.click(screen.getByRole("button", { name: `${rivalName}の入力を取り消す` }));
    expect(meanField(rivalName)).toHaveValue("2.45");
    await user.click(apply);
    expect(goal().getByText("今の平均 2.48位で先行を保てます")).toHaveFocus();
    expect(meanField()).toHaveValue("2.48");
    expect(meanField(rivalName)).toHaveValue("2.45");
  });

  it("keeps the last goal answer while the goal input is incomplete or out of range", async () => {
    const { user } = await renderWorkspace();
    const horizon = goal().getByRole("textbox", { name: "目標の戦数" });
    await user.clear(horizon);
    expect(goal().getByText("平均 2.48位以下")).toBeVisible();
    await user.type(horizon, "1001");
    await user.tab();
    expect(goal().getByText("平均 2.48位以下")).toBeVisible();
    expect(goal().getByRole("alert")).toHaveTextContent("100戦後で表示中");
  });

  it("retries a failed same-length record without blocking the goal answer", async () => {
    const available = await makeSeriesAnalysisOutlookWindow(10, { memberId: "member_eu" });
    let failed = true;
    const requested: number[] = [];
    server.use(
      http.get("/api/analytics/series-comparison/v1/outlook-window", ({ request }) => {
        requested.push(Number(new URL(request.url).searchParams.get("windowSize")));
        return failed
          ? HttpResponse.json({ title: "Unavailable" }, { status: 503 })
          : HttpResponse.json(available);
      }),
    );
    const { user } = await renderWorkspace();
    const horizon = goal().getByRole("textbox", { name: "目標の戦数" });
    await user.clear(horizon);
    await user.type(horizon, "10");
    const retry = await goal().findByRole("button", { name: "再読み込み" });
    expect(goal().getByText("平均 2.84位以下")).toBeVisible();
    failed = false;
    await user.click(retry);
    expect(await goal().findByText(/自己ベスト 1\.30位/u)).toBeVisible();
    expect(requested).toEqual([10, 10]);
  });

  it("follows a refreshed artifact while keeping a pending mean until it is cancelled", async () => {
    const { user, publishCorrection } = await renderWorkspace();
    await typeMean(user, "2.60");
    await publishCorrection();
    expect(meanField()).toHaveValue("2.60");
    expect(meanField(rivalName)).toHaveValue("2.05");
    await user.click(meanField());
    await user.keyboard("{Escape}");
    expect(meanField()).toHaveValue("2.45");
  });

  it("resets the comparison from recent results on swap, retaining focus and table order", async () => {
    const { user } = await renderWorkspace();
    await typeMean(user, "2.60{Enter}");
    const horizon = goal().getByRole("textbox", { name: "目標の戦数" });
    await user.clear(horizon);
    await user.type(horizon, "10");
    const swap = screen.getByRole("button", { name: "注目する人と比較する相手を入れ替える" });
    expect(swap).toHaveAccessibleDescription(/2人の平均は直近の成績に、目標は100戦に戻ります/u);
    await user.click(swap);
    expect(swap).toHaveFocus();
    expect(goal(rivalName).getByRole("textbox", { name: "目標の戦数" })).toHaveValue("100");
    expect(meanField()).toHaveValue("2.85");
    expect(meanField(rivalName)).toHaveValue("2.45");
    expect(
      screen.queryByRole("button", { name: focusName + "を直近の成績に戻す" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: `目標の戦数で${rivalName}が上にいるには` }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "詳しい数値と計算の前提" }));
    const headers = within(screen.getByRole("table")).getAllByRole("columnheader");
    expect(headers.slice(1, 3).map((cell) => cell.textContent)).toEqual([focusName, rivalName]);
  });

  it("lists past records strictly below the goal and applies one only while no input is pending", async () => {
    const examples = await makeSeriesAnalysisOutlookExamples({ memberId: "member_eu" });
    const requested: string[] = [];
    server.use(
      http.get("/api/analytics/series-comparison/v1/outlook-examples", ({ request }) => {
        requested.push(new URL(request.url).searchParams.get("memberId") ?? "");
        return HttpResponse.json(examples);
      }),
    );
    const { user } = await renderWorkspace();
    expect(requested).toEqual([]);
    await user.click(goal().getByRole("button", { name: "目標に届く実績" }));
    const tries = await goal().findAllByRole("button", {
      name: /^いーゆーに平均.+位の実績を試す$/u,
    });
    expect(requested).toEqual(["member_eu"]);
    expect(tries.map((button) => button.getAttribute("aria-label"))).toEqual([
      "いーゆーに平均2.35位の実績を試す",
      "いーゆーに平均2.20位の実績を試す",
      "いーゆーに平均2.05位の実績を試す",
    ]);
    const example = goal().getByRole("button", { name: "いーゆーに平均2.20位の実績を試す" });

    await typeMean(user, "2.90");
    expect(example).toBeDisabled();
    expect(example).toHaveAccessibleDescription("2人の入力を反映するか、取り消すと試せます。");
    await user.click(screen.getByRole("button", { name: `${focusName}の入力を取り消す` }));
    await user.click(example);
    expect(meanField()).toHaveValue("2.20");
    expect(meanField(rivalName)).toHaveValue("2.45");
    expect(goal().getByRole("textbox", { name: "目標の戦数" })).toHaveValue("100");
    expect(screen.getByText(/の実績例$/u)).toBeVisible();
  });

  it("says that a newer artifact replaced the results until the notice is closed", async () => {
    const { user, publishCorrection } = await renderWorkspace();
    await typeMean(user, "2.60{Enter}");
    await publishCorrection();
    expect(screen.getByText("試している成績を残して実績を更新しました。")).toBeVisible();
    expect(meanField()).toHaveValue("2.60");
    await user.click(screen.getByRole("button", { name: "閉じる" }));
    expect(
      screen.queryByText("試している成績を残して実績を更新しました。"),
    ).not.toBeInTheDocument();
  });
});
