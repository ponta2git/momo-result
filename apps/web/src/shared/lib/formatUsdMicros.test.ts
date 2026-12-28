// @vitest-environment node
import { expect, it } from "vitest";

import { formatUsdMicros } from "@/shared/lib/formatUsdMicros";

it.each([
  [0, "0.00米ドル"],
  [1, "0.000001米ドル"],
  [140_000, "0.14米ドル"],
  [19_999_999, "19.999999米ドル"],
  [20_000_000, "20.00米ドル"],
] as const)("マイクロドル単位の %i を残額や不足額が丸まらないよう表示する", (value, label) => {
  expect(formatUsdMicros(value)).toBe(label);
});
