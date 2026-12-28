import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useRef, useState } from "react";

import { formatInsightMonth } from "@/features/seriesAnalysisAdmin/insightAdminPresentation";
import { SettlementDialog } from "@/features/seriesAnalysisAdmin/SettlementDialog";
import {
  bases,
  causes,
  chargeLabel,
  reasons,
} from "@/features/seriesAnalysisAdmin/settlementModel";
import { useInsightSettlements } from "@/features/seriesAnalysisAdmin/useInsightSettlements";
import type { InsightCharge, SettlementPage } from "@/shared/api/seriesInsightSettlements";
import { usePermissionFacts } from "@/shared/auth/useAuthorization";
import { formatDateTimeLong, formatNavigationDateTime } from "@/shared/lib/dateTime";
import { formatUsdMicros } from "@/shared/lib/formatUsdMicros";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Notice } from "@/shared/ui/feedback/Notice";
import { Skeleton } from "@/shared/ui/feedback/Skeleton";
import { CheckboxField } from "@/shared/ui/forms/CheckboxField";
import { SegmentedControl } from "@/shared/ui/forms/SegmentedControl";
import { contentText } from "@/shared/ui/typography";

type SettlementProps = {
  gameTitleId: string;
  gameTitleName: string;
  onSettled: () => void;
};

const states = [
  { value: "unknown", label: "未精算" },
  { value: "estimated", label: "推定額で精算済み" },
  { value: "resolved", label: "確定済み" },
] as const;
const help = {
  unknown: "送信日時を利用明細や請求記録と照合し、確保中の費用を精算してください。",
  estimated: "上限額で精算した分です。実費が判明した場合、元の計上月の金額を1回だけ訂正できます。",
  resolved: "実費または未着で確定した分です。訂正があれば、訂正前の精算も表示します。",
};

export function SeriesAnalysisSettlementPanel({
  active,
  ...props
}: SettlementProps & { active: boolean }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const access = usePermissionFacts("admin");
  if (!access.retained) return null;
  return (
    <div className="grid min-w-0 gap-2">
      <h3 className={cn(contentText.heading, "text-balance")}>
        <Button
          aria-controls={id}
          aria-expanded={expanded}
          icon={expanded ? <ChevronUp /> : <ChevronDown />}
          size="sm"
          variant="quiet"
          onClick={() => setExpanded(!expanded)}
        >
          送信結果不明の精算と履歴
        </Button>
      </h3>
      <div hidden={!expanded} id={id}>
        {expanded && active ? (
          <SettlementList key={access.epoch} {...props} allowed={access.allowed} />
        ) : null}
      </div>
    </div>
  );
}

function Decision({
  decision,
  label,
}: {
  decision: NonNullable<InsightCharge["original"]>;
  label: string;
}) {
  return (
    <div>
      <p className={contentText.body}>
        {label}　{bases[decision.basis]} {formatUsdMicros(decision.amountMicros)} ·{" "}
        {reasons[decision.reasonCode]}
      </p>
      <p className={contentText.supporting}>
        {formatDateTimeLong(decision.decidedAt)} · {decision.decidedBy || "操作者不明"}
      </p>
    </div>
  );
}

function SettlementList({
  gameTitleId,
  gameTitleName,
  onSettled,
  allowed,
}: SettlementProps & { allowed: boolean }) {
  const [allTitles, setAllTitles] = useState(false);
  const [state, setState] = useState<SettlementPage["state"]>("unknown");
  const [cursors, setCursors] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ charge: InsightCharge; sentLabel: string }>();
  const detailsId = useId();
  const listRef = useRef<HTMLParagraphElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const settlement = useInsightSettlements(
    {
      state,
      gameTitleId: allTitles ? undefined : gameTitleId,
      after: cursors.at(-1),
    },
    allowed,
    onSettled,
  );
  const { data, receipt, refreshing, pending } = settlement;
  const disabled = !allowed || pending;
  const sentDates = data?.items.map(({ sentAt }) => sentAt) ?? [];
  const next = data?.next;

  function changeFilters() {
    settlement.reset();
    setCursors([]);
  }

  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          label="精算状況"
          value={state}
          disabled={disabled}
          options={states}
          onValueChange={(value) => {
            const selected = states.find((item) => item.value === value);
            if (!selected) return;
            changeFilters();
            setState(selected.value);
          }}
        />
        <Button
          size="sm"
          variant="quiet"
          disabled={disabled || refreshing}
          onClick={settlement.refresh}
        >
          明細を更新
        </Button>
      </div>
      <CheckboxField
        label="全作品を表示"
        checked={allTitles}
        disabled={disabled}
        onChange={(event) => {
          changeFilters();
          setAllTitles(event.currentTarget.checked);
        }}
      />
      <p ref={listRef} tabIndex={-1} className={cn(contentText.body, "text-pretty")}>
        {allTitles ? "全作品" : gameTitleName}の明細です。日時は日本時間です。{help[state]}
      </p>
      {receipt ? (
        <Notice tone="success">
          {chargeLabel(receipt.charge)}の{formatInsightMonth(receipt.result.month)}分を
          {formatUsdMicros(receipt.result.amountMicros)}
          {receipt.result.action === "correct" ? "に訂正" : "で精算"}しました。
          AI考察は再送されません。再生成が必要な場合は、元の処理の終了を確認してから改めて依頼してください。
        </Notice>
      ) : null}
      {settlement.failed ? (
        <Notice tone="danger">
          精算明細を確認できません。「明細を更新」で再度お試しください。
        </Notice>
      ) : null}
      {refreshing ? (
        <div role="status" aria-label="精算明細を読み込み中">
          <Skeleton className="h-10 w-full" />
        </div>
      ) : null}
      {data?.items.length === 0 ? (
        <p role="status" className={contentText.body}>
          該当する明細はありません。
        </p>
      ) : null}
      {data?.items.length ? (
        <ul className="min-w-0 divide-y divide-border border-y border-border">
          {data.items.map((charge, index) => {
            const sentLabel = formatNavigationDateTime(charge.sentAt, sentDates);
            const detailId = `${detailsId}-${index}`;
            return (
              <li
                className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3"
                key={charge.attemptRef}
              >
                <div id={detailId} className="grid min-w-0 gap-1 wrap-anywhere tabular-nums">
                  <h4 className={cn(contentText.compactPrimary, "text-balance")}>
                    {chargeLabel(charge)}
                  </h4>
                  <p className={cn(contentText.body, "text-pretty")}>
                    {sentLabel} 送信 · {formatInsightMonth(charge.month)}分 · 確保額{" "}
                    {formatUsdMicros(charge.maxMicros)}
                  </p>
                  <p className={contentText.supporting}>{causes[charge.cause]}</p>
                  {charge.original ? (
                    <Decision
                      label={charge.correction ? "訂正前" : "精算"}
                      decision={charge.original}
                    />
                  ) : null}
                  {charge.correction ? (
                    <Decision label="訂正後" decision={charge.correction} />
                  ) : null}
                </div>
                {state === "resolved" ? null : (
                  <Button
                    aria-describedby={detailId}
                    size="sm"
                    variant="secondary"
                    disabled={!settlement.canSettle(charge)}
                    onClick={(event) => {
                      triggerRef.current = event.currentTarget;
                      settlement.reset();
                      setEditing({ charge, sentLabel });
                    }}
                  >
                    {charge.original ? "実費に訂正する" : "精算する"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {next || cursors.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || refreshing || cursors.length === 0}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            前の明細
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || refreshing || !next}
            onClick={() => {
              if (next) setCursors([...cursors, next]);
            }}
          >
            次の明細
          </Button>
        </div>
      ) : null}
      {editing ? (
        <SettlementDialog
          {...editing}
          pending={pending}
          disabled={settlement.conflict || !settlement.canSettle(editing.charge)}
          onConfirm={(command) => settlement.settle(editing.charge, command)}
          onClose={() => setEditing(undefined)}
          finalFocus={() =>
            triggerRef.current?.isConnected && !triggerRef.current.disabled
              ? triggerRef.current
              : listRef.current
          }
        />
      ) : null}
    </div>
  );
}
