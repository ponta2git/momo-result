import { useRef } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";

import { useChartInspection } from "@/features/seriesComparison/outlook/workspace/chart/ChartInspection";
import { outlookChartFrame } from "@/features/seriesComparison/outlook/workspace/chart/chartLabels";
import { cn } from "@/shared/ui/cn";
import { contentText } from "@/shared/ui/typography";

/**
 * Makes a graph readable at any number of games without changing anything it shows: a mouse
 * reads where it points, touch and pen read on tap or horizontal drag, and the keyboard steps
 * through the range. Vertical touch movement stays page scrolling (pan-y); when the browser
 * takes it over, the position before the touch comes back.
 */
export function ChartScrubber({
  range,
  plot,
  label,
  valueText,
  children,
}: {
  range: number;
  /** The plot's horizontal bounds in CSS pixels, relative to this element. */
  plot: Readonly<{ left: number; right: number }>;
  label: string;
  /** The values a reader would see at `h`, read when the position changes. */
  valueText: (h: number) => string;
  children: ReactNode;
}) {
  const { h, keyboardH, set, setKeyboardH } = useChartInspection();
  const shown = h ?? keyboardH ?? range;
  // Only contact gestures need a rollback point. Mouse hover also works after releasing outside.
  const press = useRef<{ pointerId: number; before: number | null } | null>(null);
  const position = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left - plot.left) / Math.max(1, plot.right - plot.left);
    return Math.max(0, Math.min(range, Math.round(ratio * range)));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "PageUp" || event.key === "PageDown" ? 10 : 1;
    let next: number | null = null;
    if (["ArrowRight", "ArrowUp", "PageUp"].includes(event.key)) next = shown + step;
    if (["ArrowLeft", "ArrowDown", "PageDown"].includes(event.key)) next = shown - step;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = range;
    if (event.key === "Escape") {
      if (h !== null) event.preventDefault();
      setKeyboardH(null);
      set(null);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    const selected = Math.max(0, Math.min(range, next));
    setKeyboardH(selected);
    set(selected);
  };
  return (
    <div
      role="slider"
      data-chart-scrubber=""
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={range}
      aria-valuenow={shown}
      aria-valuetext={valueText(shown)}
      className="relative touch-pan-y rounded-xs select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action"
      onKeyDown={onKeyDown}
      onFocus={() => {
        if (h === null) set(shown);
      }}
      onBlur={(event) => {
        // Pointer down on the other plot already set the shared position before this blur.
        const next = event.relatedTarget;
        if (next instanceof HTMLElement && next.dataset["chartScrubber"] !== undefined) return;
        set(null);
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button > 0) return;
        if (event.pointerType !== "mouse")
          press.current = { pointerId: event.pointerId, before: h };
        set(position(event));
      }}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse" || press.current?.pointerId === event.pointerId)
          set(position(event));
      }}
      onPointerUp={(event) => {
        if (press.current?.pointerId === event.pointerId) press.current = null;
      }}
      onPointerCancel={(event) => {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        press.current = null;
        set(current.before);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse" && !press.current)
          set(event.currentTarget.matches(":focus-visible") ? keyboardH : null);
      }}
    >
      {children}
    </div>
  );
}

/** The values at the read-out position, beside its line; the slider announces the same text. */
export function ChartReadout({
  x,
  width,
  children,
}: {
  x: number;
  width: number;
  children: ReactNode;
}) {
  const { compact, right } = outlookChartFrame(width);
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute z-(--z-tooltip) grid gap-1 bg-surface tabular-nums",
        compact
          ? "inset-y-0 right-0 content-center pl-1"
          : "top-6 w-48 max-w-full rounded-sm border border-border px-3 py-2 shadow-raised",
        contentText.supporting,
      )}
      style={
        compact
          ? { left: right + 4 }
          : {
              [x > width / 2 ? "right" : "left"]:
                `clamp(0px, ${Math.min(x, width - x) + 8}px, 100% - 12rem)`,
            }
      }
    >
      {children}
    </div>
  );
}
