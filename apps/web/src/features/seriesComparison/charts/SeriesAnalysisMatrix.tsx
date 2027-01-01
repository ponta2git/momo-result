import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useId } from "react";

import { cn } from "@/shared/ui/cn";
import { TableScrollArea } from "@/shared/ui/data/TableScrollArea";
import { contentText } from "@/shared/ui/typography";

export const SERIES_RANKS = [1, 2, 3, 4] as const;

export function AnalysisMatrix({
  ariaLabel,
  children,
  className,
}: {
  ariaLabel: string;
  children: ReactNode;
  className?: string | undefined;
}) {
  const captionId = useId();
  return (
    <TableScrollArea labelledBy={captionId}>
      {/* Keep the row identity under the axis label while the other columns scroll. */}
      <table
        className={cn(
          "w-full border-separate border-spacing-1",
          "[&_th:first-child]:sticky [&_th:first-child]:left-0 [&_th:first-child]:z-(--z-base) [&_th:first-child]:bg-surface",
          className,
        )}
      >
        <caption className="sr-only" id={captionId}>
          {ariaLabel}
        </caption>
        {children}
      </table>
    </TableScrollArea>
  );
}

export function MatrixAxisHeader({
  className,
  columnLabel,
  rowLabel,
  ...props
}: Omit<ComponentPropsWithoutRef<"th">, "children" | "scope"> & {
  columnLabel: string;
  rowLabel: string;
}) {
  return (
    <th
      className={cn(contentText.supporting, "px-2 py-1 text-left align-middle", className)}
      {...props}
      scope="col"
    >
      <span className="block">行: {rowLabel}</span>
      <span className="block">列: {columnLabel}</span>
    </th>
  );
}

export function MatrixColumnHeader({
  children,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"th">, "scope">) {
  return (
    <th
      className={cn(
        contentText.supporting,
        "px-2 py-2 text-center align-middle break-words",
        className,
      )}
      {...props}
      scope="col"
    >
      <div className="grid min-w-0">{children}</div>
    </th>
  );
}

export function MatrixRowHeader({
  children,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"th">, "scope">) {
  return (
    <th
      className={cn(contentText.body, "px-2 py-2 text-left align-middle break-words", className)}
      {...props}
      scope="row"
    >
      {children}
    </th>
  );
}

export function MatrixCell({ children, className, ...props }: ComponentPropsWithoutRef<"td">) {
  return (
    <td className={cn("align-middle", className)} {...props}>
      {children}
    </td>
  );
}

/** A missing row must keep its column without being counted as an observed zero. */
export function MatrixUnavailableCell({ label, missing }: { label: string; missing: boolean }) {
  const status = missing ? "データなし" : "対象なし";
  return (
    <MatrixCell
      aria-label={`${label}、${status}`}
      className={cn(
        contentText.supporting,
        "rounded-xs border border-border px-2 py-2 text-center",
      )}
    >
      {status}
    </MatrixCell>
  );
}

export function MatrixValueLegend({
  ariaLabel,
  items,
}: {
  ariaLabel: string;
  items: ReadonlyArray<{ id: string; label: string; value: string }>;
}) {
  return (
    <dl
      aria-label={ariaLabel}
      className={cn(contentText.supporting, "flex flex-wrap gap-x-3 gap-y-1")}
    >
      {items.map((item) => (
        <div className="inline-flex items-baseline gap-1" key={item.id}>
          <dt className="font-plain">{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
