package momo.api.usecases.matchdrafts

import java.time.Instant

import momo.api.domain.MatchDraftStatus
import momo.api.domain.ids.*

final case class MatchDraftInput(
    heldEventId: Option[HeldEventId],
    matchNoInEvent: Option[Int],
    gameTitleId: Option[GameTitleId],
    layoutFamily: Option[String],
    seasonMasterId: Option[SeasonMasterId],
    ownerMemberId: Option[MemberId],
    mapMasterId: Option[MapMasterId],
    playedAt: Option[Instant],
    status: Option[MatchDraftStatus],
)
