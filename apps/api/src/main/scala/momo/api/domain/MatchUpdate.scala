package momo.api.domain

import java.time.Instant
import java.time.temporal.ChronoUnit

import momo.api.domain.ids.{AccountId, OcrDraftId}

/** Validated edits; omitted OCR references keep the value current at the time of saving. */
final case class MatchUpdate(
    input: MatchRecord.ValidatedInput,
    layoutFamily: String,
    playedAt: Instant,
    totalAssetsDraftId: Option[OcrDraftId],
    revenueDraftId: Option[OcrDraftId],
    incidentLogDraftId: Option[OcrDraftId],
    expectedVersion: Option[Long] = None,
    achievements: List[AddMatchAchievement] = Nil,
    updatedByAccountId: Option[AccountId] = None,
):
  def changedResult(current: MatchRecord): Option[MatchRecord] =
    // PostgreSQL stores timestamps rounded to microseconds. A read-and-resubmit can carry more digits.
    def atStoragePrecision(value: Instant): Instant =
      value.plusNanos(500L).truncatedTo(ChronoUnit.MICROS)
    val candidate = current.copy(
      heldEventId = input.heldEventId,
      matchNoInEvent = input.matchNoInEvent,
      gameTitleId = input.gameTitleId,
      seasonMasterId = input.seasonMasterId,
      ownerMemberId = input.ownerMemberId,
      mapMasterId = input.mapMasterId,
      playedAt = if atStoragePrecision(playedAt).equals(atStoragePrecision(current.playedAt)) then
        current.playedAt
      else playedAt,
      totalAssetsDraftId = totalAssetsDraftId.orElse(current.totalAssetsDraftId),
      revenueDraftId = revenueDraftId.orElse(current.revenueDraftId),
      incidentLogDraftId = incidentLogDraftId.orElse(current.incidentLogDraftId),
      players = if input.players.byPlayOrder == current.players.byPlayOrder then current.players
      else input.players,
    )
    // A title's current layout is inherited only when a user actually edits the match result.
    Option.when(candidate != current)(
      candidate.copy(layoutFamily = layoutFamily, analysisRevision = current.analysisRevision + 1)
    )
