// @vitest-environment node
import { describe, expect, it } from "vitest";

import type { GridPosition, ScoreGridKeyboardEvent } from "./ScoreGridKeyboard";
import { handleScoreGridKeydown } from "./ScoreGridKeyboard";

type Key = Pick<ScoreGridKeyboardEvent, "key"> & Partial<ScoreGridKeyboardEvent>;

// Two result columns advance down the players, then two incident columns advance across.
function press(event: Key, position?: GridPosition) {
  let prevented = false;
  const actions: string[] = [];
  handleScoreGridKeydown({
    rowCount: 3,
    colCount: 4,
    horizontalEnterFromCol: 2,
    position: position ?? { row: 1, col: 1 },
    event: {
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      nativeEvent: {},
      preventDefault: () => {
        prevented = true;
      },
      ...event,
    },
    getCellId: ({ row, col }) => `r${row}c${col}`,
    onFocusCell: (id) => actions.push(id),
    onRevertCell: () => actions.push("revert"),
    onSubmitFocus: () => actions.push("submit"),
  });
  return { prevented, actions };
}

describe("score grid keyboard navigation", () => {
  it.each([
    { row: 1, col: 1, forward: "r2c1", backward: "r0c1" },
    { row: 2, col: 1, forward: "r0c2", backward: "r1c1" },
    { row: 0, col: 1, forward: "r1c1", backward: "r2c0" },
    { row: 1, col: 2, forward: "r1c3", backward: "r0c3" },
    { row: 1, col: 3, forward: "r2c2", backward: "r1c2" },
  ])("moves Enter and Shift+Enter from r$row c$col", ({ row, col, forward, backward }) => {
    expect(press({ key: "Enter" }, { row, col })).toEqual({ prevented: true, actions: [forward] });
    expect(press({ key: "Enter", shiftKey: true }, { row, col })).toEqual({
      prevented: true,
      actions: [backward],
    });
  });

  it.each([
    { row: 0, col: 0, shiftKey: true },
    { row: 0, col: 2, shiftKey: true },
    { row: 2, col: 3, shiftKey: false },
  ])("suppresses form submission at the boundary r$row c$col", ({ row, col, shiftKey }) => {
    expect(press({ key: "Enter", shiftKey }, { row, col })).toEqual({
      prevented: true,
      actions: [],
    });
  });

  it.each([
    { event: { key: "ArrowUp" }, action: "r0c1" },
    { event: { key: "ArrowDown" }, action: "r2c1" },
    { event: { key: "Enter" }, action: "r2c1" },
    { event: { key: "Enter", metaKey: true }, action: "submit" },
    { event: { key: "Enter", ctrlKey: true }, action: "submit" },
    { event: { key: "Escape" }, action: "revert" },
  ])("handles $event exclusively outside IME composition", ({ event, action }) => {
    expect(press(event)).toEqual({ prevented: true, actions: [action] });
    expect(press({ ...event, nativeEvent: { isComposing: true } })).toEqual({
      prevented: false,
      actions: [],
    });
  });

  it.each([
    { key: "ArrowUp", row: 0 },
    { key: "ArrowDown", row: 2 },
    { key: "Tab", row: 1 },
  ])("leaves $key on row $row to the browser", ({ key, row }) => {
    expect(press({ key }, { col: 1, row })).toEqual({ prevented: false, actions: [] });
  });
});
