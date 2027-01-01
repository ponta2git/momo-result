import { orderFixedMembers } from "@/shared/domain/members";
import { MemberSequenceLabel } from "@/shared/matches/MemberSequenceLabel";
import type { PlayerAchievementScore } from "@/shared/seriesAnalysis/playerRadarPresentation";
import { playerAchievementScoreLabel } from "@/shared/seriesAnalysis/playerRadarPresentation";
import { cn } from "@/shared/ui/cn";
import { DataTable } from "@/shared/ui/data/DataTable";
import { contentText } from "@/shared/ui/typography";

export type AchievementScorePlayer = PlayerAchievementScore & {
  memberId: string;
  displayName: string;
};

export function AchievementScoreTable({ players }: { players: readonly AchievementScorePlayer[] }) {
  return (
    <DataTable
      caption={{ content: "実績達成の点数とポイント" }}
      stickyRowHeader
      columns={[
        {
          key: "member",
          header: "プレーヤー",
          rowHeader: true,
          renderCell: (player) => (
            <MemberSequenceLabel memberId={player.memberId}>
              <span className="whitespace-nowrap">{player.displayName}</span>
            </MemberSequenceLabel>
          ),
        },
        {
          key: "score",
          header: <span className="whitespace-nowrap">点数</span>,
          tabular: true,
          renderCell: (player) => (
            <span className={cn(contentText.compactPrimary, "whitespace-nowrap")}>
              {playerAchievementScoreLabel(player)}
            </span>
          ),
        },
        {
          key: "points",
          header: (
            <>
              <span className="inline-block">獲得／対象</span>
              <span className="inline-block">ポイント</span>
            </>
          ),
          tabular: true,
          renderCell: (player) => (
            <span className="whitespace-nowrap">
              {player.earnedPoints}／{player.totalPoints}
            </span>
          ),
        },
      ]}
      getRowKey={(player) => player.memberId}
      rows={orderFixedMembers(players)}
      density="compact"
    />
  );
}
