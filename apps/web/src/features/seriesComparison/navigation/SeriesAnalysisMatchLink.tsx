import type { CSSProperties, ReactNode, Ref } from "react";
import { Link } from "react-router";

import { cn } from "@/shared/ui/cn";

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
  presentation: "axis" | "inline" | "rank-cell" | "text";
  ref?: Ref<HTMLAnchorElement> | undefined;
  title?: string | undefined;
}) {
  return (
    <Link
      aria-label={ariaLabel}
      className={cn(
        "inline-flex min-h-11 items-center text-sm/5 font-plain text-action underline-offset-4 hover:underline",
        presentation === "text"
          ? ""
          : presentation === "inline"
            ? "gap-1"
            : presentation === "axis"
              ? cn("justify-center text-xs/4 whitespace-nowrap", focused ? "" : "text-text-muted")
              : cn(
                  "size-11 justify-center overflow-hidden rounded-xs border p-0 tabular-nums no-underline hover:no-underline",
                  focused ? "ring-2 ring-action ring-offset-2 ring-offset-surface" : "",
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
