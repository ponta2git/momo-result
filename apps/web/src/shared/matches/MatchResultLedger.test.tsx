import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MatchResultLedger } from "@/shared/matches/MatchResultLedger";

describe("MatchResultLedger", () => {
  it("associates amounts and cumulative rank changes with the right player", () => {
    render(
      <MatchResultLedger
        contextStatus="ready"
        rows={[
          {
            cumulativeAverageAfter: 1.97,
            cumulativeAverageBefore: 2,
            cumulativeAverageDelta: -0.03,
            displayName: "ぽんた",
            memberId: "member_ponta",
            rank: 1,
            revenueAssetRate: 0.5,
            revenueManYen: 900,
            revenueRank: 1.5,
            totalAssetsManYen: 1800,
            trend: "improved",
          },
          {
            cumulativeAverageAfter: 2.05,
            cumulativeAverageBefore: 2,
            cumulativeAverageDelta: 0.05,
            displayName: "いーゆー",
            memberId: "member_eu",
            rank: 2,
            revenueManYen: 700,
            revenueRank: 2,
            totalAssetsManYen: 1400,
            trend: "declined",
          },
        ]}
      />,
    );

    expect(screen.getByRole("list", { name: "試合の順位と成績" })).toBeInTheDocument();
    const ponta = cardOf("ぽんた");
    expect(within(ponta).getByText("2.00 → 1.97")).toBeInTheDocument();
    expect(within(ponta).getByText("0.03改善")).toBeInTheDocument();
    expect(within(cardOf("いーゆー")).getByText("0.05後退")).toBeInTheDocument();
    expect(factValue(ponta, "総資産")).toBe("1800万円");
    expect(factValue(ponta, "物件収益")).toBe("900万円");
    expect(factValue(ponta, "収益順位")).toBe("1.5位");
    expect(factValue(ponta, "物件収益比率")).toBe("50.0%");
    expect(screen.queryByText("+0.03")).not.toBeInTheDocument();
  });

  it("retains rank order and distinguishes zero assets from missing ratios without comparison data", () => {
    render(
      <MatchResultLedger
        contextStatus="unavailable"
        rows={[
          ledgerRow("member_eu", "いーゆー", 4),
          {
            ...ledgerRow("member_akane_mami", "あかねまみ", 2),
            totalAssetsManYen: 0,
            revenueRank: 3,
          },
          ledgerRow("member_otaka", "おーたか", 1),
          ledgerRow("member_ponta", "ぽんた", 3),
        ]}
      />,
    );
    const players = ["おーたか", "あかねまみ", "ぽんた", "いーゆー"];
    const cards = screen.getAllByRole("listitem");
    expect(cards).toHaveLength(players.length);
    cards.forEach((item, index) => {
      expect(within(item).getByRole("heading")).toHaveTextContent(players[index]!);
      expect(within(item).getByText(`${index + 1}位`)).toBeInTheDocument();
      expect(within(item).getByText("比較データなし")).toBeInTheDocument();
    });
    const zero = cardOf("あかねまみ");
    expect(factValue(zero, "総資産")).toBe("0万円");
    expect(factValue(zero, "収益順位")).toBe("3位");
    expect(factValue(zero, "物件収益比率")).toBe("対象外");
    expect(factValue(cardOf("ぽんた"), "物件収益比率")).toBe("—");
  });
});

function cardOf(displayName: string): HTMLElement {
  const card = screen.getByRole("heading", { name: displayName }).closest("li");
  if (!card) throw new Error(`no card for ${displayName}`);
  return card;
}

/** Reads a labelled fact the way assistive technology pairs a term with its definition. */
function factValue(card: HTMLElement, label: string): string | null | undefined {
  const term = within(card).getByText(label, { selector: "dt" });
  return term.nextElementSibling?.textContent;
}

function ledgerRow(memberId: string, displayName: string, rank: number) {
  return {
    displayName,
    memberId,
    rank,
    revenueManYen: rank * 100,
    totalAssetsManYen: rank * 200,
    trend: "unavailable" as const,
  };
}
