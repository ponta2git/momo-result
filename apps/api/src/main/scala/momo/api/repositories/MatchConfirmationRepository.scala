package momo.api.repositories

import java.time.Instant

import momo.api.domain.ids.{MatchDraftId, OcrDraftId}
import momo.api.domain.{AddMatchAchievement, MatchDraft, MatchRecord}
import momo.api.errors.AppError

final case class OcrInsightReservation(idempotencyKeyHash: String, requestHash: String)
    derives CanEqual

enum InsightReservationStatus(val wire: String) derives CanEqual:
  case Included extends InsightReservationStatus("included")
  case Reserved extends InsightReservationStatus("reserved")
  case Unavailable extends InsightReservationStatus("unavailable")

final case class MatchDraftConfirmation(
    draftId: MatchDraftId,
    updatedAt: Instant,
    totalAssetsDraftId: Option[OcrDraftId],
    revenueDraftId: Option[OcrDraftId],
    incidentLogDraftId: Option[OcrDraftId],
    reservation: Option[OcrInsightReservation] = None,
) derives CanEqual

object MatchDraftConfirmation:
  def from(draft: MatchDraft): MatchDraftConfirmation = MatchDraftConfirmation(
    draftId = draft.id,
    updatedAt = draft.updatedAt,
    totalAssetsDraftId = draft.totalAssetsDraftId,
    revenueDraftId = draft.revenueDraftId,
    incidentLogDraftId = draft.incidentLogDraftId,
  )

enum MatchConfirmationResult derives CanEqual:
  case Confirmed
  case ConfirmedWithReservation(result: InsightReservationStatus)
  case DraftSnapshotMismatch

/** Atomic confirmation port. Business rejections are values; unexpected failures remain in F. */
trait MatchConfirmationRepository[F[_]]:
  def confirm(
      record: MatchRecord,
      draft: Option[MatchDraftConfirmation],
      updatedAt: Instant,
      achievements: List[AddMatchAchievement] = Nil,
  ): F[Either[AppError, MatchConfirmationResult]]
