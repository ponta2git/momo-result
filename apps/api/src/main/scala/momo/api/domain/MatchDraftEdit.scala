package momo.api.domain

import java.time.Instant

import momo.api.domain.ids.*

/** Effective values for a creator's manual edit, guarded by the snapshot it was based on. */
final case class MatchDraftEdit(
    draftId: MatchDraftId,
    actorAccountId: AccountId,
    expectedUpdatedAt: Instant,
    updatedAt: Instant,
    status: MatchDraftStatus.UserEditable,
    heldEventId: Option[HeldEventId],
    matchNoInEvent: Option[MatchNoInEvent],
    gameTitleId: Option[GameTitleId],
    layoutFamily: Option[String],
    seasonMasterId: Option[SeasonMasterId],
    ownerMemberId: Option[MemberId],
    mapMasterId: Option[MapMasterId],
    playedAt: Option[Instant],
):
  def applyTo(current: MatchDraftCommon): MatchDraft.Editable =
    val next = current.copy(
      heldEventId = heldEventId,
      matchNoInEvent = matchNoInEvent,
      gameTitleId = gameTitleId,
      layoutFamily = layoutFamily,
      seasonMasterId = seasonMasterId,
      ownerMemberId = ownerMemberId,
      mapMasterId = mapMasterId,
      playedAt = playedAt,
      updatedAt = updatedAt,
    )
    status match
      case MatchDraftStatus.OcrFailed => MatchDraft.OcrFailed(next)
      case MatchDraftStatus.DraftReady => MatchDraft.DraftReady(next)
      case MatchDraftStatus.NeedsReview => MatchDraft.NeedsReview(next)
