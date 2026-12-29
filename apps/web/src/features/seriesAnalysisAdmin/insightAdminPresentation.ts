import { formatApiError, normalizeUnknownApiError } from "@/shared/api/problemDetails";
import type { SeriesInsightOverview, SeriesInsightRequest } from "@/shared/api/seriesInsightAdmin";
import { formatUsdMicros } from "@/shared/lib/formatUsdMicros";

type Batch = NonNullable<SeriesInsightOverview["latestBatch"]>;
type RequestStatus = NonNullable<SeriesInsightOverview["latestRequestStatus"]>;

export function formatInsightMonth(month: string): string {
  const [year, monthNumber] = month.split("-");
  return `${year}年${Number(monthNumber)}月`;
}

export function requestStatus(overview: SeriesInsightOverview) {
  const messages = {
    waiting: "通常分析の公開を待っています。まだ予算は確保していません。",
    ready: "生成の開始を待っています。",
    attached: undefined,
    reconfirm:
      "対象件数または費用が確認時の上限を超えました。新しい見積もりを確認して、改めて依頼してください。",
    failed: "前回の依頼では生成を開始できませんでした。状態を確認して、改めて依頼してください。",
    cancelled: "前回の依頼は取り消されました。",
  } satisfies Record<RequestStatus, string | undefined>;
  return overview.latestRequestStatus ? messages[overview.latestRequestStatus] : undefined;
}

const batchLabels = {
  preparing: "準備中",
  running: "生成中",
  succeeded: "完了",
  partial: "一部成功",
  failed: "失敗",
  insufficient: "予算不足",
  cancelled: "中止",
} satisfies Record<Batch["status"], string>;

export function batchSummary(batch: Batch) {
  if (batch.targets === 0) return ["不足分がなかったため、送信はありませんでした。"];
  const counts = [
    [batch.succeeded, "成功"],
    [batch.inProgress, "生成中"],
    [batch.failed, "失敗"],
    [batch.unknown, "結果不明"],
    [batch.cancelled, "中止"],
  ] as const;
  return [
    `${batchLabels[batch.status]}（全${batch.targets}件）`,
    ...counts.filter(([count]) => count > 0).map(([count, label]) => `${label}${count}件`),
  ];
}

export function insufficientBatch(batch: Batch) {
  if (batch.status !== "insufficient" || batch.availableMicros === undefined) return;
  const amount = formatUsdMicros(batch.requiredMicros);
  const balance = formatUsdMicros(batch.availableMicros);
  const shortfall = formatUsdMicros(batch.requiredMicros - batch.availableMicros);
  const target =
    batch.cancelled > 0 ? "月が替わり、未送信分を中止しました。" : "1件も送信していません。";
  return `${target}必要額${amount}に対して当時の残り予算は${balance}で、${shortfall}不足しました。自動では再開しません。予算に余裕ができたら改めて依頼してください。`;
}

export function generationBlock(
  overview: SeriesInsightOverview,
  mode: SeriesInsightRequest["mode"],
) {
  if (overview.blockingUnknown > 0)
    return "送信結果が不明な分を精算するまで、新しい依頼は受け付けられません。";
  if (overview.rebuildPending)
    return "全件の作り直しを受け付けています。完了後に改めて確認してください。";
  const estimate = overview[mode];
  if (!estimate.targets)
    return overview.inProgress > 0
      ? "不足分はすべて生成中です。新しい依頼は不要です。"
      : "すべて成功済みです。補う考察はありません。";
  // A request already covers the estimate before its attempts appear in inProgress.
  // While analysis updates, a running batch belongs to the previous publication.
  const activeBatch =
    overview.latestBatch?.status === "running" || overview.latestBatch?.status === "preparing";
  if (
    overview.pendingRequests > 0 ||
    (activeBatch && (mode === "rebuild" || overview.analysisStatus === "current"))
  ) {
    return "受付済みの生成が終わるまで、新しい依頼はできません。「考察の状態を更新」で進み具合を確認できます。";
  }
  if (estimate.shortfallMicros > 0) {
    return `残り予算${formatUsdMicros(overview.budget.availableMicros)}に対して${formatUsdMicros(estimate.shortfallMicros)}不足しています。予算に余裕ができてから依頼してください。`;
  }
  return undefined;
}

export function formatInsightCommandError(error: unknown) {
  const normalized = normalizeUnknownApiError(error);
  if (normalized.status === 409 && !normalized.category) {
    return "受付条件が変わりました。閉じて最新の状態を確認してください。";
  }
  if (!normalized.status || normalized.status >= 500) {
    return "受付結果を確認できません。再試行するときは、同じ内容でもう一度依頼してください。";
  }
  return formatApiError(error, "操作を完了できませんでした。");
}
