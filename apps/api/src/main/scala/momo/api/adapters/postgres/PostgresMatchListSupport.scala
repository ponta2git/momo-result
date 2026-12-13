package momo.api.adapters.postgres

import java.time.Instant

import cats.data.NonEmptyList
import cats.syntax.all.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.util.fragments

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.domain.ids.*
import momo.api.domain.{
  MatchDraftStatus,
  MatchLabels,
  MatchListItem,
  MatchListItemKind,
  MatchListRankEntry,
  MatchListRecordCriterion,
  MatchListRecordField,
  MatchListRecordRange,
  MatchListSearchCriteria,
  MatchListSort,
  MatchListSummary,
  MatchNoInEvent,
  MatchNoteBody,
  PlayOrder,
  PublicId,
  Rank
}
import momo.api.repositories.MatchListReadModel

private[postgres] trait PostgresMatchListSupport:
  protected final case class Row(
      kind: String,
      id: String,
      matchId: Option[MatchId],
      matchDraftId: Option[MatchDraftId],
      status: String,
      heldEventId: Option[HeldEventId],
      matchNoInEvent: Option[MatchNoInEvent],
      gameTitleId: Option[GameTitleId],
      seasonMasterId: Option[SeasonMasterId],
      mapMasterId: Option[MapMasterId],
      ownerMemberId: Option[MemberId],
      playedAt: Option[Instant],
      createdAt: Instant,
      updatedAt: Instant,
      hasNote: Option[Boolean],
      noteBody: Option[String],
      heldAtSort: Instant,
      heldAt: Option[Instant],
      publicId: Option[PublicId],
      heldEventPublicId: Option[PublicId],
  )

  protected final case class CursorRow(
      row: Row,
      statusPriority: Int,
      matchNoIsNull: Boolean,
      matchNoSort: Int,
      labels: MatchLabels,
  ):
    def position: MatchListReadModel.CursorPosition = MatchListReadModel.CursorPosition(
      statusPriority = statusPriority,
      updatedAt = row.updatedAt,
      heldAt = row.heldAtSort,
      matchNoIsNull = matchNoIsNull,
      matchNoSort = matchNoSort,
      kind = row.kind,
      id = row.id,
    )

  protected final case class RankRow(
      matchId: MatchId,
      memberId: MemberId,
      rank: Rank,
      playOrder: PlayOrder,
  ):
    def toEntry: MatchListRankEntry = MatchListRankEntry(memberId, rank, playOrder)

  protected final case class SummaryRow(
      incompleteCount: Int,
      ocrRunningCount: Int,
      preConfirmCount: Int,
      needsReviewCount: Int,
  ):
    def toSummary: MatchListSummary = MatchListSummary(
      incompleteCount = incompleteCount,
      ocrRunningCount = ocrRunningCount,
      preConfirmCount = preConfirmCount,
      needsReviewCount = needsReviewCount,
    )

  protected final def confirmedBase(publicIds: PostgresPublicIds)(using
      ids: PostgresIdentities): Fragment =
    fr"""SELECT
    'match' AS kind,
    ${ids.wireId("m")} AS id,
    ${ids.wireId("m")} AS match_id,
    NULL::text AS match_draft_id,
    'confirmed' AS status,
    ${ids.wireReference(Entity.HeldEvents, fr"m.held_event_id")} AS held_event_id,
    m.match_no_in_event,
    ${ids.wireReference(Entity.GameTitles, fr"m.game_title_id")} AS game_title_id,
    ${ids.wireReference(Entity.SeasonMasters, fr"m.season_master_id")} AS season_master_id,
    ${ids.wireReference(Entity.MapMasters, fr"m.map_master_id")} AS map_master_id,
    ${ids.wireReference(Entity.Members, fr"m.owner_member_id")} AS owner_member_id,
    m.played_at,
    m.created_at,
    m.updated_at,
    (m.note_body IS NOT NULL) AS has_note,
    LEFT(m.note_body, ${MatchNoteBody.MaximumCodePoints + 1}) AS note_body,
    COALESCE(he.start_at, m.played_at, m.updated_at) AS held_at_sort,
    he.start_at,
  """ ++ publicIds.column(fr"m.public_id") ++ fr" AS public_id," ++
      publicIds.column(fr"he.public_id") ++ fr""" AS held_event_public_id
  FROM matches m
  LEFT JOIN held_events he ON he.id = m.held_event_id"""

  protected final def draftBase(publicIds: PostgresPublicIds)(using
      ids: PostgresIdentities): Fragment =
    fr"""SELECT
    'match_draft' AS kind,
    ${ids.wireId("d")} AS id,
    NULL::text AS match_id,
    ${ids.wireId("d")} AS match_draft_id,
    d.status AS status,
    ${ids.wireReference(Entity.HeldEvents, fr"d.held_event_id")} AS held_event_id,
    d.match_no_in_event,
    ${ids.wireReference(Entity.GameTitles, fr"d.game_title_id")} AS game_title_id,
    ${ids.wireReference(Entity.SeasonMasters, fr"d.season_master_id")} AS season_master_id,
    ${ids.wireReference(Entity.MapMasters, fr"d.map_master_id")} AS map_master_id,
    ${ids.wireReference(Entity.Members, fr"d.owner_member_id")} AS owner_member_id,
    d.played_at,
    d.created_at,
    d.updated_at,
    NULL::boolean AS has_note,
    NULL::text AS note_body,
    COALESCE(he.start_at, d.played_at, d.updated_at) AS held_at_sort,
    he.start_at, NULL::bigint AS public_id,
  """ ++ publicIds.column(fr"he.public_id") ++ fr""" AS held_event_public_id
  FROM match_drafts d
  LEFT JOIN held_events he ON he.id = d.held_event_id"""

  /** Confirmed-match search predicates; `m` and `he` are the aliases of `confirmedBase`. */
  protected final def searchConditions(search: MatchListSearchCriteria)(using
      ids: PostgresIdentities): List[Fragment] =
    val heldAt = fr"COALESCE(he.start_at, m.played_at, m.updated_at)"
    List(
      search.mapMasterId.map(v => fr"m.map_master_id = ${ids.lookup(Entity.MapMasters, v.value)}"),
      search.heldFromInclusive.map(from => heldAt ++ fr" >= $from"),
      search.heldToExclusive.map(to => heldAt ++ fr" < $to"),
      // strpos keeps the user's text literal: no LIKE wildcard or escape interpretation.
      search.noteQuery.map(q => fr"strpos(lower(m.note_body), lower($q)) > 0"),
      search.record.map(recordCondition),
    ).flatten

  private def recordCondition(criterion: MatchListRecordCriterion)(using
      ids: PostgresIdentities): Fragment =
    val playerValue = (criterion.field.incidentKind, criterion.field) match
      case (Some(kind), _) =>
        // A missing count row means the player had none of that incident.
        fr"""COALESCE((SELECT mi.count FROM match_incidents mi
          JOIN incident_masters im ON im.id = mi.incident_master_id
          WHERE mi.match_id = mp.match_id AND mi.member_id = mp.member_id
            AND im.key = ${IncidentKindMapping.keyOf(kind)}), 0)"""
      case (None, MatchListRecordField.Revenue) => fr"mp.revenue_man_yen"
      case (None, _) => fr"mp.total_assets_man_yen"
    val comparison = criterion.range match
      case MatchListRecordRange.Gte => fr" >= "
      case MatchListRecordRange.Lte => fr" <= "
    val member = criterion.memberId
      .map(v => fr"AND mp.member_id = ${ids.lookup(Entity.Members, v.value)}")
    fr"EXISTS (SELECT 1 FROM match_players mp WHERE mp.match_id = m.id" ++
      member.getOrElse(Fragment.empty) ++ fr"AND" ++ playerValue ++ comparison ++
      fr"${criterion.value})"

  /** Decorate after selection so master joins are bounded by the displayed page. */
  protected final def withLabels(select: Fragment)(using ids: PostgresIdentities): Fragment =
    val nameLimit = PostgresReadBudget.NameCodePoints
    val noteLimit = MatchNoteBody.MaximumCodePoints
    fr"""SELECT COALESCE(char_length(gt.name) <= $nameLimit, true)
        AND COALESCE(char_length(season.name) <= $nameLimit, true)
        AND COALESCE(char_length(map.name) <= $nameLimit, true)
        AND COALESCE(char_length(sortable.note_body) <= $noteLimit, true),
        sortable.*, LEFT(gt.name, $nameLimit), LEFT(season.name, $nameLimit),
        LEFT(map.name, $nameLimit) FROM (""" ++ select ++ fr""") sortable
      LEFT JOIN game_titles gt ON ${ids.wireId("gt")} = sortable.game_title_id
      LEFT JOIN season_masters season ON ${ids.wireId("season")} = sortable.season_master_id
      LEFT JOIN map_masters map ON ${ids.wireId("map")} = sortable.map_master_id
    """

  protected final def sortable(select: Fragment): Fragment =
    fr"""SELECT
      combined.*,
      CASE combined.status
        WHEN 'ocr_running' THEN 0
        WHEN 'needs_review' THEN 1
        WHEN 'draft_ready' THEN 2
        WHEN 'ocr_failed' THEN 4
        WHEN 'confirmed' THEN 5
        ELSE 3
      END AS status_priority,
      (combined.match_no_in_event IS NULL) AS match_no_is_null,
      COALESCE(combined.match_no_in_event, 2147483647)::int AS match_no_sort
    FROM (""" ++ select ++ fr") AS combined"

  private final case class SortTerm(
      column: Fragment,
      value: MatchListReadModel.CursorPosition => Fragment,
      ascending: Boolean,
  )

  protected final def cursorBoundary(
      sort: MatchListSort,
      cursor: MatchListReadModel.Cursor,
  ): Option[Fragment] = cursor.position.map { position =>
    val terms = sortTerms(sort)
    val branches = terms.indices.toList.map { index =>
      val prefix = terms.take(index).map(term => term.column ++ fr" = " ++ term.value(position))
      val term = terms(index)
      val later = cursor.direction == MatchListReadModel.CursorDirection.After
      val greater = if later then term.ascending else !term.ascending
      val comparison = term.column ++ (if greater then fr" > " else fr" < ") ++ term.value(position)
      fragments.and(NonEmptyList.fromListUnsafe(prefix :+ comparison))
    }
    fr"(" ++ branches.intercalate(fr" OR ") ++ fr")"
  }

  protected final def cursorOrderBy(
      sort: MatchListSort,
      direction: MatchListReadModel.CursorDirection,
  ): Fragment =
    val reverse = direction == MatchListReadModel.CursorDirection.Before
    def ordering(ascending: Boolean): Fragment =
      if ascending != reverse then fr"ASC" else fr"DESC"
    fr"ORDER BY " ++ sortTerms(sort)
      .map(term => term.column ++ ordering(term.ascending)).intercalate(fr", ")

  // Ordering and keyset boundaries must use the same columns and directions.
  private def sortTerms(
      sort: MatchListSort
  ): List[SortTerm] =
    val statusPriority =
      SortTerm(fr"sortable.status_priority", position => fr"${position.statusPriority}", true)
    val updatedAt = SortTerm(fr"sortable.updated_at", position => fr"${position.updatedAt}", false)
    val heldAt = SortTerm(
      fr"sortable.held_at_sort",
      position => fr"${position.heldAt}",
      sort == MatchListSort.HeldAsc,
    )
    val matchNoIsNull =
      SortTerm(fr"sortable.match_no_is_null", position => fr"${position.matchNoIsNull}", true)
    val matchNoSort =
      SortTerm(fr"sortable.match_no_sort", position => fr"${position.matchNoSort}", true)
    val kind = SortTerm(fr"sortable.kind", position => fr"${position.kind}", true)
    val id = SortTerm(fr"sortable.id", position => fr"${position.id}", true)
    sort match
      case MatchListSort.StatusPriority => List(statusPriority, updatedAt, kind, id)
      case MatchListSort.UpdatedDesc => List(updatedAt, kind, id)
      case MatchListSort.HeldDesc | MatchListSort.HeldAsc =>
        // Within one held-at value, match numbers stay ascending in both directions.
        List(heldAt, matchNoIsNull, matchNoSort, updatedAt, kind, id)
      case MatchListSort.MatchNoAsc => List(matchNoIsNull, matchNoSort, updatedAt, kind, id)

  protected final def loadRanks(
      matchIds: List[MatchId]
  )(using ids: PostgresIdentities): ConnectionIO[Map[MatchId, List[MatchListRankEntry]]] =
    if matchIds.isEmpty then Map.empty[MatchId, List[MatchListRankEntry]].pure[ConnectionIO]
    else
      val nativeIds = ids.lookupArray(Entity.Matches, matchIds.map(_.value))
      fr"""
        SELECT ${ids.wireReference(
          Entity.Matches,
          fr"match_players.match_id"
        )}, ${ids.wireReference(Entity.Members, fr"match_players.member_id")}, rank, play_order
        FROM match_players
        WHERE match_id = ANY($nativeIds)
        ORDER BY ${ids.wireReference(Entity.Matches, fr"match_players.match_id")}, play_order
      """.query[RankRow].to[List].map { rows =>
        rows.groupBy(_.matchId).view.mapValues(_.map(_.toEntry)).toMap
      }

  protected final def toItem(
      row: Row,
      labels: MatchLabels,
      getRanks: MatchId => List[MatchListRankEntry]
  ): MatchListItem =
    val kind = MatchListItemKind.fromWire(row.kind).getOrElse(MatchListItemKind.Match)
    val ranks = row.matchId.map(getRanks).getOrElse(Nil)
    MatchListItem(
      kind = kind,
      id = row.id,
      matchId = row.matchId,
      matchDraftId = row.matchDraftId,
      status = row.status,
      heldEventId = row.heldEventId,
      matchNoInEvent = row.matchNoInEvent,
      gameTitleId = row.gameTitleId,
      seasonMasterId = row.seasonMasterId,
      mapMasterId = row.mapMasterId,
      ownerMemberId = row.ownerMemberId,
      playedAt = row.playedAt,
      createdAt = row.createdAt,
      updatedAt = row.updatedAt,
      ranks = ranks,
      hasNote = row.hasNote,
      noteBody = row.noteBody,
      heldAt = row.heldAt,
      labels = labels,
      publicId = row.publicId,
      heldEventPublicId = row.heldEventPublicId,
    )

  protected final def statusIn(statuses: Set[MatchDraftStatus]): Fragment =
    val nonEmpty = NonEmptyList.fromListUnsafe(statuses.toList)
    fragments.in(fr"d.status", nonEmpty)
