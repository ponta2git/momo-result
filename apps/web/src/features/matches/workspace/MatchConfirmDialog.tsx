import { AlertTriangle } from "lucide-react";
import { useId, useState } from "react";

import type { MatchWorkspaceConfirmationDialogView } from "@/features/matches/workspace/matchWorkspacePanelViews";
import type {
  InsightChoice,
  InsightReservationPreview,
} from "@/features/matches/workspace/useInsightReservation";
import type { HeldEventResponse } from "@/shared/api/heldEvents";
import type { ReservationEstimate } from "@/shared/api/insightReservation";
import { formatMatchNoInEvent } from "@/shared/domain/matchLabels";
import { memberDisplayName, orderFixedMembers } from "@/shared/domain/members";
import { formatDateTimeLong } from "@/shared/lib/dateTime";
import { formatUsdMicros } from "@/shared/lib/formatUsdMicros";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { RankBadge } from "@/shared/matches/RankBadge";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { DataTable } from "@/shared/ui/data/DataTable";
import { FactList } from "@/shared/ui/data/FactList";
import { Dialog, DialogFooter } from "@/shared/ui/feedback/Dialog";
import { Notice } from "@/shared/ui/feedback/Notice";
import { CheckboxField } from "@/shared/ui/forms/CheckboxField";
import { contentText } from "@/shared/ui/typography";

type MatchConfirmSummaryProps = {
  gameTitleName?: string | undefined;
  heldEvent: HeldEventResponse | undefined;
  mapName?: string | undefined;
  seasonName?: string | undefined;
};

function ConfirmActionButtons({
  onCancel,
  pending,
  label,
}: {
  onCancel: () => void;
  pending: boolean;
  label: string;
}) {
  return (
    <DialogFooter>
      <Button variant="secondary" disabled={pending} onClick={onCancel} type="button">
        戻って修正
      </Button>
      <Button pending={pending} pendingLabel="確定中…" type="submit">
        {label}
      </Button>
    </DialogFooter>
  );
}

function InsightReservation({
  preview,
  gameTitleName,
  checked,
  pending,
  onChange,
}: {
  preview: InsightReservationPreview;
  gameTitleName: string | undefined;
  checked: boolean;
  pending: boolean;
  onChange: (checked: boolean) => void;
}) {
  const estimateId = useId();
  if (!preview) return null;
  if (preview === "loading" || preview === "failed") {
    return (
      <Notice presentation="bare" tone={preview === "failed" ? "warning" : "info"}>
        {preview === "loading"
          ? "考察の見積もりを取得しています。"
          : "考察の見積もりを取得できませんでした。"}
        予約せずに試合を確定できます。
      </Notice>
    );
  }
  const { pendingReservation, generating, targets, maxMicros } = preview;
  return (
    <section
      aria-label="次戦の考察の予約"
      className="grid min-w-0 gap-2 border-t border-border pt-4"
    >
      {generating ? (
        <Notice presentation="bare" tone="warning">
          前回の考察を生成中です。次の通常分析が公開されると未送信分は中止され、送信済み分の費用は残ります。
          {pendingReservation ? null : "今回の試合を含めるには新しい予約が必要です。"}
        </Notice>
      ) : null}
      {pendingReservation ? (
        <Notice presentation="bare" title="次戦の考察は予約済みです">
          通常分析の公開前に確定すれば、今回の試合も含めてまとめて1回だけ生成します。追加の予約は不要です。
        </Notice>
      ) : (
        <CheckboxField
          aria-describedby={estimateId}
          label="次戦の考察を予約する（任意）"
          description="予約しなくても試合の確定と通常分析は進みます。集計条件が変わらず試合が増えただけなら、前回の考察も読めます。"
          checked={checked}
          disabled={pending}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
      )}
      <div className="grid gap-1" id={estimateId}>
        <p className={cn(contentText.compactPrimary, "text-pretty tabular-nums")}>
          現在の見積もりは{gameTitleName}の全{targets / 4}条件 × 4人分（計{targets}件）で最大
          {formatUsdMicros(maxMicros)}
        </p>
        <p className={cn(contentText.supporting, "text-pretty")}>
          {pendingReservation ? null : "公開前に追加した試合も含めて、まとめて1回だけ生成します。"}
          公開までに条件が増えると見積額も増えます。さらに次の通常分析の公開には新たな予約が必要です。
        </p>
        <p className={cn(contentText.supporting, "text-pretty")}>
          予約時に費用はかかりません。次の通常分析が公開されると、プレーヤーの表示名と確定済みの戦績などをOpenAIに送信し、AIが考察を生成します。月間の共通予算が足りない場合は送信しません。
        </p>
      </div>
    </section>
  );
}

function confirmationAction(
  estimate: ReservationEstimate | undefined,
  checked: boolean,
): { choice: InsightChoice; label: string } {
  if (!estimate) return { choice: undefined, label: "試合を確定" };
  if (estimate.pendingReservation) return { choice: "skip", label: "試合を確定（予約済み）" };
  return checked
    ? { choice: "reserve", label: "試合を確定して予約" }
    : { choice: "skip", label: "予約せず試合を確定" };
}

function MatchConfirmSummary({
  gameTitleName,
  heldEvent,
  mapName,
  seasonName,
  values,
}: MatchConfirmSummaryProps & { values: MatchWorkspaceConfirmationDialogView["values"] }) {
  return (
    <FactList
      ariaLabel="確定する試合の開催条件"
      items={[
        {
          id: "held-event",
          label: "開催",
          value: heldEvent ? formatDateTimeLong(heldEvent.heldAt) : "未選択",
        },
        {
          id: "match-no",
          label: "試合番号",
          value: formatMatchNoInEvent(values.matchNoInEvent),
        },
        ...(values.playedAt
          ? [{ id: "played-at", label: "対戦日時", value: formatDateTimeLong(values.playedAt) }]
          : []),
        { id: "game-title", label: "作品", value: gameTitleName ?? "未選択" },
        { id: "season", label: "シーズン", value: seasonName ?? "未選択" },
        { id: "map", label: "マップ", value: mapName ?? "未選択" },
      ]}
      columns={2}
      layout="plain"
    />
  );
}

function PlayerLedger({ values }: { values: MatchWorkspaceConfirmationDialogView["values"] }) {
  return (
    <DataTable
      caption={{ content: "確定する4人分の結果" }}
      columns={[
        { key: "rank", header: "順位", renderCell: (player) => <RankBadge rank={player.rank} /> },
        {
          key: "member",
          header: "メンバー",
          rowHeader: true,
          renderCell: (player) => (
            <MemberSequenceLabel memberId={player.memberId}>
              {memberDisplayName(player.memberId)}
            </MemberSequenceLabel>
          ),
        },
        {
          key: "assets",
          header: "総資産（万円）",
          align: "right",
          tabular: true,
          renderCell: (player) => (
            <span className={contentText.compactPrimary}>
              {player.totalAssetsManYen.toLocaleString("ja-JP")}
            </span>
          ),
        },
        {
          key: "revenue",
          header: "収益（万円）",
          align: "right",
          tabular: true,
          renderCell: (player) => player.revenueManYen.toLocaleString("ja-JP"),
        },
      ]}
      density="compact"
      getRowKey={(player) => player.memberId}
      minWidth="29rem"
      rows={orderFixedMembers(values.players)}
    />
  );
}

/**
 * The dialog confirms the conditions and the four results. Of the OCR review it only carries the
 * one caution that can change the decision: readings still unconfirmed against the source image.
 */
function UnresolvedReadingsCaution({ unresolvedCount }: { unresolvedCount: number }) {
  if (unresolvedCount === 0) return null;
  return (
    <p className={cn(contentText.body, "flex gap-2 text-pretty")}>
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <span>
        未確認の読み取りが{unresolvedCount}
        件あります。このまま確定できますが、元画像との照合をおすすめします。
      </span>
    </p>
  );
}

export function MatchConfirmDialog({ view }: { view: MatchWorkspaceConfirmationDialogView }) {
  // Keep consent local to this opening and this estimate. It never becomes part of a draft.
  const [approved, setApproved] = useState<ReservationEstimate>();
  const estimate = typeof view.insight === "object" ? view.insight : undefined;
  const { choice, label } = confirmationAction(estimate, approved === estimate);
  return (
    <Dialog
      busy={view.pending}
      open
      title="この内容で確定しますか？"
      onOpenChange={(open) => {
        if (!open) {
          view.actions.onClose();
        }
      }}
    >
      <form action={() => view.actions.onConfirm(choice)} className="grid min-w-0 gap-6">
        <MatchConfirmSummary {...view.summary} values={view.values} />
        <PlayerLedger values={view.values} />
        {view.values.achievements?.length ? (
          <section aria-label="今回記録する実績" className="grid gap-2">
            <h3 className={contentText.heading}>今回記録する実績</h3>
            <ul className="grid gap-1">
              {view.values.achievements.map((entry) => (
                <li key={`${entry.achievementId}:${entry.memberId}`} className={contentText.body}>
                  {entry.achievementName}・{memberDisplayName(entry.memberId)}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {view.values.noteBody.trim().length > 0 ? (
          <section aria-labelledby="confirm-match-note-heading" className="grid gap-2">
            <h3 className={contentText.heading} id="confirm-match-note-heading">
              試合メモ
            </h3>
            <p className={cn(contentText.body, "break-words whitespace-pre-wrap")}>
              {view.values.noteBody}
            </p>
          </section>
        ) : null}
        <UnresolvedReadingsCaution unresolvedCount={view.review.unresolvedCount} />

        {view.feedback.validationMessage ? (
          <Notice presentation="nested" role="alert" tone="warning">
            {view.feedback.validationMessage}
          </Notice>
        ) : null}

        <InsightReservation
          preview={view.insight}
          gameTitleName={view.summary.gameTitleName}
          checked={choice === "reserve"}
          pending={view.pending}
          onChange={(checked) => setApproved(checked ? estimate : undefined)}
        />
        <ConfirmActionButtons
          pending={view.pending}
          onCancel={view.actions.onClose}
          label={label}
        />
      </form>
    </Dialog>
  );
}
