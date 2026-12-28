import { useId, useState } from "react";

import { formatInsightMonth } from "@/features/seriesAnalysisAdmin/insightAdminPresentation";
import {
  bases,
  chargeLabel,
  settlementChoices,
  settlementDraft,
} from "@/features/seriesAnalysisAdmin/settlementModel";
import { normalizeUnknownApiError } from "@/shared/api/problemDetails";
import type { InsightCharge, SettlementCommand } from "@/shared/api/seriesInsightSettlements";
import { formatUsdMicros } from "@/shared/lib/formatUsdMicros";
import { cn } from "@/shared/ui/cn";
import { AlertDialog } from "@/shared/ui/feedback/Dialog";
import { ChoiceList } from "@/shared/ui/forms/ChoiceList";
import { TextField } from "@/shared/ui/forms/TextField";
import { contentText } from "@/shared/ui/typography";

function settlementError(error: unknown) {
  if (normalizeUnknownApiError(error).status === 409) {
    return "すでに処理された可能性があります。閉じて最新の明細を確認してください。";
  }
  return "精算結果を確認できません。同じ内容でもう一度試すか、閉じて明細を確認してください。";
}

export function SettlementDialog({
  charge,
  sentLabel,
  disabled,
  pending,
  onClose,
  onConfirm,
  finalFocus,
}: {
  charge: InsightCharge;
  sentLabel: string;
  disabled: boolean;
  pending: boolean;
  onClose: () => void;
  onConfirm: (command: SettlementCommand) => Promise<void>;
  finalFocus: () => HTMLElement | null;
}) {
  const name = useId();
  const [reason, setReason] = useState<SettlementCommand["reasonCode"]>();
  const [amount, setAmount] = useState("");
  const correcting = Boolean(charge.original);
  const { command, needsAmount, error } = settlementDraft(charge, reason, amount);
  const action = correcting ? "訂正" : "精算";
  const reference = correcting ? "訂正前の推定額" : "確保額";
  return (
    <AlertDialog
      open
      title={correcting ? "推定額を実費に訂正しますか？" : "送信結果が不明な費用を精算しますか？"}
      description={`${chargeLabel(charge)}。日本時間 ${sentLabel} 送信分。${reference}は${formatUsdMicros(charge.maxMicros)}です。`}
      confirmLabel={
        command
          ? `${formatUsdMicros(command.amountMicros)}${correcting ? "に訂正" : "で精算"}`
          : `${action}を確定`
      }
      pendingLabel={`${action}中`}
      confirmDisabled={disabled || !command}
      pending={pending}
      tone="primary"
      finalFocus={finalFocus}
      formatError={settlementError}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onConfirm={async () => {
        if (command && !disabled) await onConfirm(command);
      }}
    >
      <div className="grid min-w-0 gap-3">
        <ChoiceList
          name={name}
          legend="照合結果"
          layout="dialog"
          disabled={disabled}
          options={settlementChoices(correcting)}
          value={reason}
          onValueChange={setReason}
        />
        {needsAmount ? (
          <TextField
            autoComplete="off"
            inputMode="decimal"
            label="実費（米ドル）"
            description="0以上、小数点以下6桁以内で入力してください。"
            disabled={disabled}
            error={error}
            value={amount}
            onChange={(event) => setAmount(event.currentTarget.value)}
          />
        ) : null}
        <div className={cn(contentText.body, "grid gap-1 text-pretty tabular-nums")}>
          {command ? (
            <p>
              {formatInsightMonth(charge.month)}分を{bases[command.basis]}として
              {formatUsdMicros(command.amountMicros)}
              {correcting ? "に訂正" : "で精算"}します。
            </p>
          ) : null}
          <p>
            {correcting
              ? "訂正できるのは1回だけです。"
              : command?.basis === "maximum"
                ? "実費が判明した場合、1回だけ訂正できます。"
                : "実費または未着で確定すると、後から変更できません。"}
            AI考察は再送されません。
          </p>
        </div>
      </div>
    </AlertDialog>
  );
}
