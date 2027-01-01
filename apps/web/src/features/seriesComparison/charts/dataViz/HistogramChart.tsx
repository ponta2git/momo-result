import { DataVizTable } from "@/features/seriesComparison/charts/dataViz/DataVizTable";
import { dataVizSeriesPresentation } from "@/shared/seriesAnalysis/seriesPresentation";
import type { DataVizSeriesIdentity } from "@/shared/seriesAnalysis/seriesPresentation";
import { contentText } from "@/shared/ui/typography";

export function DataVizHistogramChart({
  ariaLabel,
  bins,
  series,
  seriesIdentity,
}: {
  ariaLabel: string;
  bins: Array<{ id: number; label: string }>;
  series: Array<{ counts: number[]; id: string }>;
  seriesIdentity: DataVizSeriesIdentity[];
}) {
  const maximum = Math.max(1, ...series.flatMap((item) => item.counts));

  const countsById = new Map(series.map((item) => [item.id, item.counts]));
  return (
    <figure aria-label={ariaLabel} className="grid min-w-0 gap-2">
      <p className={contentText.supporting}>全員共通の金額帯・目盛り（0〜{maximum}戦）</p>
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        {seriesIdentity.map((identity) => (
          <SingleHistogram
            bins={bins}
            color={dataVizSeriesPresentation(identity.id).color}
            maximum={maximum}
            counts={countsById.get(identity.id) ?? []}
            identity={identity}
            key={identity.id}
          />
        ))}
      </div>
      <DataVizTable
        label={ariaLabel}
        minWidth={seriesIdentity.length > 2 ? "36rem" : "24rem"}
        rows={bins.map((bin, index) => ({ ...bin, index }))}
        getRowKey={(bin) => String(bin.id)}
        columns={[
          {
            key: "bin",
            header: "金額帯",
            rowHeader: true,
            width: "clamp(7.5rem, 25vw, 12rem)",
            renderCell: (bin) => bin.label,
          },
          ...seriesIdentity.map((identity) => ({
            align: "right" as const,
            key: identity.id,
            header: identity.label,
            tabular: true,
            renderCell: (bin: { index: number }) => {
              const count = countsById.get(identity.id)?.[bin.index];
              return count === undefined ? "—" : `${count}戦`;
            },
          })),
        ]}
      />
    </figure>
  );
}

function SingleHistogram({
  bins,
  color,
  maximum,
  counts,
  identity,
}: {
  bins: Array<{ id: number; label: string }>;
  color: string;
  maximum: number;
  counts: number[];
  identity: DataVizSeriesIdentity;
}) {
  return (
    <div className="grid min-w-0 content-start gap-2">
      <h4 className="flex min-w-0 items-center gap-2 text-sm font-plain">
        <span
          aria-hidden="true"
          className="size-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: color }}
        />
        <span className="min-w-0 break-words">{identity.label}</span>
      </h4>
      <dl
        aria-label={`${identity.label}の分布`}
        className="grid items-center gap-x-2 gap-y-1 text-xs tabular-nums"
        style={{
          gridTemplateColumns: `minmax(0,1.25fr) minmax(0,1fr) calc(${String(maximum).length}ch + 1em)`,
        }}
      >
        {bins.map((bin, index) => {
          const count = counts[index];
          const [from, to] = bin.label.split("〜");
          return (
            <div className="col-span-full grid min-h-6 grid-cols-subgrid items-center" key={bin.id}>
              <dt className="text-text-secondary">
                {to ? (
                  <>
                    <span className="inline-block max-w-full">{from}〜</span>
                    <span className="inline-block max-w-full">{to}</span>
                  </>
                ) : (
                  bin.label
                )}
              </dt>
              <dd className="col-span-2 grid grid-cols-subgrid items-center">
                <span aria-hidden="true" className="h-3 rounded-xs bg-surface-subtle">
                  {count !== undefined && (
                    <span
                      className="block h-full rounded-xs"
                      style={{ backgroundColor: color, width: `${(count / maximum) * 100}%` }}
                    />
                  )}
                </span>
                <span className="text-right whitespace-nowrap text-text-primary">
                  {count === undefined ? "—" : `${count}戦`}
                </span>
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
