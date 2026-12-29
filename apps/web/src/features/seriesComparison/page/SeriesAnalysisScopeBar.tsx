import { RefreshCw, TriangleAlert } from "lucide-react";
import { useId, useRef, useState } from "react";

import type {
  SeriesComparisonAggregate,
  SeriesComparisonReviewV3,
  SeriesAnalysisOutlookSummary,
} from "@/shared/api/seriesAnalysis";
import { formatDateTimeLong } from "@/shared/lib/dateTime";
import { Button } from "@/shared/ui/actions/Button";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { SelectField } from "@/shared/ui/forms/SelectField";
import { contentText, fieldText } from "@/shared/ui/typography";

type SelectOption = { disabled?: boolean | undefined; label: string; value: string };
type SeriesAnalysisResourceSummary =
  | Pick<SeriesComparisonAggregate, "artifact" | "dataQuality" | "scope">
  | Pick<SeriesComparisonReviewV3, "artifact" | "scope">
  | SeriesAnalysisOutlookSummary;

export function SeriesAnalysisScopeBar({
  canRefresh,
  loading,
  mapOptions,
  mapValue,
  onMapChange,
  onRefresh,
  onSeasonChange,
  onSeriesChange,
  refreshing,
  response,
  scopeEmpty = false,
  seasonOptions,
  seasonValue,
  seriesOptions,
  seriesValue,
}: {
  canRefresh: boolean;
  loading: boolean;
  mapOptions: SelectOption[];
  mapValue: string;
  onMapChange: (value: string) => void;
  onRefresh: () => void;
  onSeasonChange: (value: string) => void;
  onSeriesChange: (value: string) => void;
  refreshing: boolean;
  response: SeriesAnalysisResourceSummary | undefined;
  scopeEmpty?: boolean;
  seasonOptions: SelectOption[];
  seasonValue: string;
  seriesOptions: Array<SelectOption & { summaryLabel?: string | undefined }>;
  seriesValue: string;
}) {
  const [open, setOpen] = useState(false);
  const scopeBar = useRef<HTMLElement>(null);
  const summaryId = useId();
  const quality = response && "dataQuality" in response ? response.dataQuality.summary : undefined;
  const referenceLabel =
    quality && quality.referenceCount > 0
      ? `参考値 ${quality.referenceCount}項目`
      : response && "qualityStatus" in response && response.qualityStatus === "reference"
        ? "総合成績は参考値"
        : null;
  const qualityAdvisories = [
    referenceLabel,
    quality && quality.noTargetCount > 0 ? `対象なし ${quality.noTargetCount}項目` : null,
  ]
    .filter(Boolean)
    .join("・");
  const mapLabel =
    mapOptions.find((option) => option.value === mapValue)?.label ?? "マップを確認中";
  const seasonLabel =
    seasonOptions.find((option) => option.value === seasonValue)?.label ?? "シーズンを確認中";
  const selectedSeries = seriesOptions.find((option) => option.value === seriesValue);

  return (
    <section
      ref={scopeBar}
      aria-describedby={summaryId}
      aria-label="比較条件"
      className="@container/analysis-scope grid min-w-0 gap-2"
      tabIndex={-1}
    >
      <Disclosure
        keepMounted
        ariaLabel="比較対象を変更"
        open={open}
        panelPadding="sm"
        summary={
          <span className="grid gap-1">
            <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1" id={summaryId}>
              <span className={fieldText.label}>
                {selectedSeries?.summaryLabel ?? selectedSeries?.label ?? "対象作品を選択"}
              </span>
              <span className={cn(contentText.supporting, "tabular-nums")}>
                {scopeEmpty
                  ? "0戦"
                  : response
                    ? `${response.scope.matchCount}戦`
                    : loading
                      ? "対戦数を確認中"
                      : "対戦数未取得"}
              </span>
              <span className={contentText.supporting}>
                {mapLabel}・{seasonLabel}
              </span>
              {!scopeEmpty && qualityAdvisories ? (
                <span className="inline-flex items-center gap-1 text-xs text-text-primary">
                  {referenceLabel ? (
                    <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0 text-warning" />
                  ) : null}
                  {qualityAdvisories}
                </span>
              ) : null}
            </span>
            <span className={contentText.supporting}>比較対象を変更</span>
          </span>
        }
        triggerVariant="supporting"
        onOpenChange={setOpen}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField
            label="対象作品"
            options={seriesOptions}
            value={seriesValue}
            onValueChange={(nextValue) => onSeriesChange(nextValue)}
          />
          <SelectField
            label="マップ"
            options={mapOptions}
            value={mapValue}
            onValueChange={(nextValue) => onMapChange(nextValue)}
          />
          <SelectField
            label="シーズン"
            options={seasonOptions}
            value={seasonValue}
            onValueChange={(nextValue) => onSeasonChange(nextValue)}
          />
        </div>
      </Disclosure>
      <div className="grid min-w-0 grid-cols-1 items-center justify-items-start gap-2 @sm/analysis-scope:flex @sm/analysis-scope:justify-between">
        <span className={cn(contentText.supporting, "tabular-nums")}>
          {scopeEmpty
            ? "対象試合なし"
            : response
              ? `最終更新 ${formatDateTimeLong(response.artifact.publishedAt)}`
              : loading
                ? "分析結果を読み込み中"
                : "分析結果は未取得です"}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {seasonValue ? (
            <Button
              size="sm"
              variant="quiet"
              onClick={() => {
                scopeBar.current?.focus({ preventScroll: true });
                onSeasonChange("");
              }}
            >
              全シーズンで見る
            </Button>
          ) : null}
          <Button
            disabled={!canRefresh}
            icon={<RefreshCw />}
            pending={refreshing}
            pendingLabel="表示を更新中"
            size="sm"
            variant="quiet"
            onClick={onRefresh}
          >
            表示を更新
          </Button>
        </div>
      </div>
    </section>
  );
}
