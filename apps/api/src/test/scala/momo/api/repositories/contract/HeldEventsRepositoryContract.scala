package momo.api.repositories.contract

import java.time.Instant

import cats.effect.IO
import munit.CatsEffectSuite

import momo.api.domain.HeldEvent
import momo.api.domain.ids.HeldEventId
import momo.api.errors.AppError
import momo.api.repositories.HeldEventsRepository
import momo.api.testing.AppErrorAssertions.assertRight

/** Each adapter supplies a fresh, isolated repository when the test effect runs. */
trait HeldEventsRepositoryContract:
  this: CatsEffectSuite =>

  protected def freshRepo: IO[HeldEventsRepository[IO]]

  private val event = HeldEvent(
    HeldEventId.unsafeFromString("held_2026_04_30"),
    Instant.parse("2026-04-30T12:00:00Z"),
  )

  test("a held event becomes visible under its own ID only after creation"):
    for
      repo <- freshRepo
      before <- repo.find(event.id)
      _ <- repo.create(event).map(assertRight)
      after <- repo.find(event.id)
    yield
      assertEquals(before, None)
      assertEquals(after, Some(event))

  test("a duplicate ID cannot overwrite the existing event"):
    val changed = HeldEvent(event.id, Instant.parse("2026-05-01T12:00:00Z"))
    for
      repo <- freshRepo
      _ <- repo.create(event).map(assertRight)
      duplicate <- repo.create(changed)
      saved <- repo.find(event.id)
    yield
      assertEquals(
        duplicate,
        Left(AppError.Conflict(s"held event already exists: ${event.id.value}"))
      )
      assertEquals(saved, Some(event))
