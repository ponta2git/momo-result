import { useState } from "react";

import {
  formatInsightCommandError,
  formatInsightMonth,
  generationBlock,
} from "@/features/seriesAnalysisAdmin/insightAdminPresentation";
import type { SeriesInsightOverview, SeriesInsightRequest } from "@/shared/api/seriesInsightAdmin";
import { formatUsdMicros } from "@/shared/lib/formatUsdMicros";
import { taskActionPanelClass } from "@/shared/ui/actions/actionGroup";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { AlertDialog } from "@/shared/ui/feedback/Dialog";
import { Notice } from "@/shared/ui/feedback/Notice";
import { SegmentedControl } from "@/shared/ui/forms/SegmentedControl";
import { readableTextWidthClass } from "@/shared/ui/layout/readableText";
import { contentText } from "@/shared/ui/typography";

export function InsightBudget({ budget }: { budget: SeriesInsightOverview["budget"] }) {
  const { month, limitMicros, availableMicros, spentMicros, reservedMicros } = budget;
  const remaining = formatUsdMicros(availableMicros);
  const limit = formatUsdMicros(limitMicros);
  return (
    <div className="grid min-w-0 content-start gap-2 tabular-nums">
      <h3 className={cn(contentText.heading, "text-balance")}>
        {formatInsightMonth(month)}の残り予算
      </h3>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className={contentText.primary}>{remaining}</span>
        <span className={contentText.supporting}>月間上限 {limit}</span>
      </p>
      {limitMicros > 0 ? (
        <div
          aria-label="全員・全作品共通の残り予算"
          aria-valuemax={limitMicros / 1000000}
          aria-valuemin={0}
          aria-valuenow={availableMicros / 1000000}
          aria-valuetext={`月間上限${limit}のうち残り${remaining}`}
          className="h-2 overflow-hidden rounded-full bg-border"
          role="meter"
        >
          <div
            className="h-full bg-action forced-colors:bg-[Highlight]"
            style={{ width: `${(100 * availableMicros) / limitMicros}%` }}
          />
        </div>
      ) : null}
      <div className={cn(contentText.body, "flex flex-wrap gap-x-4 gap-y-1")}>
        <span>計上済み {formatUsdMicros(spentMicros)}</span>
        <span>確保中 {formatUsdMicros(reservedMicros)}</span>
      </div>
      <p className={cn(contentText.supporting, readableTextWidthClass, "text-pretty")}>
        全員・全作品で共通の予算です。通常分析の公開を待つ予約分はまだ引いていません。確保額の余りは精算時に戻ります。
      </p>
    </div>
  );
}

export function InsightGeneration({
  gameTitleId,
  gameTitleName,
  overview,
  disabled,
  onRequest,
}: {
  gameTitleId: string;
  gameTitleName: string;
  overview: SeriesInsightOverview;
  disabled: boolean;
  onRequest: (body: SeriesInsightRequest) => Promise<void>;
}) {
  const [mode, setMode] = useState<SeriesInsightRequest["mode"]>("fill");
  const [confirmation, setConfirmation] = useState<SeriesInsightRequest>();
  const estimate = overview[mode];
  const rebuild = mode === "rebuild";
  const block = generationBlock(overview, mode);
  const stale =
    confirmation &&
    (confirmation.gameTitleId !== gameTitleId ||
      confirmation.mode !== mode ||
      confirmation.quote !== estimate.quote ||
      confirmation.confirmedTargets !== estimate.targets ||
      confirmation.confirmedMaxMicros !== estimate.maxMicros);
  const waiting = overview.analysisStatus === "updating";
  const all = estimate.targets === overview.targets;
  const explanation = rebuild
    ? `全${estimate.targets}件を作り直します。成功済みの分も費用の対象です。新しい考察がチェックに通るまで、現在の考察を残します。`
    : all
      ? `今回は不足分だけでも全${overview.targets / 4}条件 × 4人分（全${estimate.targets}件）が費用の対象です。`
      : `今回の分析と設定で未生成・失敗の${estimate.targets}件を有料で生成します。`;
  const effect = overview.controls.readingEnabled
    ? "前回の考察が表示されていれば、新しい依頼をせずにそのまま読めます。"
    : "戦績比較での表示は停止中です。生成しても表示を再開するまで読めません。";
  const remaining = overview.budget.availableMicros - estimate.maxMicros;
  return (
    <div className={cn(taskActionPanelClass, "tabular-nums")}>
      <div className="grid min-w-0 justify-items-start gap-2">
        <h3 className={cn(contentText.heading, "text-balance")}>今回の生成対象</h3>
        <SegmentedControl
          label="今回の生成対象"
          disabled={disabled}
          options={[
            { value: "fill", label: "不足分だけ生成する" },
            { value: "rebuild", label: "全件を作り直す" },
          ]}
          value={mode}
          onValueChange={(value) => setMode(value === "rebuild" ? "rebuild" : "fill")}
        />
        {estimate.targets > 0 ? (
          <p className={cn(contentText.supporting, readableTextWidthClass, "text-pretty")}>
            {explanation}
            {effect}
          </p>
        ) : null}
      </div>
      <div className="grid min-w-0 gap-1" aria-live="polite">
        <p className={contentText.compactPrimary}>
          {estimate.targets}件の確保上限　{formatUsdMicros(estimate.maxMicros)}
        </p>
        {block ? (
          <p className={cn(contentText.body, "text-pretty")}>{block}</p>
        ) : (
          <p className={contentText.body}>確保後の残り予算　{formatUsdMicros(remaining)}</p>
        )}
      </div>
      {waiting ? (
        <p className={cn(contentText.body, "text-pretty")}>
          通常分析の公開後に生成します。件数や費用が増えた場合は再確認が必要です。
        </p>
      ) : null}
      <div>
        <AlertDialog
          open={Boolean(confirmation)}
          onOpenChange={(open) =>
            setConfirmation(
              open
                ? {
                    gameTitleId,
                    mode,
                    quote: estimate.quote,
                    confirmedTargets: estimate.targets,
                    confirmedMaxMicros: estimate.maxMicros,
                    confirmRebuild: rebuild,
                  }
                : undefined,
            )
          }
          trigger={
            <Button disabled={disabled || Boolean(block)}>
              {estimate.targets === 0
                ? "新しい依頼は不要です"
                : `${estimate.targets}件の依頼内容を確認`}
            </Button>
          }
          confirmDisabled={disabled || Boolean(block) || stale}
          confirmLabel={
            rebuild
              ? `全${estimate.targets}件を作り直す`
              : `${all ? "全" : "不足分"}${estimate.targets}件を生成する`
          }
          title={`「${gameTitleName}」で次戦の考察を生成しますか？`}
          tone="primary"
          description={explanation + effect}
          pendingLabel="依頼中"
          formatError={formatInsightCommandError}
          onConfirm={async () => {
            if (!confirmation || disabled || stale || block) return;
            await onRequest(confirmation);
            setConfirmation(undefined);
            setMode("fill");
          }}
        >
          <div className={cn(contentText.body, "grid min-w-0 gap-2 text-pretty tabular-nums")}>
            {stale || block ? (
              <Notice tone="warning">
                見積もりが変わりました。閉じて最新の状態を確認してください。
              </Notice>
            ) : (
              <>
                <p>今回の確保上限　{formatUsdMicros(estimate.maxMicros)}</p>
                <p>確保後の残り予算　{formatUsdMicros(remaining)}</p>
              </>
            )}
            {waiting ? (
              <p>
                通常分析の公開を待ってから生成します。確認した件数や上限額を超えた場合は再確認が必要です。
              </p>
            ) : null}
            {overview.controls.dispatchEnabled ? null : (
              <p>現在はOpenAIへの送信を停止中です。送信を再開すると生成が始まります。</p>
            )}
            <p>
              プレーヤーの表示名と確定済みの戦績などをOpenAIに送信し、AIが考察を生成します。生成に失敗しても、送信済みの分には費用がかかることがあります。
            </p>
          </div>
        </AlertDialog>
      </div>
    </div>
  );
}
