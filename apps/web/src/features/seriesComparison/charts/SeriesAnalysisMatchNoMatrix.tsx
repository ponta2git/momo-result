import {
  AnalysisMatrix,
  MatrixAxisHeader,
  MatrixCell,
  MatrixColumnHeader,
  MatrixRowHeader,
  MatrixUnavailableCell,
} from "@/features/seriesComparison/charts/SeriesAnalysisMatrix";
import {
  formatPercent,
  formatRank,
} from "@/features/seriesComparison/model/seriesAnalysisPresentation";
import {
  qualityAdvisoryLabel,
  SeriesAnalysisQualityAdvisory,
} from "@/features/seriesComparison/SeriesAnalysisQualityAdvisory";
import type { SeriesComparisonAggregate } from "@/shared/api/seriesAnalysis";
import { formatMatchNoInEvent } from "@/shared/domain/matchLabels";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import { cn } from "@/shared/ui/cn";
import { Disclosure } from "@/shared/ui/data/Collapsible";
import { contentText } from "@/shared/ui/typography";

type MatchNoEntry = SeriesComparisonAggregate["matchNoInEvent"]["entries"][number];

export function MatchNoInEventMatrix({
  entries,
  players,
}: {
  entries: MatchNoEntry[];
  players: SeriesComparisonAggregate["players"];
}) {
  const regularEntries = entries.filter((entry) => entry.category === "regular");
  const additionalEntries = entries.filter((entry) => entry.category === "additional");

  return (
    <div className="grid gap-4">
      <MatchNoMatrix
        ariaLabel="通常試合の開催内順別傾向"
        entries={regularEntries}
        players={players}
      />
      {additionalEntries.length > 0 ? (
        <Disclosure panelPadding="sm" summary="追加試合" triggerVariant="supporting">
          <MatchNoMatrix
            ariaLabel="追加試合の開催内順別傾向"
            entries={additionalEntries}
            players={players}
          />
        </Disclosure>
      ) : null}
    </div>
  );
}

function MatchNoMatrix({
  ariaLabel,
  entries,
  players,
}: {
  ariaLabel: string;
  entries: MatchNoEntry[];
  players: SeriesComparisonAggregate["players"];
}) {
  return (
    <AnalysisMatrix ariaLabel={ariaLabel} className="min-w-[42rem] table-fixed">
      <thead>
        <tr>
          <MatrixAxisHeader className="w-28" columnLabel="プレーヤー" rowLabel="試合順" />
          {players.map((player) => (
            <MatrixColumnHeader key={player.memberId}>
              <span className="flex justify-center">
                <MemberSequenceLabel memberId={player.memberId}>
                  {player.displayName}
                </MemberSequenceLabel>
              </span>
            </MatrixColumnHeader>
          ))}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <MatchNoRow entry={entry} players={players} key={entry.matchNoInEvent} />
        ))}
      </tbody>
    </AnalysisMatrix>
  );
}

function MatchNoRow({
  entry,
  players,
}: {
  entry: MatchNoEntry;
  players: SeriesComparisonAggregate["players"];
}) {
  return (
    <tr>
      <MatrixRowHeader className="py-3">
        {formatMatchNoInEvent(entry.matchNoInEvent)}
      </MatrixRowHeader>
      {players.map(({ memberId, displayName }) => {
        const player = entry.players.find((row) => row.memberId === memberId);
        if (!player || player.targetCount === 0) {
          return (
            <MatrixUnavailableCell
              label={`${displayName}、${formatMatchNoInEvent(entry.matchNoInEvent)}`}
              missing={!player}
              key={memberId}
            />
          );
        }
        const qualityAdvisory = qualityAdvisoryLabel(player.qualityStatus);
        const average = formatRank(player.averageRank);
        const podium = formatPercent(player.podiumRate);
        return (
          <MatrixCell
            aria-label={`${displayName}、${formatMatchNoInEvent(entry.matchNoInEvent)}、${player.targetCount}戦${qualityAdvisory ? `、${qualityAdvisory}` : ""}、平均${average}、入賞率${podium}`}
            className="rounded-xs border border-border bg-surface px-2 py-2 text-center"
            key={player.memberId}
          >
            <strong className={cn(contentText.compactPrimary, "tabular-nums")}>
              平均 {average}
            </strong>
            <p className={cn(contentText.supporting, "mt-0.5 tabular-nums")}>
              {player.targetCount}戦・入賞率 {podium}
            </p>
            {qualityAdvisory ? (
              <p className="mt-1">
                <SeriesAnalysisQualityAdvisory status={player.qualityStatus} />
              </p>
            ) : null}
          </MatrixCell>
        );
      })}
    </tr>
  );
}
