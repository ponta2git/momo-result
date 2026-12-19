import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { SeriesAnalysisOwnerComparison } from "@/features/seriesComparison/charts/SeriesAnalysisOwnerComparison";
import type {
  OwnerComparison,
  OwnerMetricId,
} from "@/features/seriesComparison/model/seriesAnalysisOwnerMetrics";
import { makeOwnerComparisonAggregate } from "@/test/msw/seriesAnalysisFixtures";
import { selectOption } from "@/test/selectOption";

function Harness() {
  const [metric, setMetric] = useState<OwnerMetricId>("rank.average");
  const [comparison] = useState(() => makeOwnerComparisonAggregate().ownerComparison);
  return (
    <SeriesAnalysisOwnerComparison
      comparison={comparison}
      focusedOwnerMemberId="member_akane_mami"
      hasMatches
      metric={metric}
      onMetricChange={setMetric}
    />
  );
}

function expectFocusedOwner(owner?: "あかねまみ" | "ぽんた") {
  const table = within(screen.getByRole("table"));
  const highlighted = table
    .getAllByRole<HTMLTableCellElement>("cell")
    .filter((cell) => cell.dataset["highlighted"] === "true");
  if (!owner) {
    expect(table.queryByText("この試合のオーナー")).not.toBeInTheDocument();
    expect(highlighted).toHaveLength(0);
    return;
  }
  const header = table.getByRole<HTMLTableCellElement>("columnheader", {
    name: new RegExp(owner, "u"),
  });
  expect(header).toHaveAttribute("data-highlighted", "true");
  expect(header).toHaveTextContent(owner === "ぽんた" ? "2戦" : "1戦");
  expect(header).toHaveTextContent("参考値");
  expect(header).toContainElement(table.getByText("この試合のオーナー"));
  expect(highlighted).toHaveLength(4);
  for (const cell of highlighted) expect(cell.cellIndex).toBe(header.cellIndex);
}

function cellValues() {
  return screen.getAllByRole("cell").map((cell) => cell.textContent);
}

describe("owner comparison", () => {
  it("preserves the selected owner, values and denominators across all seven metrics", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const select = screen.getByRole("combobox", { name: "オーナー比較の指標" });
    expectFocusedOwner("あかねまみ");
    expect(screen.getAllByText("参考値")).toHaveLength(2);
    expect(screen.getAllByText("対象なし")).toHaveLength(2);
    expect(screen.getAllByLabelText("対象なし")).toHaveLength(8);
    const ranks = within(screen.getByRole("table", { name: "オーナー別の平均順位" }));
    expect(ranks.getByRole("row", { name: /ぽんた.*2位.*4位/u })).toBeInTheDocument();
    expect(ranks.getByRole("row", { name: /あかねまみ.*1\.5位.*3位/u })).toBeInTheDocument();
    for (const [metric, title, value, detail] of [
      ["assets.average", "平均総資産", "100万円", undefined],
      ["revenue.average", "平均物件収益", "10万円", undefined],
      ["destination.average", "目的地到着回数（1試合平均）", "1回/試合", "合計2回"],
      ["ginji.encounterRate", "銀次遭遇率", "50%", "遭遇1戦"],
      ["ginji.average", "銀次遭遇回数（1試合平均）", "1.5回/試合", "合計3回"],
    ] as const) {
      await selectOption(user, select, metric);
      expectFocusedOwner("あかねまみ");
      const table = screen.getByRole("table", { name: `オーナー別の${title}` });
      expect(within(table).getAllByText(value)).toHaveLength(
        metric === "assets.average" || metric === "revenue.average" ? 8 : 4,
      );
      if (detail) expect(within(table).getAllByText(detail)).toHaveLength(4);
      expect(within(table).getAllByLabelText("対象なし")).toHaveLength(8);
    }
    expect(screen.getAllByText("0回/試合")).toHaveLength(4);
    await selectOption(user, select, "rank.distribution");
    expectFocusedOwner("あかねまみ");
    const table = screen.getByRole("table", { name: "オーナー別の順位分布" });
    const ponta = within(table).getByRole("row", { name: /ぽんた.*1位 1回/u });
    expect(ponta).toHaveTextContent(/1位 1回 （50%）.*2位 0回 （0%）/u);
  });

  it("switches and clears the whole column without changing any aggregate cells", () => {
    const comparison = makeOwnerComparisonAggregate().ownerComparison;
    const view = (focusedOwnerMemberId?: string) => (
      <SeriesAnalysisOwnerComparison
        comparison={comparison}
        focusedOwnerMemberId={focusedOwnerMemberId}
        hasMatches
      />
    );
    const rendered = render(view("member_ponta"));
    const values = cellValues();
    expectFocusedOwner("ぽんた");
    rendered.rerender(view("member_akane_mami"));
    expectFocusedOwner("あかねまみ");
    expect(cellValues()).toEqual(values);
    rendered.rerender(view());
    expectFocusedOwner();
    expect(cellValues()).toEqual(values);
  });

  it.each<{
    name: string;
    ownerId: string;
    prepare?: (comparison: OwnerComparison) => void;
  }>([
    { name: "unknown owner", ownerId: "member_unknown" },
    { name: "owner with no target matches", ownerId: "member_otaka" },
    {
      name: "missing player row",
      ownerId: "member_akane_mami",
      prepare: (comparison) => {
        comparison.rows.pop();
      },
    },
    {
      name: "missing owner cell",
      ownerId: "member_akane_mami",
      prepare: (comparison) => {
        comparison.rows[2]!.cells = comparison.rows[2]!.cells.filter(
          (cell) => cell.ownerMemberId !== "member_akane_mami",
        );
      },
    },
  ])("does not infer a column for $name", ({ ownerId, prepare }) => {
    const comparison = makeOwnerComparisonAggregate().ownerComparison;
    prepare?.(comparison);
    render(
      <SeriesAnalysisOwnerComparison
        comparison={comparison}
        focusedOwnerMemberId={ownerId}
        hasMatches
      />,
    );
    expectFocusedOwner();
  });

  it("explains empty scopes without presenting zeroes as observed values", () => {
    render(
      <SeriesAnalysisOwnerComparison
        comparison={{ owners: [], rows: [], recordedOwnerCount: 0 }}
        hasMatches={false}
      />,
    );
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.getByRole("heading", { name: "対象の試合がありません" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
