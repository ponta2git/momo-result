package momo.api.adapters.postgres

import java.time.Instant

import cats.MonadThrow
import cats.effect.MonadCancelThrow
import cats.syntax.applicative.*
import cats.syntax.apply.*
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*
import org.typelevel.doobie.util.fragments

import momo.api.adapters.postgres.CanonicalIdentity.Entity
import momo.api.adapters.postgres.PostgresMatchWriteOps.insertMatchCascade
import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.adapters.postgres.PostgresSeriesAnalysisMutationOps.enqueueMatchRequests
import momo.api.domain.ids.*
import momo.api.domain.{
  AchievementMutationContext,
  AddMatchAchievement,
  MatchDraftConfirmability,
  MatchDraftStatus,
  MatchRecord,
  OcrLayoutFamily
}
import momo.api.errors.{AppError, AppException}
import momo.api.repositories.{
  InsightReservationStatus,
  MatchConfirmationRepository,
  MatchConfirmationResult,
  MatchDraftConfirmation,
  OcrInsightReservation,
  RepositoryResult
}

final class PostgresMatchConfirmationRepository[F[_]: MonadCancelThrow](
    transactor: Transactor[F],
    identities: PostgresIdentities = PostgresIdentities.Legacy
) extends MatchConfirmationRepository[F]:
  private given ids: PostgresIdentities = identities
  private final case class ConfirmedDraftSourceImagesRow(
      totalAssetsImageId: Option[ImageId],
      revenueImageId: Option[ImageId],
      incidentLogImageId: Option[ImageId],
  ):
    def imageIds: List[ImageId] =
      List(totalAssetsImageId, revenueImageId, incidentLogImageId).flatten

  private def conflict[A](detail: String): ConnectionIO[A] = MonadThrow[ConnectionIO]
    .raiseError[A](new AppException(AppError.Conflict(detail)))

  override def confirm(
      record: MatchRecord,
      draft: Option[MatchDraftConfirmation],
      updatedAt: Instant,
      achievements: List[AddMatchAchievement],
  ): F[Either[AppError, MatchConfirmationResult]] =
    val program = draft match
      case None => insert(record, updatedAt, achievements, None, fromOcr = false)
      case Some(expected) =>
        val ocrGuard = if expected.reservation.isEmpty then Fragment.empty
        else fr"""
          AND game_title_id = ${ids.lookup(Entity.GameTitles, record.gameTitleId.value)}
          AND (layout_family IS NULL OR layout_family = ${OcrLayoutFamily.Momotetsu2.wire})
          AND (total_assets_draft_id IS NOT NULL OR revenue_draft_id IS NOT NULL
            OR incident_log_draft_id IS NOT NULL)
        """
        for
          updatedImages <-
          (fr"""
            UPDATE match_drafts SET
              status = ${MatchDraftStatus.Confirmed},
              source_images_retained_until = $updatedAt,
              source_images_deleted_at = $updatedAt,
              updated_at = $updatedAt
            WHERE id = ${ids.lookup(Entity.MatchDrafts, expected.draftId.value)}
              AND updated_at = ${expected.updatedAt}
              AND ${ids.retainedColumn(
              "match_drafts",
              "total_assets_draft_id"
            )} IS NOT DISTINCT FROM ${expected.totalAssetsDraftId}
              AND ${ids.retainedColumn(
              "match_drafts",
              "revenue_draft_id"
            )} IS NOT DISTINCT FROM ${expected.revenueDraftId}
              AND ${ids.retainedColumn(
              "match_drafts",
              "incident_log_draft_id"
            )} IS NOT DISTINCT FROM ${expected.incidentLogDraftId}
              AND """ ++ fragments.in(fr"status", MatchDraftConfirmability.statuses) ++ ocrGuard ++
            fr"""
            RETURNING total_assets_image_id, revenue_image_id, incident_log_image_id
          """).query[ConfirmedDraftSourceImagesRow].option
          result <- updatedImages match
            case Some(images) =>
              PostgresOcrSubmissions.abortForDrafts(List(expected.draftId), updatedAt) *>
                PostgresSourceImageLifecycle.stageDeletion(images.imageIds, updatedAt) *>
                insert(
                  record,
                  updatedAt,
                  achievements,
                  expected.reservation,
                  fromOcr = expected.revenueDraftId.isDefined ||
                    expected.totalAssetsDraftId.isDefined ||
                    expected.incidentLogDraftId.isDefined
                ) <*
                attachConfirmedMatch(expected, record) <*
                PostgresResultNotificationCancellation.draftsUnavailable(
                  List(expected.draftId),
                  updatedAt
                )
            case None => MatchConfirmationResult.DraftSnapshotMismatch.pure[ConnectionIO]
        yield result
    RepositoryResult.capture((PostgresAchievementMatchLocks.lockEvents(List(record.heldEventId)) *>
      program).transact(transactor))

  private def insert(
      record: MatchRecord,
      updatedAt: Instant,
      achievements: List[AddMatchAchievement],
      reservation: Option[OcrInsightReservation],
      fromOcr: Boolean,
  ): ConnectionIO[MatchConfirmationResult] =
    (for
      before <- PostgresAchievementMatchLocks.affectedTitles(List(record.heldEventId))
      _ <- insertMatchCascade(record, updatedAt)
      items <- PostgresAchievementWriteOps.lockForMatch(record.id, achievements)
      declarationsChanged <- PostgresAchievementWriteOps.addDeclarations(
        PostgresAchievementMatchLocks.MatchSource(
          record.id,
          record.heldEventId,
          record.gameTitleId,
          record.mapMasterId,
          record.playedAt,
          record.analysisRevision
        ),
        achievements,
        items,
        AchievementMutationContext(record.createdByAccountId, updatedAt)
      )
      requests <- enqueueMatchRequests(before :+ record.gameTitleId)
      _ <- PostgresSeriesPlayerRadarMutationOps.confirmed(
        record.gameTitleId,
        before,
        declarationsChanged
      )
      result <- reservation match
        case None if fromOcr =>
          PostgresMatchInsightReservation.included(record).map {
            case true =>
              MatchConfirmationResult.ConfirmedWithReservation(InsightReservationStatus.Included)
            case false => MatchConfirmationResult.Confirmed
          }
        case None => MatchConfirmationResult.Confirmed.pure[ConnectionIO]
        case Some(intent) => PostgresMatchInsightReservation.reserve(record, requests, intent)
            .map(MatchConfirmationResult.ConfirmedWithReservation.apply)
    yield result)
      .exceptSomeSqlState {
        case state if isForeignKeyViolation(state) =>
          conflict[MatchConfirmationResult](
            "Match prerequisites changed before confirmation completed."
          )
      }

  private def attachConfirmedMatch(
      expected: MatchDraftConfirmation,
      record: MatchRecord,
  ): ConnectionIO[Unit] = sql"""
      UPDATE match_drafts SET confirmed_match_id = ${ids.lookup(Entity.Matches, record.id.value)}
      WHERE id = ${ids.lookup(Entity.MatchDrafts, expected.draftId.value)}
    """.update.run.flatMap {
    case 1 => ().pure[ConnectionIO]
    case affected => MonadThrow[ConnectionIO]
        .raiseError[Unit](PostgresDataIntegrityException.inconsistentRow(
          "match_drafts",
          expected.draftId.value,
          s"expected to attach confirmed match ${record.id.value}, but updated $affected rows",
        ))
  }
