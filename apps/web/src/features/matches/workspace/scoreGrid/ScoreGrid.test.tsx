import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { draftToMatchForm } from "@/features/matches/workspace/draftToMatchForm";
import { createMatchWorkspaceEditingStore } from "@/features/matches/workspace/matchWorkspaceEditingStore";
import { createSampleDraftMap } from "@/features/matches/workspace/review/sampleDrafts";
import { ScoreGrid } from "@/features/matches/workspace/scoreGrid/ScoreGrid";
import { useWorkspaceSnapshot } from "@/features/matches/workspace/useWorkspaceSnapshot";
import { installMatchMediaController } from "@/test/doubles/dom";
import type { MatchMediaController } from "@/test/doubles/dom";
import { selectOption } from "@/test/selectOption";

function renderGrid({ review = false, errors = new Set<string>() } = {}) {
  const nowIso = "2026-01-01T00:00:00.000Z";
  const editing = createMatchWorkspaceEditingStore(nowIso);
  if (review) {
    const initial = draftToMatchForm({ draftByKind: createSampleDraftMap(), nowIso });
    editing.initialize(initial.values, initial.initialData);
  }
  function Editor() {
    const { actions, scoreRows } = editing;
    return (
      <>
        <ScoreGrid
          actions={{
            onAcknowledgeReviewCell: actions.acknowledge,
            onIncidentChange: actions.changeIncident,
            onNumericDraftChange: actions.changeNumericDraft,
            onPlayerChange: actions.changePlayer,
            onPlayOrderChange: actions.changePlayOrder,
            onRequestSubmitFocus: () =>
              screen.getByRole("button", { name: "確定前の確認へ進む" }).focus(),
            onReviewCellFocus: actions.focus,
          }}
          data={{
            errorPathSet: errors,
            rows: scoreRows,
            review: useWorkspaceSnapshot(editing.review),
          }}
        />
        <button type="button">確定前の確認へ進む</button>
      </>
    );
  }
  render(<Editor />);
  return editing.readLatestValues;
}

describe("ScoreGrid", () => {
  let matchMedia: MatchMediaController;

  beforeEach(() => {
    matchMedia = installMatchMediaController(false);
  });

  it("visits only unresolved warnings and returns focus to confirmation after the last one", async () => {
    matchMedia.setMatches(true);
    const user = userEvent.setup();
    renderGrid({ review: true });
    const toolbar = within(screen.getByLabelText("OCRの確認項目"));
    const next = toolbar.getByRole("button", { name: "次の要確認セルへ" });
    const acknowledge = toolbar.getByRole("button", { name: "この値で確認済み" });

    await user.click(next);
    const member = screen.getByRole("combobox", { name: /^メンバー/u });
    expect(member).toHaveFocus();
    expect(member).toHaveTextContent("あかねまみ");
    await user.click(next);
    const rank = screen.getByRole("textbox", { name: "おーたか 順位" });
    expect(rank).toHaveFocus();
    expect(rank).toHaveValue("3");
    await user.click(toolbar.getByRole("button", { name: "前の要確認セルへ" }));
    expect(screen.getByRole("combobox", { name: /^メンバー/u })).toHaveFocus();
    expect(toolbar.getByText("未確認2件／全2件")).toBeInTheDocument();

    await user.click(acknowledge);
    expect(toolbar.getByText("おーたか 順位")).toBeInTheDocument();
    expect(acknowledge).toBeEnabled();
    await user.click(next);
    expect(screen.getByRole("textbox", { name: "おーたか 順位" })).toHaveFocus();
    await user.click(next);
    expect(screen.getByRole("textbox", { name: "おーたか 順位" })).toHaveFocus();
    expect(toolbar.getByText("未確認1件／全2件")).toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole("textbox", { name: "おーたか 総資産（万円）" })).toHaveFocus();

    await user.click(acknowledge);
    expect(screen.queryByLabelText("OCRの確認項目")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "確定前の確認へ進む" })).toHaveFocus();
  });

  it("keeps a mobile signed numeric draft local until the cell is committed", async () => {
    matchMedia.setMatches(true);
    const user = userEvent.setup();
    const read = renderGrid();
    const revenue = screen.getByRole("textbox", { name: /ぽんた 収益/u });
    await user.clear(revenue);
    await user.type(revenue, "-");
    expect(revenue).toHaveValue("-");
    expect(read().players[0]?.revenueManYen).toBe(0);

    await user.type(revenue, "42");
    expect(revenue).toHaveValue("-42");
    expect(read().players[0]?.revenueManYen).toBe(0);
    await user.tab();
    expect(read().players[0]?.revenueManYen).toBe(-42);
    expect(read().numericDrafts?.["players.0.revenueManYen"]).toBeUndefined();
  });

  it("commits the normalized mobile incident count to the selected player's field", async () => {
    matchMedia.setMatches(true);
    const user = userEvent.setup();
    const read = renderGrid();
    const destination = screen.getByRole("textbox", { name: "ぽんた 目的地" });
    await user.clear(destination);
    await user.type(destination, "a007");
    expect(destination).toHaveValue("7");
    expect(read().players[0]?.incidents.destination).toBe(0);
    await user.tab();
    expect(read().players[0]?.incidents.destination).toBe(7);
  });

  it("commits member changes from mobile cards", async () => {
    matchMedia.setMatches(true);
    const user = userEvent.setup();
    const read = renderGrid();
    const member = screen.getByLabelText("メンバー");
    await selectOption(user, member, "member_eu");
    expect(read().players[0]?.memberId).toBe("member_eu");
    expect(member).toHaveTextContent("いーゆー");
  });

  it("uses selection keys inside selects and keeps horizontal and numeric cell navigation", async () => {
    const user = userEvent.setup();
    const read = renderGrid();
    const member = screen.getByRole("combobox", { name: "ぽんた メンバー" });
    const order = screen.getByRole("combobox", { name: "ぽんた プレー順" });

    await user.tab();
    expect(member).toHaveFocus();
    await user.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await user.keyboard("{ArrowDown}{Escape}");
    await waitFor(() => expect(member).toHaveFocus());
    expect(member).toHaveTextContent("ぽんた");
    expect(read().players[0]?.memberId).toBe("member_ponta");
    await user.keyboard("{ArrowRight}");
    expect(order).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    const listbox = await screen.findByRole("listbox");
    await waitFor(() => expect(listbox.contains(document.activeElement)).toBe(true));
    await user.keyboard("{Tab}");
    const rank = screen.getByRole("textbox", { name: "ぽんた 順位" });
    await waitFor(() => expect(rank).toHaveFocus());
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "あかねまみ 順位" })).toHaveFocus();
  });

  it.each(["ArrowLeft", "ArrowRight"])(
    "keeps focus during IME composition with %s",
    async (key) => {
      const user = userEvent.setup();
      renderGrid();
      const rank = screen.getByRole<HTMLInputElement>("textbox", { name: "ぽんた 順位" });
      await user.click(rank);
      rank.setSelectionRange(0, rank.value.length);
      fireEvent.keyDown(rank, { isComposing: true, key });
      expect(rank).toHaveFocus();
    },
  );

  it("identifies invalid score cells to assistive technologies", () => {
    renderGrid({ errors: new Set(["players.0.playOrder", "players.0.rank"]) });
    expect(screen.getByRole("combobox", { name: "ぽんた プレー順" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByRole("textbox", { name: "ぽんた 順位" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it.each([
    { name: "incomplete", value: "-" },
    { name: "unsafe integer", value: "9007199254740993" },
    { name: "overflowing", value: "9".repeat(310) },
  ])("preserves a $name numeric draft without committing a lossy value", async ({ value }) => {
    matchMedia.setMatches(true);
    const user = userEvent.setup();
    const read = renderGrid();
    const revenue = screen.getByRole("textbox", { name: /ぽんた 収益/u });
    await user.clear(revenue);
    await user.paste(value);
    await user.tab();

    expect(revenue).toHaveValue(value);
    expect(read().numericDrafts?.["players.0.revenueManYen"]).toBe(value);
    expect(read().players[0]?.revenueManYen).toBe(0);
  });

  it("retains an uncommitted number when the responsive editor changes", async () => {
    const user = userEvent.setup();
    const read = renderGrid();
    const revenue = screen.getByRole("textbox", { name: "ぽんた 収益（万円）" });
    await user.clear(revenue);
    await user.type(revenue, "-42");
    expect(read().players[0]?.revenueManYen).toBe(0);
    act(() => matchMedia.setMatches(true));
    const mobileRevenue = screen.getByRole("textbox", { name: "ぽんた 収益（万円）" });
    expect(mobileRevenue).toHaveValue("-42");
    await user.click(mobileRevenue);
    await user.tab();
    expect(read().players[0]?.revenueManYen).toBe(-42);
  });
});
