import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

/** A result or error may appear before the pending action releases or replaces its button. */
export function findEnabledButton(
  name: string | RegExp,
  scope: Pick<typeof screen, "getByRole"> = screen,
) {
  return waitFor(() => {
    const button = scope.getByRole("button", { name });
    expect(button).toBeEnabled();
    return button;
  });
}
