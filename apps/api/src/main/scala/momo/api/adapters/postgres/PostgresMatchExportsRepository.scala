package momo.api.adapters.postgres

import java.util.UUID

import scala.reflect.ClassTag

import cats.effect.MonadCancelThrow
import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.util.fragments

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.ids.*
import momo.api.domain.{FourPlayers, MatchExportContext, MatchExportRow}
import momo.api.repositories.{MatchExportsAlg, MatchExportsRepository}

private[api] object PostgresMatchExports extends PostgresMatchesReadSupport:
  private final case class ExportMatchRow(id: MatchId, context: MatchExportContext)

  def alg(using ids: PostgresIdentities): MatchExportsAlg[ConnectionIO] =
    new MatchExportsAlg[ConnectionIO]:
      override def project(
          selection: MatchExportsRepository.Selection
      ): ConnectionIO[List[MatchExportRow]] =
        val conditions = List(
          selection.heldEventId.map(id =>
            fr"held_event_id = ${ids.lookup(Entity.HeldEvents, id.value)}"
          ),
          selection.seasonMasterId.map(id =>
            fr"season_master_id = ${ids.lookup(Entity.SeasonMasters, id.value)}"
          ),
          selection.matchId.map(id => fr"id = ${ids.lookup(Entity.Matches, id.value)}"),
        ).flatten
        val where = fragments.whereAndOpt(conditions)
        val selectedIds = fr"SELECT id FROM matches" ++ where ++
          fr"""ORDER BY played_at DESC, created_at DESC, ${ids.wireId(
              "matches"
            )} COLLATE "C" DESC LIMIT ${selection.limit}"""
        val nameLimit = PostgresReadBudget.NameCodePoints
        // Member display names are already bounded by the schema's varchar(32).
        val validNames = (fr"""
        SELECT NOT EXISTS (
          SELECT 1 FROM matches m
          JOIN season_masters season ON season.id = m.season_master_id
          JOIN map_masters map ON map.id = m.map_master_id
          WHERE m.id IN (
      """ ++ selectedIds ++ fr""") AND (
            char_length(season.name) > $nameLimit OR char_length(map.name) > $nameLimit
          )
        )
      """).query[Boolean].unique
        // Select the bounded export first, then rank full histories only for its titles. Ranking
        // selected rows alone would reset season/title numbers when exporting a single match.
        val select =
          fr"""
        WITH selected_matches AS MATERIALIZED (
          SELECT id, game_title_id
          FROM matches
      """ ++ where ++ fr"""
          ORDER BY played_at DESC, created_at DESC, ${ids.wireId("matches")} COLLATE "C" DESC
          LIMIT ${selection.limit}
        ), ranked_matches AS (
          SELECT
            id, ${ids.wireId("matches")} AS wire_id,
            held_event_id, ${ids.retainedColumn("matches", "held_event_id")} AS sort_held_event_id,
            match_no_in_event,
            season_master_id,
            owner_member_id,
            map_master_id,
            played_at,
            CAST(ROW_NUMBER() OVER (
              PARTITION BY season_master_id
              ORDER BY
                date_trunc('milliseconds', played_at),
                ${ids.retainedColumn("matches", "held_event_id")} COLLATE "C",
                match_no_in_event,
                ${ids.wireId("matches")} COLLATE "C"
            ) AS integer) AS season_sequence,
            CAST(ROW_NUMBER() OVER (
              PARTITION BY game_title_id
              ORDER BY
                date_trunc('milliseconds', played_at),
                ${ids.retainedColumn("matches", "held_event_id")} COLLATE "C",
                match_no_in_event,
                ${ids.wireId("matches")} COLLATE "C"
            ) AS integer) AS game_title_sequence
          FROM matches
          WHERE game_title_id IN (SELECT game_title_id FROM selected_matches)
        )
        SELECT
          r.id,
          r.wire_id,
          s.name,
          r.season_sequence,
          owner.display_name,
          map.name,
          r.played_at,
          r.game_title_sequence
        FROM ranked_matches r
        JOIN season_masters s ON s.id = r.season_master_id
        JOIN map_masters map ON map.id = r.map_master_id
        JOIN members owner ON owner.id = r.owner_member_id
        WHERE r.id IN (SELECT id FROM selected_matches)
        ORDER BY
          date_trunc('milliseconds', r.played_at),
          r.sort_held_event_id COLLATE "C",
          r.match_no_in_event,
          r.wire_id COLLATE "C"
      """

        for
          // The ranked parent selection and batched children must describe the same match revision.
          _ <- sql"SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY".update.run
          _ <- PostgresReadBudget.ensureText(validNames, "Match export")
          selected <- ids match
            case PostgresIdentities.Legacy => readSelectedMatches[String](select)
            case PostgresIdentities.Canonical => readSelectedMatches[UUID](select)
          (rows, storedIds) = selected
          playersByMatch <- loadPlayersBatch(rows.map(_.id), storedIds)
          memberIds =
            playersByMatch.valuesIterator.flatMap(_.toList.map(_.memberId.value)).toSet.toList
          names <- if memberIds.isEmpty then Map.empty[MemberId, String].pure[ConnectionIO]
          else
            sql"SELECT ${ids.wireId("members")}, display_name FROM members WHERE id = ANY(${ids.lookupArray(Entity.Members, memberIds)})"
              .query[(MemberId, String)].to[List].map(_.toMap)
          projected <- rows.traverse(row =>
            toProjection(row, playersByMatch.get(row.id), names)
          ).liftTo[ConnectionIO]
        yield projected.flatten

  private def readSelectedMatches[Id: Get: ClassTag](select: Fragment)(using Put[Array[Id]])
      : ConnectionIO[(List[ExportMatchRow], Fragment)] =
    select.query[(Id, ExportMatchRow)].to[List].map { selected =>
      // Keep wire IDs for ordering and assembly; filter both child queries by the actual primary keys.
      val (storedIds, matches) = selected.unzip
      matches -> fr"${storedIds.toArray}"
    }

  private def toProjection(
      row: ExportMatchRow,
      players: Option[FourPlayers],
      names: Map[MemberId, String],
  ): Either[PostgresDataIntegrityException, List[MatchExportRow]] =
    players.toRight(PostgresDataIntegrityException
      .inconsistentRow("matches", row.id.value, "export projection has no player rows"))
      .flatMap(_.byPlayOrder.traverse(player =>
        names.get(player.memberId)
          .toRight(PostgresDataIntegrityException.inconsistentRow(
            "members",
            player.memberId.value,
            "export name is missing"
          ))
          .map(name => row.context.row(player, name))
      ))

end PostgresMatchExports

final class PostgresMatchExportsRepository[F[_]: MonadCancelThrow](
    transactor: Transactor[F],
    identities: PostgresIdentities = PostgresIdentities.Legacy
) extends MatchExportsRepository[F]:
  private given PostgresIdentities = identities
  private val delegate = MatchExportsRepository
    .fromAlg(PostgresMatchExports.alg, transactor.trans)

  export delegate.*

end PostgresMatchExportsRepository
