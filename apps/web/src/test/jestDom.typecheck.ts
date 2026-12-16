import { expect, expectTypeOf } from "vitest";

/** Verify the jest-dom integration preserves sync and async Vitest assertion types. */
export function verifyDomMatcherTypes(button: HTMLButtonElement): void {
  expectTypeOf(expect(button).toHaveTextContent(/Save/u)).toEqualTypeOf<void>();
  expectTypeOf(expect(button).not.toBeDisabled()).toEqualTypeOf<void>();
  expectTypeOf(expect(Promise.resolve(button)).resolves.toHaveTextContent("Save")).toEqualTypeOf<
    Promise<void>
  >();
}
