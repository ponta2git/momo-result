import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "@/shared/ui/cn";
import { contentText } from "@/shared/ui/typography";

type TableScrollAreaProps = {
  children: ReactNode;
  maxHeight?: string | undefined;
  showHint?: boolean | undefined;
} & ({ label: string; labelledBy?: never } | { label?: never; labelledBy: string });

export function TableScrollArea(props: TableScrollAreaProps) {
  return <DataScrollArea {...props} subject="表" />;
}

/** Only overflowing data needs an extra keyboard stop and a visible scroll hint. */
export function DataScrollArea({
  children,
  label,
  labelledBy,
  maxHeight,
  showHint = true,
  subject,
}: TableScrollAreaProps & { subject: "表" | "グラフ" | "試合一覧" }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [overflow, setOverflow] = useState({ horizontal: false, vertical: false });
  useLayoutEffect(() => {
    const area = scrollRef.current;
    if (!area) return;
    const measure = () => {
      const horizontal = area.scrollWidth > area.clientWidth;
      const vertical = area.scrollHeight > area.clientHeight;
      setOverflow((previous) =>
        previous.horizontal === horizontal && previous.vertical === vertical
          ? previous
          : { horizontal, vertical },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    if (area.firstElementChild) observer.observe(area.firstElementChild);
    return () => observer.disconnect();
  }, []);
  const scrollable = overflow.horizontal || overflow.vertical;
  const namedScroll = (subject === "表" && label !== undefined) || scrollable;
  const hintVisible = scrollable && showHint;
  return (
    <div className="min-w-0">
      {hintVisible ? (
        <p className={cn(contentText.supporting, "mb-2")} id={hintId}>
          {subject}は{overflow.vertical ? "上下" : ""}
          {overflow.horizontal ? "左右" : ""}にスクロールできます。
        </p>
      ) : null}
      <div
        className={cn(
          // Always a stacking context: sticky cells inside must not paint over the sticky nav.
          "relative isolate min-w-0 overflow-x-auto bg-surface",
          namedScroll && "focus-visible:-outline-offset-2",
        )}
        ref={scrollRef}
        role={namedScroll ? "region" : undefined}
        aria-label={namedScroll ? label : undefined}
        aria-labelledby={namedScroll ? labelledBy : undefined}
        aria-describedby={hintVisible ? hintId : undefined}
        tabIndex={scrollable ? 0 : undefined}
        style={maxHeight ? { maxHeight } : undefined}
      >
        {children}
      </div>
    </div>
  );
}
