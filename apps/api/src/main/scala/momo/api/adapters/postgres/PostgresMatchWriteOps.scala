package momo.api.adapters.postgres

import java.time.Instant
import java.util.UUID

import cats.syntax.all.*
import org.postgresql.util.PSQLException
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.postgres.sqlstate
import org.typelevel.doobie.util.update.Update

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.ids.*
import momo.api.domain.{IncidentKind, MatchRecord}
import momo.api.errors.{AppError, AppException}

/** Writes match headers, players and incidents within the caller's transaction. */
object PostgresMatchWriteOps:

  private def matchNumberConflict(record: MatchRecord): PartialFunction[Throwable, Throwable] =
    case error: PSQLException
        if error.getSQLState == sqlstate.class23.UNIQUE_VIOLATION.value &&
          Option(error.getServerErrorMessage).exists(_.getConstraint ==
            "matches_event_match_no_unique") =>
      new AppException(AppError.Conflict(
        s"matchNoInEvent ${record.matchNoInEvent.value.toString} already exists for held event ${record.heldEventId.value}."
      ))

  private final case class HeaderReferences[A](
      heldEvent: A,
      heldEventLegacy: Option[String],
      gameTitle: A,
      season: A,
      owner: A,
      mapId: A,
      assetsDraft: Option[String],
      revenueDraft: Option[String],
      incidentsDraft: Option[String],
  )

  private def legacyHeader(record: MatchRecord): HeaderReferences[String] = HeaderReferences(
    record.heldEventId.value,
    Some(record.heldEventId.value),
    record.gameTitleId.value,
    record.seasonMasterId.value,
    record.ownerMemberId.value,
    record.mapMasterId.value,
    record.totalAssetsDraftId.map(_.value),
    record.revenueDraftId.map(_.value),
    record.incidentLogDraftId.map(_.value),
  )

  private def selectHeader(record: MatchRecord, extraColumns: Fragment): Fragment =
    val ids = PostgresIdentities.Canonical
    def ocrDraft(raw: Option[OcrDraftId]): Fragment = raw match
      case None => fr"NULL::text"
      case Some(value) => ids.normalizedValue(Entity.OcrDrafts, value.value)

    fr"""
      SELECT held.id, held.legacy_id,
             ${ids.lookup(Entity.GameTitles, record.gameTitleId.value)},
             ${ids.lookup(Entity.SeasonMasters, record.seasonMasterId.value)},
             ${ids.lookup(Entity.Members, record.ownerMemberId.value)},
             ${ids.lookup(Entity.MapMasters, record.mapMasterId.value)},
             ${ocrDraft(record.totalAssetsDraftId)}, ${ocrDraft(record.revenueDraftId)},
             ${ocrDraft(record.incidentLogDraftId)} $extraColumns
      FROM (SELECT ${ids.lookup(Entity.HeldEvents, record.heldEventId.value)} AS id) requested
      LEFT JOIN held_events held ON held.id = requested.id
    """

  private def required(entity: Entity, raw: String, id: Option[UUID]): Either[AppException, UUID] =
    id.toRight(new AppException(AppError.NotFound(entity.table, raw)))

  private def checkedHeader(record: MatchRecord, row: HeaderReferences[Option[UUID]]) =
    for
      held <- required(Entity.HeldEvents, record.heldEventId.value, row.heldEvent)
      title <- required(Entity.GameTitles, record.gameTitleId.value, row.gameTitle)
      season <- required(Entity.SeasonMasters, record.seasonMasterId.value, row.season)
      owner <- required(Entity.Members, record.ownerMemberId.value, row.owner)
      mapId <- required(Entity.MapMasters, record.mapMasterId.value, row.mapId)
    yield row.copy(
      heldEvent = held,
      gameTitle = title,
      season = season,
      owner = owner,
      mapId = mapId
    )

  def insertMatchCascade(record: MatchRecord, updatedAt: Instant)(using
      ids: PostgresIdentities): ConnectionIO[Unit] =
    val creator = record.createdByAccountId.value
    val member = record.createdByMemberId.map(_.value)
    val author = record.note.updatedByAccountId.map(_.value)
    for
      newId <- ids.newId(record.id.value)
      _ <- ids match
        case PostgresIdentities.Legacy =>
          insertHeader(record, updatedAt, newId, legacyHeader(record), creator, member, author)
        case PostgresIdentities.Canonical =>
          val columns =
            fr""", ${ids.lookup(Entity.Accounts, creator)}, ${ids.lookup(Entity.Members, member)},
            ${ids.lookup(Entity.Accounts, author)}"""
          selectHeader(record, columns)
            .query[(HeaderReferences[Option[UUID]], Option[UUID], Option[UUID], Option[UUID])]
            .unique.flatMap { case (row, accountId, memberId, authorId) =>
              (for
                header <- checkedHeader(record, row)
                account <- required(Entity.Accounts, creator, accountId)
                creatorMember <- member.traverse(required(Entity.Members, _, memberId))
                noteAuthor <- author.traverse(required(Entity.Accounts, _, authorId))
              yield (header, account, creatorMember, noteAuthor)).liftTo[ConnectionIO]
                .flatMap((header, account, creatorMember, noteAuthor) =>
                  insertHeader(record, updatedAt, newId, header, account, creatorMember, noteAuthor)
                )
            }
      _ <- insertMatchChildren(record)
    yield ()

  private def insertHeader[Id: Put](
      record: MatchRecord,
      updatedAt: Instant,
      newId: Fragment,
      refs: HeaderReferences[Id],
      creator: Id,
      creatorMember: Option[Id],
      noteAuthor: Option[Id],
  )(using ids: PostgresIdentities): ConnectionIO[Unit] =
    sql"""
      INSERT INTO matches (
        ${ids.idColumns}, held_event_id ${ids.legacyColumn("held_event_id")}, match_no_in_event,
        game_title_id, layout_family, season_master_id,
        owner_member_id, map_master_id, played_at,
        total_assets_draft_id, revenue_draft_id, incident_log_draft_id,
        created_by_account_id, created_by_member_id, created_at, updated_at,
        note_body, note_version, note_updated_by_account_id, note_updated_at
      ) VALUES (
        $newId, ${refs.heldEvent} ${ids.legacyValue(
        refs.heldEventLegacy
      )}, ${record.matchNoInEvent},
        ${refs.gameTitle}, ${record.layoutFamily}, ${refs.season},
        ${refs.owner}, ${refs.mapId}, ${record.playedAt},
        ${refs.assetsDraft}, ${refs.revenueDraft}, ${refs.incidentsDraft},
        $creator, $creatorMember, ${record.createdAt}, $updatedAt,
        ${record.note.body.map(_.value)}, ${record.note.version.value},
        $noteAuthor, ${record.note.updatedAt}
      )
    """.update.run.adaptError(matchNumberConflict(record)).void

  def updateHeader(record: MatchRecord, updatedAt: Instant)(using
      ids: PostgresIdentities): ConnectionIO[Int] =
    def write[Id: Put](refs: HeaderReferences[Id]): ConnectionIO[Int] =
      sql"""
        UPDATE matches
        SET held_event_id = ${refs.heldEvent} ${ids.legacySet(
          "held_event_id",
          fr"${refs.heldEventLegacy}"
        )},
            match_no_in_event = ${record.matchNoInEvent},
            game_title_id = ${refs.gameTitle}, layout_family = ${record.layoutFamily},
            season_master_id = ${refs.season}, owner_member_id = ${refs.owner}, map_master_id = ${refs.mapId},
            played_at = ${record.playedAt}, total_assets_draft_id = ${refs.assetsDraft},
            revenue_draft_id = ${refs.revenueDraft}, incident_log_draft_id = ${refs.incidentsDraft},
            analysis_revision = analysis_revision + 1, updated_at = $updatedAt
        WHERE id = ${ids.lookup(Entity.Matches, record.id.value)}
      """.update.run.adaptError(matchNumberConflict(record))
    ids match
      case PostgresIdentities.Legacy => write(legacyHeader(record))
      case PostgresIdentities.Canonical =>
        selectHeader(record, Fragment.empty).query[HeaderReferences[Option[UUID]]].unique
          .flatMap(row => checkedHeader(record, row).liftTo[ConnectionIO]).flatMap(write(_))

  def replaceMatchChildren(record: MatchRecord)(using ids: PostgresIdentities): ConnectionIO[Unit] =
    sql"DELETE FROM match_incidents WHERE match_id = ${ids.lookup(Entity.Matches, record.id.value)}".update.run *>
      sql"DELETE FROM match_players WHERE match_id = ${ids.lookup(Entity.Matches, record.id.value)}".update.run *>
      insertMatchChildren(record)

  private def insertMatchChildren(record: MatchRecord)(using
      ids: PostgresIdentities): ConnectionIO[Unit] =
    IncidentKindMapping.masterIds.flatMap(incidentIds => insertMatchChildren(record, incidentIds))

  private def insertMatchChildren(
      record: MatchRecord,
      incidentIds: Map[IncidentKind, IncidentMasterId],
  )(using ids: PostgresIdentities): ConnectionIO[Unit] = ids match
    case PostgresIdentities.Legacy => insertLegacyChildren(record, incidentIds)
    case PostgresIdentities.Canonical =>
      for
        matches <- ids.requireUuidReferences(Entity.Matches, List(record.id.value))
        members <-
          ids.requireUuidReferences(Entity.Members, record.players.toList.map(_.memberId.value))
        incidents <-
          ids.requireUuidReferences(Entity.IncidentMasters, incidentIds.values.toList.map(_.value))
        matchId = matches(record.id.value)
        playerRows = record.players.toList.map { player =>
          (
            matchId,
            members(player.memberId.value),
            player.playOrder.value,
            player.rank.value,
            player.totalAssetsManYen.value,
            player.revenueManYen.value,
            record.createdAt
          )
        }
        _ <- Update[(UUID, UUID, Int, Int, Int, Int, Instant)]("""INSERT INTO match_players
          (match_id, member_id, play_order, rank, total_assets_man_yen, revenue_man_yen, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)""").updateMany(playerRows)
        incidentRows = record.players.toList.flatMap { player =>
          player.incidents.entriesByKind.map { case (kind, count) =>
            (
              matchId,
              members(player.memberId.value),
              incidents(incidentIds(kind).value),
              count.value,
              record.createdAt
            )
          }
        }
        _ <- Update[(UUID, UUID, UUID, Int, Instant)]("""INSERT INTO match_incidents
          (match_id, member_id, incident_master_id, count, created_at)
          VALUES (?, ?, ?, ?, ?)""").updateMany(incidentRows)
      yield ()

  private def insertLegacyChildren(
      record: MatchRecord,
      incidentIds: Map[IncidentKind, IncidentMasterId],
  ): ConnectionIO[Unit] =
    val playerRows: List[(MatchId, MemberId, Int, Int, Int, Int, Instant)] = record.players.toList
      .map { p =>
        (
          record.id,
          p.memberId,
          p.playOrder.value,
          p.rank.value,
          p.totalAssetsManYen.value,
          p.revenueManYen.value,
          record.createdAt,
        )
      }
    val insertPlayers =
      Update[(MatchId, MemberId, Int, Int, Int, Int, Instant)]("""INSERT INTO match_players
         (match_id, member_id, play_order, rank, total_assets_man_yen, revenue_man_yen, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)""").updateMany(playerRows)

    val incidentRows: List[(MatchId, MemberId, IncidentMasterId, Int, Instant)] = record.players
      .toList.flatMap { p =>
        p.incidents.entriesByKind.map { case (kind, count) =>
          (record.id, p.memberId, incidentIds(kind), count.value, record.createdAt)
        }
      }
    val insertIncidents =
      Update[(MatchId, MemberId, IncidentMasterId, Int, Instant)]("""INSERT INTO match_incidents
         (match_id, member_id, incident_master_id, count, created_at)
         VALUES (?, ?, ?, ?, ?)""").updateMany(incidentRows)

    insertPlayers *> insertIncidents.void
end PostgresMatchWriteOps
