import { RefreshCw } from "lucide-react";

import {
  batchSummary,
  insufficientBatch,
  requestStatus,
} from "@/features/seriesAnalysisAdmin/insightAdminPresentation";
import { useInsightAdministration } from "@/features/seriesAnalysisAdmin/insightAdminQueryAdapter";
import type { InsightCommand } from "@/features/seriesAnalysisAdmin/insightAdminQueryAdapter";
import { InsightControlsDialog } from "@/features/seriesAnalysisAdmin/InsightControlsDialog";
import { InsightBudget, InsightGeneration } from "@/features/seriesAnalysisAdmin/InsightGeneration";
import { SeriesAnalysisSettlementPanel } from "@/features/seriesAnalysisAdmin/SeriesAnalysisSettlementPanel";
import type { SeriesInsightOverview } from "@/shared/api/seriesInsightAdmin";
import { inlineActionGroupClass } from "@/shared/ui/actions/actionGroup";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Notice } from "@/shared/ui/feedback/Notice";
import { Skeleton } from "@/shared/ui/feedback/Skeleton";
import { showToast } from "@/shared/ui/feedback/Toast";
import { readableTextWidthClass } from "@/shared/ui/layout/readableText";
import { contentText } from "@/shared/ui/typography";

function InsightStatus({ data, admin }: { data: SeriesInsightOverview; admin: boolean }) {
  const { latestBatch, analysisStatus, controls } = data;
  const status = requestStatus(data);
  const insufficient = latestBatch && insufficientBatch(latestBatch);
  return (
    <div className="grid min-w-0 gap-2 text-pretty tabular-nums">
      {analysisStatus === "unavailable" ? (
        <p className={contentText.body}>
          生成に使える通常分析がありません。公開状況と対象マップを確認してください。
        </p>
      ) : data.targets === 0 ? (
        <p className={contentText.body}>対象の試合がありません。試合を確定すると生成できます。</p>
      ) : (
        <div className={cn(contentText.body, "flex flex-wrap gap-x-4 gap-y-1")}>
          <span>
            {analysisStatus === "updating" ? "更新後の見込み" : "最新の分析の生成対象"}　
            {data.targets / 4}条件 × 4人（全{data.targets}件）
          </span>
          {analysisStatus === "current" && (
            <>
              <span>成功済み {data.reusable}件</span>
              {data.inProgress > 0 ? <span>生成中 {data.inProgress}件</span> : null}
              {data.blockingUnknown === 0 && !data.rebuildPending ? (
                <span>未生成・失敗 {data.fill.targets}件</span>
              ) : null}
            </>
          )}
        </div>
      )}
      {latestBatch ? (
        <p className={cn(contentText.supporting, "flex flex-wrap gap-x-3 gap-y-1")}>
          <span>直近の一括処理</span>
          {batchSummary(latestBatch).map((result) => (
            <span key={result}>{result}</span>
          ))}
        </p>
      ) : null}
      {insufficient ? (
        <Notice tone="warning" title="直近の処理は予算不足で停止しました">
          {insufficient}
        </Notice>
      ) : null}
      {data.unknown > 0 ? (
        <Notice tone="warning" title={`この作品で送信結果が不明な考察が${data.unknown}件あります`}>
          {admin
            ? "「送信結果不明の精算と履歴」で費用を確認し、精算してください。"
            : "管理者に費用の確認と精算を依頼してください。"}
        </Notice>
      ) : null}
      {status ? (
        <p className={cn(contentText.body, readableTextWidthClass)} role="status">
          {data.pendingRequests > 0 ? `受付済みの依頼${data.pendingRequests}件。 ` : ""}
          {status}
        </p>
      ) : null}
      {!controls.ocrEnabled ||
      !controls.manualEnabled ||
      !controls.dispatchEnabled ||
      !controls.readingEnabled ? (
        <p className={cn(contentText.body, readableTextWidthClass)}>
          {!controls.ocrEnabled && "OCR確定時の予約は停止中です。"}
          {!controls.manualEnabled && "管理画面での受付は停止中です。"}
          {!controls.dispatchEnabled && "OpenAIへの送信は停止中です。"}
          {!controls.readingEnabled && "戦績比較では考察を非表示にしています。"}
        </p>
      ) : null}
    </div>
  );
}

function controlsMode(data: SeriesInsightOverview | undefined) {
  if (data?.supported) return "current";
  if (!data?.controls.version) return undefined;
  return data.upgradeAvailable ? "upgrade" : "stopOnly";
}

export function SeriesInsightAdministration({
  gameTitleId,
  gameTitleName,
  active,
}: {
  gameTitleId: string;
  gameTitleName: string;
  active: boolean;
}) {
  const state = useInsightAdministration(gameTitleId, active);
  const { data, admin } = state;
  const mode = controlsMode(data);
  // Acceptance is a one-time event. Only the refreshed overview owns the ongoing status.
  async function submit(command: InsightCommand) {
    const result = await state.submit(command);
    if (!result) return;
    const configured = result === "configured";
    showToast({
      ...(configured ? {} : { id: `insight-request:${result.requestId}` }),
      title: configured ? "考察の設定を保存しました。" : "考察の生成を受け付けました。",
      description: gameTitleName,
      tone: "success",
    });
  }
  return (
    <section
      aria-label={`次戦の考察（${gameTitleName}）`}
      className="grid min-w-0 gap-4 border-y border-border py-6"
    >
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className={cn(contentText.heading, "min-w-0 text-balance break-words")}>
          次戦の考察（{gameTitleName}）
        </h2>
        <div className={inlineActionGroupClass}>
          {data && mode && admin ? (
            <InsightControlsDialog
              controls={data.controls}
              disabled={!state.canConfigure}
              gameTitleId={gameTitleId}
              gameTitleName={gameTitleName}
              mode={mode}
              onSave={(body) => submit({ kind: "configure", body })}
            />
          ) : null}
          {mode || state.error || state.refreshing ? (
            <Button
              icon={<RefreshCw />}
              disabled={state.refreshDisabled}
              pending={state.refreshing}
              pendingLabel="考察の状態を更新中"
              size="sm"
              variant="secondary"
              onClick={state.refresh}
            >
              考察の状態を更新
            </Button>
          ) : null}
        </div>
      </header>
      {state.error ? (
        <Notice title="考察の状態を確認できません" tone="warning">
          {data ? "前回取得した内容を表示しています。" : null}
          「考察の状態を更新」で再度お試しください。通常分析は引き続き操作できます。
        </Notice>
      ) : null}
      {!data && state.refreshing ? <Skeleton className="min-h-32" /> : null}
      {data?.supported ? (
        <>
          <InsightStatus data={data} admin={admin} />
          <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2 lg:gap-6">
            <InsightBudget budget={data.budget} />
            {data.controls.manualEnabled &&
            data.analysisStatus !== "unavailable" &&
            data.targets > 0 ? (
              <InsightGeneration
                disabled={!state.canRequest}
                gameTitleId={gameTitleId}
                gameTitleName={gameTitleName}
                overview={data}
                onRequest={(body) => submit({ kind: "request", body })}
              />
            ) : null}
          </div>
        </>
      ) : mode === "upgrade" ? (
        <Notice tone="warning" title="考察の設定が旧版のため、受付・送信・表示を一時停止しています">
          {admin
            ? "「新版の設定を確認」から、チェックを変更せずにこれまでの設定を引き継げます。"
            : "管理者に新版の設定を依頼してください。"}
        </Notice>
      ) : mode === "stopOnly" ? (
        <Notice tone="warning" title="現在の考察の設定に対応していません">
          {admin ? "設定の停止のみ可能です。" : "管理者に設定の確認を依頼してください。"}
        </Notice>
      ) : data ? (
        <p className={cn(contentText.body, "text-pretty")}>
          この作品では現在、考察を利用できません。
        </p>
      ) : null}
      {admin && mode ? (
        <SeriesAnalysisSettlementPanel
          active={active}
          gameTitleId={gameTitleId}
          gameTitleName={gameTitleName}
          onSettled={state.refreshBudget}
        />
      ) : null}
    </section>
  );
}
