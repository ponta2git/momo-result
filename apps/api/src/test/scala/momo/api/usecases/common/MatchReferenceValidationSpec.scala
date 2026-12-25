package momo.api.usecases.common

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.SeasonMasterId
import momo.api.errors.AppError
import momo.api.testing.AppErrorAssertions.assertValidationFailed
import momo.api.usecases.common.MatchReferenceValidation.Input
import momo.api.usecases.testing.MatchReferences
import momo.api.usecases.testing.MatchReferences.*

final class MatchReferenceValidationSpec extends MomoCatsEffectSuite:
  private def validation(refs: MatchReferences) = MatchReferenceValidation[IO](
    refs.heldEvents,
    refs.gameTitles,
    refs.mapMasters,
    refs.seasonMasters,
  )

  test("required references reject a season from a different title even when the map matches"):
    for
      refs <- seeded
      result <- validation(refs).validateRequired(heldEventId, titleId, mapId, otherSeasonId).value
    yield assertValidationFailed(result, "seasonMasterId")

  test("a title-less draft can reference a season only if it exists"):
    val missing = SeasonMasterId.unsafeFromString("season-missing")
    for
      refs <- seeded
      check = validation(refs)
      existing <- check.validateOptional(Input(None, None, None, Some(seasonId))).value
      absent <- check.validateOptional(Input(None, None, None, Some(missing))).value
    yield
      assertEquals(existing, Right(()))
      assertEquals(absent, Left(AppError.NotFound("season master", missing.value)))

  test("reference failures retain held-event-first ordering"):
    for
      refs <- empty
      result <- validation(refs)
        .validateOptional(Input(
          Some(heldEventId),
          Some(titleId),
          Some(mapId),
          Some(seasonId)
        )).value
    yield assertEquals(result, Left(AppError.NotFound("held event", heldEventId.value)))
