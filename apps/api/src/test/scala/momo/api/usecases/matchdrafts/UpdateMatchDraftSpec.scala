package momo.api.usecases.matchdrafts

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryMatchDraftsRepository
import momo.api.domain.ids.*
import momo.api.domain.{MatchDraft, MatchDraftStatus, MatchNoInEvent}
import momo.api.errors.AppError
import momo.api.testing.AppErrorAssertions.{assertAppError, assertRight}
import momo.api.usecases.testing.MatchFixtures
import momo.api.usecases.testing.MatchReferences.*

final class UpdateMatchDraftSpec extends MomoCatsEffectSuite:
  private val updatedAt = createdAt.plusSeconds(300)
  private val actor = AccountId.unsafeFromString("creator")
  private val draftId = MatchDraftId.unsafeFromString("draft-update-1")
  private val common = MatchFixtures.draftCommon(draftId, actor, createdAt).copy(
    createdByMemberId = Some(MemberId.unsafeFromString("ponta")),
    totalAssetsImageId = Some(ImageId.unsafeFromString("source-image")),
    totalAssetsDraftId = Some(OcrDraftId.unsafeFromString("ocr-result")),
  )
  private val ready = MatchDraft.DraftReady(common)
  private val referenced = MatchDraft.DraftReady(common.copy(
    gameTitleId = Some(titleId),
    seasonMasterId = Some(seasonId),
    mapMasterId = Some(mapId),
  ))

  private def edit(original: MatchDraft, input: MatchDraftInput)
      : IO[(Either[AppError, MatchDraft], Option[MatchDraft])] =
    for
      refs <- seeded
      drafts <- InMemoryMatchDraftsRepository.create[IO]
      _ <- drafts.create(original).map(assertRight)
      service = UpdateMatchDraft[IO](
        refs.heldEvents,
        refs.gameTitles,
        refs.mapMasters,
        refs.seasonMasters,
        drafts,
        IO.pure(updatedAt),
      )
      result <- service.run(draftId, input, actor)
      saved <- drafts.find(draftId)
    yield (result, saved)

  private def assertRejected(
      original: MatchDraft,
      input: MatchDraftInput,
      code: String,
      detail: String,
  )(using munit.Location): IO[Unit] =
    edit(original, input).map { (result, saved) =>
      assertAppError(result, code, detail)
      assertEquals(saved, Some(original))
    }

  test("edits the draft without losing the creator or the existing OCR attachments"):
    val input = MatchDraftInput(
      heldEventId = Some(heldEventId),
      matchNoInEvent = Some(2),
      gameTitleId = Some(titleId),
      layoutFamily = Some("world"),
      seasonMasterId = Some(seasonId),
      ownerMemberId = Some(MemberId.unsafeFromString("eu")),
      mapMasterId = Some(mapId),
      playedAt = Some(createdAt.minusSeconds(60)),
      status = Some(MatchDraftStatus.NeedsReview),
    )
    edit(ready, input).map { (result, saved) =>
      val expected = MatchDraft.NeedsReview(common.copy(
        heldEventId = input.heldEventId,
        matchNoInEvent = Some(MatchNoInEvent.unsafeFromInt(2)),
        gameTitleId = input.gameTitleId,
        layoutFamily = input.layoutFamily,
        seasonMasterId = input.seasonMasterId,
        ownerMemberId = input.ownerMemberId,
        mapMasterId = input.mapMasterId,
        playedAt = input.playedAt,
        updatedAt = updatedAt,
      ))
      assertEquals(assertRight(result), expected)
      assertEquals(saved, Some(expected))
    }

  test("only the creator can change the draft"):
    val other = AccountId.unsafeFromString("other-account")
    assertRejected(
      ready.withCommon(_.copy(createdByAccountId = other)),
      blankDraft.copy(status = Some(MatchDraftStatus.NeedsReview)),
      "FORBIDDEN",
      "Only the creator",
    )

  List(
    MatchDraft.Confirmed(common, MatchId.unsafeFromString("matched")),
    MatchDraft.Cancelled(common),
    MatchDraft.OcrRunning(common),
  ).foreach { draft =>
    test(s"the creator cannot edit a ${draft.status.wire} draft"):
      assertRejected(
        draft,
        blankDraft.copy(matchNoInEvent = Some(2)),
        "CONFLICT",
        "cannot be edited"
      )

    test(s"editing a draft cannot set ${draft.status.wire}"):
      assertRejected(
        ready,
        blankDraft.copy(status = Some(draft.status)),
        "CONFLICT",
        "cannot be set"
      )
  }

  test("rejects invalid layout family keys without mutating the draft"):
    assertRejected(
      ready.withCommon(_.copy(layoutFamily = Some("world"))),
      blankDraft.copy(layoutFamily = Some("World DX")),
      "VALIDATION_FAILED",
      "layoutFamily",
    )

  List(Some("default") -> Some("world"), None -> None).foreach { (before, after) =>
    test(
      s"partial edits preserve the effective layout for ${before.getOrElse("automatic selection")}"
    ):
      val draft = referenced.withCommon(_.copy(layoutFamily = before))
      edit(draft, blankDraft.copy(matchNoInEvent = Some(2))).map { (result, saved) =>
        val expected = referenced.withCommon(_.copy(
          layoutFamily = after,
          matchNoInEvent = Some(MatchNoInEvent.unsafeFromInt(2)),
          updatedAt = updatedAt,
        ))
        assertEquals(assertRight(result), expected)
        assertEquals(saved, Some(expected))
      }
  }

  test("rejects a supplied map from a different title"):
    assertRejected(
      ready,
      blankDraft.copy(gameTitleId = Some(titleId), mapMasterId = Some(otherMapId)),
      "VALIDATION_FAILED",
      "mapMasterId",
    )

  test("a title change must still match the retained map"):
    assertRejected(
      referenced.withCommon(_.copy(seasonMasterId = None)),
      blankDraft.copy(gameTitleId = Some(otherTitleId)),
      "VALIDATION_FAILED",
      "mapMasterId",
    )

  test("a replacement map must belong to the retained title"):
    assertRejected(
      referenced,
      blankDraft.copy(mapMasterId = Some(otherMapId)),
      "VALIDATION_FAILED",
      "mapMasterId",
    )

  test("changing both title and map must not leave a season from the previous title"):
    assertRejected(
      referenced,
      blankDraft.copy(gameTitleId = Some(otherTitleId), mapMasterId = Some(otherMapId)),
      "VALIDATION_FAILED",
      "seasonMasterId",
    )
