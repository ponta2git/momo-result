import type { CSSProperties, ReactNode, Ref } from "react";
import { Link } from "react-router";

import { cn } from "@/shared/ui/cn";
import { revealPageElement } from "@/shared/ui/layout/revealPageElement";

export function SeriesAnalysisMatchLink({
  ariaLabel,
  children,
  colors,
  focused = false,
  matchId,
  onNavigate,
  presentation,
  ref,
  title,
}: {
  ariaLabel: string;
  children: ReactNode;
  colors?: { background: string; border: string; foreground: string } | undefined;
  focused?: boolean | undefined;
  matchId: string;
  onNavigate?: (() => void) | undefined;
  presentation: "inline" | "rank-cell" | "text";
  ref?: Ref<HTMLAnchorElement> | undefined;
  title?: string | undefined;
}) {
  return (
    <Link
      aria-label={ariaLabel}
      className={cn(
        "inline-flex min-h-11 min-w-11 items-center text-sm/5 font-plain text-action underline-offset-4 hover:underline",
        presentation === "text"
          ? ""
          : presentation === "inline"
            ? "gap-1"
            : cn(
                "size-11 justify-center overflow-hidden rounded-xs border p-0 tabular-nums no-underline hover:no-underline focus-visible:outline-offset-1",
                focused
                  ? "ring-2 ring-action ring-offset-2 ring-offset-surface focus-visible:ring-0"
                  : "",
              ),
      )}
      style={
        colors
          ? ({
              backgroundColor: colors.background,
              borderColor: colors.border,
              color: colors.foreground,
            } satisfies CSSProperties)
          : undefined
      }
      title={title}
      to={`/matches/${encodeURIComponent(matchId)}`}
      ref={ref}
      onFocus={(event) => {
        // A keyboard target can be partially hidden behind the pinned player column.
        if (presentation === "rank-cell" && event.currentTarget.matches(":focus-visible"))
          revealPageElement(event.currentTarget);
      }}
      onClick={(event) => {
        if (
          !event.defaultPrevented &&
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        )
          onNavigate?.();
      }}
    >
      {children}
    </Link>
  );
}
