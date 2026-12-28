const usd = new Intl.NumberFormat("ja-JP", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

export function formatUsdMicros(value: number): string {
  return `${usd.format(value / 1_000_000)}米ドル`;
}
