import { DataVizTable } from "@/features/seriesComparison/charts/dataViz/DataVizTable";
import {
  axisTicks,
  finiteNumber,
  indexTicks,
  niceCeil,
} from "@/features/seriesComparison/charts/dataViz/scales";
import { useChartWidth } from "@/features/seriesComparison/charts/dataViz/useChartWidth";
import {
  DataVizLegend,
  DataVizPointMark,
  createDataVizSeriesPresentationLookup,
} from "@/shared/seriesAnalysis/seriesPresentation";
import type { DataVizSeriesIdentity } from "@/shared/seriesAnalysis/seriesPresentation";
import { DataScrollArea } from "@/shared/ui/data/TableScrollArea";

export type DataVizLineSeries = {
  id: string;
  points: Array<{ index: number; itemId: string; value: number }>;
};

const emptyFocusItemIds: readonly string[] = [];

export function DataVizLineChart({
  ariaLabel,
  domain,
  focusItemIds = emptyFocusItemIds,
  formatIndex = String,
  formatValue,
  lowValueAtTop = false,
  minimumYStep = 1,
  series,
  seriesIdentity,
  xAxisLabel = "試合",
  yAxisLabel,
  yTicks,
}: {
  ariaLabel: string;
  domain?: [number, number] | undefined;
  focusItemIds?: readonly string[];
  formatIndex?: ((value: number) => string) | undefined;
  formatValue: (value: number) => string;
  lowValueAtTop?: boolean;
  minimumYStep?: number;
  series: DataVizLineSeries[];
  seriesIdentity: DataVizSeriesIdentity[];
  xAxisLabel?: string;
  yAxisLabel: string;
  yTicks?: number[] | undefined;
}) {
  const { containerRef, width } = useChartWidth(760, 980);
  const height = 320;
  const padding = { bottom: 48, left: 76, right: 24, top: 28 };
  const plottedSeries = series.map((item) => ({
    ...item,
    points: item.points.filter((point) => finiteNumber(point.index) && finiteNumber(point.value)),
  }));
  const values = plottedSeries.flatMap((item) => item.points.map((point) => point.value));
  const allIndexes = plottedSeries.flatMap((item) => item.points.map((point) => point.index));
  const maxIndex = Math.max(1, ...allIndexes);
  const minValue = domain?.[0] ?? Math.min(0, ...values);
  const observedMaximum = values.length === 0 ? minValue + 1 : Math.max(...values);
  const maxValue =
    domain?.[1] ?? niceCeil(Math.max(minValue + minimumYStep, observedMaximum), minimumYStep);
  const ySpan = Math.max(minimumYStep, maxValue - minValue);
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const nameById = new Map(seriesIdentity.map((item) => [item.id, item.label]));
  const focusItemIdSet = new Set(focusItemIds);
  const presentationForSeries = createDataVizSeriesPresentationLookup(
    series.map((item) => item.id),
  );
  const x = (index: number) =>
    padding.left + ((index - 1) / Math.max(1, maxIndex - 1)) * chartWidth;
  const y = (value: number) => {
    const ratio = (value - minValue) / ySpan;
    return padding.top + (lowValueAtTop ? ratio : 1 - ratio) * chartHeight;
  };
  const ticks = yTicks ?? axisTicks(minValue, maxValue, minimumYStep);
  const focusedPoint = plottedSeries
    .flatMap((item) => item.points)
    .find((point) => focusItemIdSet.has(point.itemId));

  return (
    <figure className="grid max-w-full min-w-0 gap-2" ref={containerRef}>
      <DataScrollArea label={ariaLabel} subject="グラフ">
        <svg
          aria-label={ariaLabel}
          className="block max-w-none rounded-sm bg-surface"
          height={height}
          role="img"
          viewBox={`0 0 ${width} ${height}`}
          width={width}
        >
          <line
            stroke="var(--color-border-strong)"
            x1={padding.left}
            x2={width - padding.right}
            y1={height - padding.bottom}
            y2={height - padding.bottom}
          />
          <line
            stroke="var(--color-border)"
            x1={padding.left}
            x2={padding.left}
            y1={padding.top}
            y2={height - padding.bottom}
          />
          {focusedPoint ? (
            <g aria-label={`${formatIndex(focusedPoint.index)}を選択中`}>
              <rect
                fill="var(--color-action)"
                fillOpacity="0.08"
                height={chartHeight}
                width="14"
                x={x(focusedPoint.index) - 7}
                y={padding.top}
              />
              <line
                stroke="var(--color-action)"
                strokeDasharray="3 3"
                strokeWidth="1.8"
                x1={x(focusedPoint.index)}
                x2={x(focusedPoint.index)}
                y1={padding.top}
                y2={height - padding.bottom}
              />
              <text
                fill="var(--color-action)"
                fontSize="12"
                className="font-plain"
                textAnchor="middle"
                x={x(focusedPoint.index)}
                y="18"
              >
                この試合
              </text>
            </g>
          ) : null}
          {ticks.map((value) => (
            <g key={value}>
              <line
                stroke="var(--color-border)"
                strokeDasharray="4 4"
                x1={padding.left}
                x2={width - padding.right}
                y1={y(value)}
                y2={y(value)}
              />
              <text
                fill="var(--color-text-secondary)"
                fontSize="12"
                textAnchor="end"
                x={padding.left - 8}
                y={y(value) + 4}
              >
                {formatValue(value)}
              </text>
            </g>
          ))}
          {indexTicks(maxIndex, 6).map((value) => (
            <text
              fill="var(--color-text-secondary)"
              fontSize="12"
              key={value}
              textAnchor={value === 1 ? "start" : value === maxIndex ? "end" : "middle"}
              x={x(value)}
              y={height - padding.bottom + 20}
            >
              {formatIndex(value)}
            </text>
          ))}
          {plottedSeries.map((item) => {
            const presentation = presentationForSeries(item.id);
            const path = item.points
              .map(
                (point, index) => `${index === 0 ? "M" : "L"} ${x(point.index)} ${y(point.value)}`,
              )
              .join(" ");
            return (
              <g key={item.id}>
                <title>{nameById.get(item.id) ?? item.id}</title>
                <path
                  data-series-id={item.id}
                  d={path}
                  fill="none"
                  stroke={presentation.color}
                  strokeDasharray={presentation.dash}
                  strokeLinecap="round"
                  strokeWidth="1.8"
                />
                {item.points.length <= 32
                  ? item.points.map((point) => {
                      const focused = focusItemIdSet.has(point.itemId);
                      return (
                        <DataVizPointMark
                          cx={x(point.index)}
                          cy={y(point.value)}
                          key={point.itemId}
                          outlined={focused}
                          presentation={presentation}
                          seriesId={item.id}
                          size={focused ? 4 : 2.5}
                        />
                      );
                    })
                  : item.points
                      .filter((point) => focusItemIdSet.has(point.itemId))
                      .map((point) => (
                        <DataVizPointMark
                          cx={x(point.index)}
                          cy={y(point.value)}
                          key={point.itemId}
                          outlined
                          presentation={presentation}
                          seriesId={item.id}
                          size={4}
                        />
                      ))}
              </g>
            );
          })}
          <text
            fill="var(--color-text-secondary)"
            fontSize="12"
            textAnchor="middle"
            x={padding.left + chartWidth / 2}
            y={height - 6}
          >
            {xAxisLabel}
          </text>
          <text
            fill="var(--color-text-secondary)"
            fontSize="12"
            textAnchor="middle"
            transform={`rotate(-90 18 ${padding.top + chartHeight / 2})`}
            x="18"
            y={padding.top + chartHeight / 2}
          >
            {yAxisLabel}
          </text>
        </svg>
      </DataScrollArea>
      <DataVizLegend series={seriesIdentity} variant="line" />
      <LineValues
        focusItemIds={focusItemIdSet}
        formatIndex={formatIndex}
        formatValue={formatValue}
        label={ariaLabel}
        series={plottedSeries}
        seriesIdentity={seriesIdentity}
        xAxisLabel={xAxisLabel}
      />
    </figure>
  );
}

function LineValues({
  focusItemIds,
  formatIndex,
  formatValue,
  label,
  series,
  seriesIdentity,
  xAxisLabel,
}: {
  focusItemIds: ReadonlySet<string>;
  formatIndex: (value: number) => string;
  formatValue: (value: number) => string;
  label: string;
  series: DataVizLineSeries[];
  seriesIdentity: DataVizSeriesIdentity[];
  xAxisLabel: string;
}) {
  const byIndex = new Map<number, Map<string, DataVizLineSeries["points"][number]>>();
  for (const entry of series) {
    for (const point of entry.points) {
      const row = byIndex.get(point.index) ?? new Map();
      row.set(entry.id, point);
      byIndex.set(point.index, row);
    }
  }
  return (
    <DataVizTable
      label={label}
      minWidth={
        seriesIdentity.length > 2 ? "36rem" : seriesIdentity.length === 2 ? "24rem" : "100%"
      }
      rows={[...byIndex].toSorted(([first], [second]) => first - second)}
      getRowKey={([index]) => String(index)}
      columns={[
        {
          key: "index",
          header: xAxisLabel,
          width: "6rem",
          rowHeader: true,
          renderCell: ([index, points]) => (
            <>
              {formatIndex(index)}
              {[...points.values()].some((point) => focusItemIds.has(point.itemId))
                ? "（この試合）"
                : ""}
            </>
          ),
        },
        ...seriesIdentity.map((identity) => ({
          align: "right" as const,
          key: identity.id,
          header: identity.label,
          tabular: true,
          renderCell: ([, points]: [number, Map<string, DataVizLineSeries["points"][number]>]) => {
            const point = points.get(identity.id);
            return point ? formatValue(point.value) : "—";
          },
        })),
      ]}
    />
  );
}
