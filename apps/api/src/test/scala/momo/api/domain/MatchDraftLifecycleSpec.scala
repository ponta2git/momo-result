package momo.api.domain

import java.time.Instant

import munit.FunSuite

import momo.api.domain.ids.*

final class MatchDraftLifecycleSpec extends FunSuite:
  private val createdAt = Instant.parse("2026-05-04T10:00:00Z")

  private def newEditing(status: MatchDraftStatus): MatchDraft.Editable = MatchDraft.editable(
    common = MatchDraftCommon(
      id = MatchDraftId.unsafeFromString("d1"),
      createdByAccountId = AccountId.unsafeFromString("account_m1"),
      createdByMemberId = Some(MemberId.unsafeFromString("m1")),
      heldEventId = None,
      matchNoInEvent = None,
      gameTitleId = None,
      layoutFamily = None,
      seasonMasterId = None,
      ownerMemberId = None,
      mapMasterId = None,
      playedAt = None,
      totalAssetsImageId = None,
      revenueImageId = None,
      incidentLogImageId = None,
      totalAssetsDraftId = None,
      revenueDraftId = None,
      incidentLogDraftId = None,
      sourceImagesRetainedUntil = None,
      sourceImagesDeletedAt = None,
      createdAt = createdAt,
      updatedAt = createdAt,
    ),
    status = status,
  ).getOrElse(fail(s"invalid editable status=${status.wire}"))

  test("smart factory rejects status=Confirmed without confirmedMatchId"):
    val result = MatchDraft.fromInputs(
      id = MatchDraftId.unsafeFromString("d2"),
      createdByAccountId = AccountId.unsafeFromString("account_m1"),
      createdByMemberId = Some(MemberId.unsafeFromString("m1")),
      status = MatchDraftStatus.Confirmed,
      heldEventId = None,
      matchNoInEvent = None,
      gameTitleId = None,
      layoutFamily = None,
      seasonMasterId = None,
      ownerMemberId = None,
      mapMasterId = None,
      playedAt = None,
      totalAssetsImageId = None,
      revenueImageId = None,
      incidentLogImageId = None,
      totalAssetsDraftId = None,
      revenueDraftId = None,
      incidentLogDraftId = None,
      sourceImagesRetainedUntil = None,
      sourceImagesDeletedAt = None,
      confirmedMatchId = None,
      createdAt = createdAt,
      updatedAt = createdAt,
    )
    assertEquals(result, Left(MatchDraftError.ConfirmedRequiresMatchId))

  test("confirmation requires each requested OCR reference to match the draft"):
    import MatchDraftConfirmability.Rejection
    val assets = Some(OcrDraftId.unsafeFromString("ocr-total-assets"))
    val revenue = Some(OcrDraftId.unsafeFromString("ocr-revenue"))
    val incident = Some(OcrDraftId.unsafeFromString("ocr-incident-log"))
    val draft = newEditing(MatchDraftStatus.DraftReady).withCommon(_.copy(
      totalAssetsDraftId = assets,
      revenueDraftId = revenue,
      incidentLogDraftId = incident,
    ))
    assertEquals(MatchDraftConfirmability.validate(draft, assets, revenue, incident), Right(()))
    List(
      (None, revenue, incident, Rejection.TotalAssetsReference),
      (revenue, revenue, incident, Rejection.TotalAssetsReference),
      (assets, None, incident, Rejection.RevenueReference),
      (assets, incident, incident, Rejection.RevenueReference),
      (assets, revenue, None, Rejection.IncidentLogReference),
      (assets, revenue, assets, Rejection.IncidentLogReference),
    ).foreach { (totalRef, revenueRef, incidentRef, expected) =>
      assertEquals(
        MatchDraftConfirmability.validate(draft, totalRef, revenueRef, incidentRef),
        Left(expected)
      )
    }

  test("confirmation rejects running and terminal drafts even with matching references"):
    val running = newEditing(MatchDraftStatus.OcrRunning)
    val confirmed =
      MatchDraft.Confirmed(running.common, MatchId.unsafeFromString("match-confirmed"))
    val cancelled = MatchDraft.Cancelled(running.common)
    List(running, confirmed, cancelled).foreach { draft =>
      assertEquals(
        MatchDraftConfirmability.validate(draft, None, None, None),
        Left(MatchDraftConfirmability.Rejection.Status(draft.status)),
      )
    }

  test("slot accessors expose source images and OCR drafts in screen order"):
    val totalImage = ImageId.unsafeFromString("image-total")
    val revenueImage = ImageId.unsafeFromString("image-revenue")
    val totalDraft = OcrDraftId.unsafeFromString("draft-total")
    val incidentDraft = OcrDraftId.unsafeFromString("draft-incident")
    val draft = newEditing(MatchDraftStatus.DraftReady).withCommon(_.copy(
      totalAssetsImageId = Some(totalImage),
      revenueImageId = Some(revenueImage),
      totalAssetsDraftId = Some(totalDraft),
      incidentLogDraftId = Some(incidentDraft),
    ))

    assertEquals(draft.sourceImageIds, List(totalImage, revenueImage))
    assertEquals(draft.ocrDraftIds, List(totalDraft, incidentDraft))
    assertEquals(draft.sourceImageId(ScreenType.TotalAssets), Some(totalImage))
    assertEquals(draft.sourceImageId(ScreenType.Auto), None)
    assertEquals(draft.ocrDraftId(ScreenType.IncidentLog), Some(incidentDraft))
end MatchDraftLifecycleSpec
