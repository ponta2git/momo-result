import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { cloneElement, useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { useDialogFloatingContainer } from "@/shared/ui/feedback/DialogFloatingContainer";
import { tooltipOpenDelayMs } from "@/shared/ui/feedback/TooltipProvider";

export { TooltipProvider } from "@/shared/ui/feedback/TooltipProvider";

type TooltipProps = {
  children: ReactElement<{ "aria-describedby"?: string | undefined }>;
  content: ReactNode;
  delay?: number;
  side?: "top" | "right" | "bottom" | "left";
};

/** A supplementary description; the trigger remains responsible for its accessible name. */
export function Tooltip({
  children,
  content,
  delay = tooltipOpenDelayMs,
  side = "top",
}: TooltipProps) {
  const floatingContainer = useDialogFloatingContainer();
  const descriptionId = useId();
  const [open, setOpen] = useState(false);
  const trigger = open
    ? cloneElement(children, {
        "aria-describedby": [children.props["aria-describedby"], descriptionId]
          .filter(Boolean)
          .join(" "),
      })
    : children;

  return (
    <BaseTooltip.Root open={open} onOpenChange={setOpen}>
      <BaseTooltip.Trigger delay={delay} render={trigger} />
      <BaseTooltip.Portal container={floatingContainer ?? undefined}>
        <BaseTooltip.Positioner
          className="pointer-events-auto z-(--z-tooltip)"
          side={side}
          sideOffset={8}
        >
          <BaseTooltip.Popup
            className="max-w-[min(22rem,var(--available-width))] rounded-lg border border-border-strong bg-surface-inverse px-3 py-2 text-xs/4 text-text-inverse shadow-raised"
            id={descriptionId}
            role="tooltip"
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
