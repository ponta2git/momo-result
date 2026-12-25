import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { Slider } from "@/shared/ui/forms/Slider";

function renderSlider() {
  const calls = {
    step: vi.fn(),
    boundary: vi.fn(),
    drag: vi.fn(),
    start: vi.fn(),
    end: vi.fn(),
  };

  function Harness() {
    const [value, setValue] = useState(2.4105);
    return (
      <Slider
        aria-label="平均順位"
        value={value}
        min={1.35}
        max={3.65}
        valueText={`${value}位`}
        marks={[{ value: 2.85, label: "直近" }]}
        onStep={(direction, large) => {
          calls.step(direction, large);
          setValue(
            (current) => Math.round((current + direction * (large ? 0.1 : 0.01)) * 100) / 100,
          );
        }}
        onBoundary={calls.boundary}
        onDrag={calls.drag}
        onGestureStart={calls.start}
        onGestureEnd={calls.end}
      />
    );
  }

  render(<Harness />);
  return { calls, slider: screen.getByRole("slider", { name: "平均順位" }) };
}

describe("Slider", () => {
  it("shows an exact value between steps without changing it on focus", async () => {
    const user = userEvent.setup();
    const { calls, slider } = renderSlider();
    await user.tab();
    expect(slider).toHaveFocus();
    expect(slider).toHaveAttribute("aria-valuenow", "2.4105");
    expect(slider).toHaveAttribute("aria-valuetext", "2.4105位");
    expect(calls.drag).not.toHaveBeenCalled();
    expect(calls.step).not.toHaveBeenCalled();
  });

  it("lets the consumer decide every key and treats a key hold as one operation", () => {
    const { calls, slider } = renderSlider();
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    fireEvent.keyDown(slider, { key: "ArrowLeft", repeat: true });
    fireEvent.keyUp(slider, { key: "ArrowLeft" });
    fireEvent.keyDown(slider, { key: "PageUp" });
    fireEvent.keyUp(slider, { key: "PageUp" });
    fireEvent.keyDown(slider, { key: "Home" });
    fireEvent.keyUp(slider, { key: "Home" });
    expect(calls.step.mock.calls).toEqual([
      [-1, false],
      [-1, false],
      [1, true],
    ]);
    expect(calls.boundary).toHaveBeenCalledWith("min");
    expect(calls.start).toHaveBeenCalledTimes(3);
    expect(calls.end.mock.calls).toEqual([
      [{ canceled: false }],
      [{ canceled: false }],
      [{ canceled: false }],
    ]);
  });

  it("cancels the operation with Escape and ignores keys until the next one starts", () => {
    const { calls, slider } = renderSlider();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.keyDown(slider, { key: "Escape" });
    fireEvent.keyDown(slider, { key: "ArrowRight", repeat: true });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    expect(calls.step).toHaveBeenCalledTimes(1);
    expect(calls.end.mock.calls).toEqual([[{ canceled: true }]]);
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(calls.step).toHaveBeenCalledTimes(2);
  });

  it("accepts an assistive input change after canceling a drag", () => {
    const { calls, slider } = renderSlider();
    fireEvent.pointerDown(slider, { pointerId: 1, isPrimary: true, button: 0 });
    fireEvent.pointerCancel(slider, { pointerId: 1 });
    fireEvent.change(slider, { target: { value: "2.4106" } });
    expect(slider).toHaveAttribute("aria-valuetext", "2.42位");
    expect(calls.end.mock.calls).toEqual([[{ canceled: true }], [{ canceled: false }]]);
  });

  it("cancels on pointer cancel and finishes the next drag on lost capture", () => {
    const { calls, slider } = renderSlider();
    const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
    fireEvent.pointerDown(slider, mouse);
    fireEvent.pointerCancel(slider, mouse);
    expect(calls.end.mock.calls).toEqual([[{ canceled: true }]]);
    fireEvent.pointerDown(slider, mouse);
    fireEvent.lostPointerCapture(slider, mouse);
    expect(calls.start).toHaveBeenCalledTimes(2);
    expect(calls.end.mock.calls).toEqual([[{ canceled: true }], [{ canceled: false }]]);
  });
});
