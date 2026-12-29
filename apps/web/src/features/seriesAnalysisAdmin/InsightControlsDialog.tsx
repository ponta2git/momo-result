import { Settings } from "lucide-react";
import { useState } from "react";

import { formatInsightCommandError } from "@/features/seriesAnalysisAdmin/insightAdminPresentation";
import type {
  SeriesInsightControls,
  SeriesInsightControlsRequest,
} from "@/shared/api/seriesInsightAdmin";
import { Button } from "@/shared/ui/actions/Button";
import { AlertDialog } from "@/shared/ui/feedback/Dialog";
import { Notice } from "@/shared/ui/feedback/Notice";
import { CheckboxField } from "@/shared/ui/forms/CheckboxField";

const switches = [
  [
    "ocrEnabled",
    "OCR確定時に予約を受け付ける",
    "試合を確定できる人が、次の通常分析の公開1回分の考察を予約できます。",
  ],
  [
    "manualEnabled",
    "管理画面で生成依頼を受け付ける",
    "運用担当と管理者が、選択した作品の考察の生成を依頼できます。",
  ],
  [
    "dispatchEnabled",
    "OpenAIへの送信を許可する",
    "受付済みの依頼でも、送信すると費用が発生します。停止すると生成中の未送信分を中止し、送信済みの分は精算します。",
  ],
  [
    "readingEnabled",
    "戦績比較に次戦の考察を表示する",
    "非表示にしても、受付と送信の設定は変わりません。",
  ],
] as const;

export function InsightControlsDialog({
  controls,
  gameTitleId,
  gameTitleName,
  supported,
  disabled,
  onSave,
}: {
  controls: SeriesInsightControls;
  gameTitleId: string;
  gameTitleName: string;
  supported: boolean;
  disabled: boolean;
  onSave: (request: SeriesInsightControlsRequest) => Promise<void>;
}) {
  const [draft, setDraft] = useState<SeriesInsightControls>();
  const stale = draft && draft.version !== controls.version;
  const changed = draft && switches.some(([key]) => controls[key] !== draft[key]);
  return (
    <AlertDialog
      title={`考察の設定（${gameTitleName}）`}
      description={
        supported
          ? "受付を止めても、受付済みの依頼は残ります。ただし、生成設定の版が変わると、旧版で受け付けた未開始の依頼は取り消されます。必要な分は改めて依頼してください。"
          : "現在は停止のみ可能です。すべてのチェックを外して保存し、設定を再開できる場合は必要な項目を選んでもう一度保存してください。"
      }
      open={Boolean(draft)}
      onOpenChange={(open) => setDraft(open ? controls : undefined)}
      confirmDisabled={disabled || !changed || stale}
      confirmLabel="設定を保存"
      pendingLabel="設定を保存中"
      tone="primary"
      trigger={
        <Button disabled={disabled} icon={<Settings />} size="sm" variant="secondary">
          受付・送信・表示の設定
        </Button>
      }
      formatError={formatInsightCommandError}
      onConfirm={async () => {
        if (!draft || disabled || stale || !changed) return;
        const { version, ...flags } = draft;
        await onSave({ gameTitleId, ...flags, ...(version ? { expectedVersion: version } : {}) });
      }}
    >
      {draft ? (
        <div className="grid min-w-0 gap-2">
          {switches.map(([key, label, description]) => (
            <CheckboxField
              key={key}
              checked={draft[key]}
              disabled={disabled || stale || (!supported && !controls[key])}
              description={description}
              label={label}
              onChange={(event) => setDraft({ ...draft, [key]: event.currentTarget.checked })}
            />
          ))}
          {stale ? (
            <Notice tone="warning">
              設定が更新されています。閉じて最新の設定を確認してください。
            </Notice>
          ) : null}
        </div>
      ) : null}
    </AlertDialog>
  );
}
