import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { ReviewView } from "@/features/seriesComparison/page/SeriesAnalysisReviewView";
import {
  makeFourPlayerSeriesAnalysisReview,
  makeSeriesAnalysisReview,
} from "@/test/msw/seriesAnalysisFixtures";

function renderReview(response = makeSeriesAnalysisReview()) {
  render(
    <ReviewView
      loading={false}
      response={response}
      showError={false}
      onViewChange={() => undefined}
    />,
    { wrapper: MemoryRouter },
  );
}

describe("ReviewView", () => {
  it("identifies the players covered by a common hypothesis before the individual hypotheses", () => {
    const response = makeFourPlayerSeriesAnalysisReview();
    response.commonPlaybookTopics = [
      {
        category: "revenue",
        detail: "共通の根拠",
        heading: "収益先行後の詰め方",
        playerIds: response.playbookByPlayer.slice(0, 3).map((entry) => entry.player.memberId),
        topicId: "common:revenue",
      },
    ];
    renderReview(response);
    const common = screen.getByRole("region", { name: "複数人共通の行動仮説" });
    expect(within(common).getByText("3人")).toBeInTheDocument();
    expect(within(common).getByText("いーゆー、ぽんた、あかねまみ")).toBeInTheDocument();
    expect(within(common).queryByText("おーたか")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "いーゆー" })).toBeInTheDocument();
  });

  it("shows the selected hypothesis evidence with its uncertainty and denominator", async () => {
    const user = userEvent.setup();
    renderReview();
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detailDialog = await screen.findByRole("dialog", { name: "根拠・注意・試合後の確認" });
    expect(
      within(detailDialog).getByText("収益上位5戦のうち2戦は勝ち切れていません。"),
    ).toBeVisible();
    expect(within(detailDialog).getByText(/収益上位時の勝率: 60%/u)).toHaveTextContent(
      "本人基準12戦",
    );
    expect(within(detailDialog).getByText("収益だけで安全と見ない。")).toBeInTheDocument();
    expect(within(detailDialog).getByText("ぶれにくさ: 高め")).toBeInTheDocument();
    expect(within(detailDialog).getByText(/開催単位の再標本化/u)).toHaveTextContent(
      "95%区間: 0.31〜0.82。",
    );
    expect(within(detailDialog).getByText(/本人基準との差の安定度/u)).toHaveTextContent(
      "安定度（0〜1）: 0.74",
    );
    expect(within(detailDialog).queryByText("対象5戦")).not.toBeInTheDocument();
  });

  it("warns only when a playbook or its evidence has low reliability", async () => {
    const user = userEvent.setup();
    const response = makeSeriesAnalysisReview();
    const card = response.playbookByPlayer[0]?.primaryCard;
    const evidence = card?.evidence[0];
    if (!card || !evidence) throw new Error("primary evidence fixture is required");
    card.evidenceStrength = "low";
    evidence.qualityStatus = "reference";
    evidence.targetCount = 4;
    evidence.value = 0.5;

    renderReview(response);

    expect(screen.getByText("信頼度低め")).toBeInTheDocument();
    expect(screen.queryByText(/信頼度高め|信頼度中/u)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "根拠・注意・試合後の確認" }));
    const detail = within(await screen.findByRole("dialog"));
    const winRate = detail.getByText(/収益上位時の勝率: 50%/u);
    expect(winRate).toHaveTextContent("参考値");
    expect(winRate).toHaveTextContent("対象4戦");
    expect(winRate).not.toHaveTextContent("本人基準12戦");
  });
});
