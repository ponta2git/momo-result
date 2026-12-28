import type { InsightCharge, SettlementCommand } from "@/shared/api/seriesInsightSettlements";
import { formatUsdMicros } from "@/shared/lib/formatUsdMicros";

type Reason = SettlementCommand["reasonCode"];
export const reasons = {
  provider_not_received: "OpenAIに依頼が届いていないことを確認",
  provider_usage: "利用明細で実費を確認",
  billing_record: "請求記録で実費を確認",
  records_inconclusive: "記録を照合しても金額を確定できない",
  records_unavailable: "照合に必要な記録がない",
  other: "その他",
} as const;
export const bases = {
  no_delivery: "未着",
  usage: "実費",
  maximum: "推定額（確保した上限額）",
} as const;
export const causes = {
  timeout: "応答が時間内に届かなかった",
  unconfirmed: "送信結果や利用量を確認できなかった",
  amount_mismatch: "金額が想定範囲外だった",
  other: "送信結果を確定できなかった",
} as const;
const usage: Reason[] = ["provider_usage", "billing_record"];
const resolution: Reason[] = [
  "provider_not_received",
  ...usage,
  "records_inconclusive",
  "records_unavailable",
];

export function settlementChoices(correcting: boolean) {
  return (correcting ? usage : resolution).map((value) => ({ value, label: reasons[value] }));
}

export function chargeLabel(charge: InsightCharge) {
  const season = charge.seasonName || "シーズン名不明";
  const map = charge.mapName || "マップ名不明";
  const scope = {
    overall: "通算",
    season,
    map,
    season_map: `${season}・${map}`,
    other: "条件不明",
  }[charge.scopeKind];
  return `${charge.gameTitleName || "作品名不明"}・${charge.memberName || "プレーヤー名不明"}・${scope}`;
}

// Build the integer from the decimal digits. Multiplication by 1e6 would
// round some otherwise exact inputs to a fractional microdollar.
function parseMicros(raw: string): number | undefined {
  const value = raw.trim().replaceAll(/[０-９．]/gu, (digit) => digit.normalize("NFKC"));
  if (!/^(?:[0-9]+|[0-9]*\.[0-9]{1,6})$/u.test(value)) return undefined;
  const [dollars, fraction = ""] = value.split(".");
  return Number(`${dollars}${fraction.padEnd(6, "0")}`);
}

export function settlementDraft(
  charge: InsightCharge,
  reasonCode: Reason | undefined,
  amount: string,
): { command?: SettlementCommand; error?: string; needsAmount: boolean } {
  const correcting = Boolean(charge.original);
  if (!reasonCode || (correcting && !usage.includes(reasonCode))) return { needsAmount: false };
  const basis = usage.includes(reasonCode)
    ? "usage"
    : reasonCode === "provider_not_received"
      ? "no_delivery"
      : "maximum";
  const needsAmount = basis === "usage";
  const amountMicros = needsAmount
    ? parseMicros(amount)
    : basis === "maximum"
      ? charge.maxMicros
      : 0;
  if (amountMicros === undefined) {
    return amount
      ? { needsAmount, error: "0以上の金額を小数点以下6桁以内で入力してください。" }
      : { needsAmount };
  }
  if (!Number.isSafeInteger(amountMicros) || amountMicros > charge.maxMicros) {
    return {
      needsAmount,
      error: `確保額の${formatUsdMicros(charge.maxMicros)}以下で入力してください。`,
    };
  }
  return {
    needsAmount,
    command: {
      attemptRef: charge.attemptRef,
      action: correcting ? "correct" : "resolve",
      basis,
      amountMicros,
      reasonCode,
    },
  };
}
