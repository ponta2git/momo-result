import { finiteNumber } from "@/features/seriesComparison/charts/dataViz/scales";
import {
  DataVizLegend,
  DataVizPointMark,
  createDataVizSeriesPresentationLookup,
} from "@/shared/seriesAnalysis/seriesPresentation";
import type { DataVizSeriesIdentity } from "@/shared/seriesAnalysis/seriesPresentation";
import { DataScrollArea } from "@/shared/ui/data/TableScrollArea";
import { contentText } from "@/shared/ui/typography";

export function DataVizQuadrantPlot({
  ariaLabel,
  cornerLabels,
  formatX = String,
  formatY = String,
  points,
  seriesIdentity,
  xAxisLabel,
  xMidpoint,
  yAxisLabel,
  yDomain,
  yMidpoint,
}: {
  ariaLabel: string;
  cornerLabels: { bottomLeft: string; bottomRight: string; topLeft: string; topRight: string };
  formatX?: ((value: number) => string) | undefined;
  formatY?: ((value: number) => string) | undefined;
  points: Array<{ label: string; seriesId: string; x: number | null; y: number | null }>;
  seriesIdentity: DataVizSeriesIdentity[];
  xAxisLabel: string;
  xMidpoint: number | null;
  yAxisLabel: string;
  yDomain: [number, number];
  yMidpoint: number | null;
}) {
  const width = 620;
  const height = 340;
  const padding = { bottom: 58, left: 66, right: 66, top: 24 };
  const plotted = points.filter(
    (point): point is { label: string; seriesId: string; x: number; y: number } =>
      finiteNumber(point.x) && finiteNumber(point.y),
  );
  const middleX = xMidpoint ?? 0;
  const middleY = yMidpoint ?? (yDomain[0] + yDomain[1]) / 2;
  const xDistances = plotted.map((point) => Math.abs(point.x - middleX));
  const xRadius = Math.max(0.01, ...xDistances);
  const minX = middleX - xRadius;
  const maxX = middleX + xRadius;
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const presentationForSeries = createDataVizSeriesPresentationLookup(
    seriesIdentity.map((identity) => identity.id),
  );
  const x = (value: number) => padding.left + ((value - minX) / (maxX - minX)) * chartWidth;
  const y = (value: number) =>
    padding.top + (1 - (value - yDomain[0]) / (yDomain[1] - yDomain[0])) * chartHeight;

  return (
    <figure className="grid max-w-full min-w-0 gap-2">
      <DataScrollArea label={ariaLabel} subject="グラフ">
        <svg
          aria-label={ariaLabel}
          className="block w-[620px] max-w-none min-w-[620px] rounded-sm bg-surface"
          role="img"
          style={{ aspectRatio: `${width} / ${height}` }}
          viewBox={`0 0 ${width} ${height}`}
        >
          <line
            stroke="var(--color-border-strong)"
            strokeDasharray="5 5"
            x1={x(middleX)}
            x2={x(middleX)}
            y1={padding.top}
            y2={height - padding.bottom}
          />
          <line
            stroke="var(--color-border-strong)"
            strokeDasharray="5 5"
            x1={padding.left}
            x2={width - padding.right}
            y1={y(middleY)}
            y2={y(middleY)}
          />
          <CornerLabel x={padding.left + 8} y={padding.top + 16}>
            {cornerLabels.topLeft}
          </CornerLabel>
          <CornerLabel anchor="end" x={width - padding.right - 8} y={padding.top + 16}>
            {cornerLabels.topRight}
          </CornerLabel>
          <CornerLabel x={padding.left + 8} y={height - padding.bottom - 10}>
            {cornerLabels.bottomLeft}
          </CornerLabel>
          <CornerLabel anchor="end" x={width - padding.right - 8} y={height - padding.bottom - 10}>
            {cornerLabels.bottomRight}
          </CornerLabel>
          {plotted.map((point) => (
            <DataVizPointMark
              cx={x(point.x)}
              cy={y(point.y)}
              key={point.seriesId}
              presentation={presentationForSeries(point.seriesId)}
              seriesId={point.seriesId}
              size={5}
            >
              <title>{point.label}</title>
            </DataVizPointMark>
          ))}
          <text
            fill="var(--color-text-secondary)"
            fontSize="12"
            textAnchor="middle"
            x={padding.left + chartWidth / 2}
            y={height - 10}
          >
            {xAxisLabel}
          </text>
          <text
            fill="var(--color-text-secondary)"
            fontSize="12"
            textAnchor="middle"
            transform={`rotate(-90 20 ${padding.top + chartHeight / 2})`}
            x="20"
            y={padding.top + chartHeight / 2}
          >
            {yAxisLabel}
          </text>
        </svg>
      </DataScrollArea>
      <p className={contentText.supporting}>
        破線は4人の中央値です。近い点は断定せず、同程度として読みます。
      </p>
      <DataVizLegend series={seriesIdentity} />
      <DataVizTable
        label={ariaLabel}
        minWidth="22rem"
        rows={seriesIdentity.map((identity) => ({
          ...identity,
          point: points.find((point) => point.seriesId === identity.id),
        }))}
        getRowKey={(row) => row.id}
        columns={[
          {
            key: "player",
            header: "プレーヤー",
            rowHeader: true,
            width: "6.5rem",
            renderCell: (row) => row.label,
          },
          {
            align: "right",
            key: "x",
            header: xAxisLabel,
            tabular: true,
            renderCell: (row) => (finiteNumber(row.point?.x) ? formatX(row.point.x) : "—"),
          },
          {
            align: "right",
            key: "y",
            header: yAxisLabel,
            tabular: true,
            renderCell: (row) => (finiteNumber(row.point?.y) ? formatY(row.point.y) : "—"),
          },
        ]}
      />
    </figure>
  );
}

function CornerLabel({
  anchor = "start",
  children,
  x,
  y,
}: {
  anchor?: "end" | "start";
  children: string;
  x: number;
  y: number;
}) {
  return (
    <text fill="var(--color-text-secondary)" fontSize="12" textAnchor={anchor} x={x} y={y}>
      {children}
    </text>
  );
}
import { DataVizTable } from "@/features/seriesComparison/charts/dataViz/DataVizTable";
