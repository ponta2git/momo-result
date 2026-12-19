import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StatusBadge } from "@/shared/ui/status/StatusBadge";

describe("StatusBadge", () => {
  it("marks static progress as busy without announcing a status change", () => {
    render(<StatusBadge busy label="処理中" tone="progress" />);

    const label = screen.getByText("処理中");
    expect(label.closest('[aria-busy="true"]')).not.toBeNull();
    expect(label.closest("[aria-live]")).toBeNull();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("opts dynamic status transitions into a polite atomic live region", () => {
    const { rerender } = render(
      <StatusBadge announceChanges busy label="処理中" tone="progress" />,
    );

    let badge = screen.getByRole("status");
    expect(badge).toHaveAttribute("aria-atomic", "true");
    expect(badge).not.toHaveAttribute("aria-busy");
    expect(badge).toHaveAttribute("aria-live", "polite");

    rerender(<StatusBadge announceChanges label="完了" tone="success" />);

    badge = screen.getByRole("status");
    expect(badge).toHaveTextContent("完了");
    expect(badge).not.toHaveAttribute("aria-busy");
    expect(badge).toHaveAttribute("aria-live", "polite");
  });
});
