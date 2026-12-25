package momo.api.usecases.images

import cats.effect.IO
import org.typelevel.log4cats.LoggerFactory
import org.typelevel.log4cats.noop.NoOpFactory

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.AccountId
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageDiskUsage, ImageStorageCapacityInspector}
import momo.api.testing.AppErrorAssertions.assertAppError

final class ImageStorageAdmissionSpec extends MomoCatsEffectSuite:
  private given LoggerFactory[IO] = NoOpFactory[IO]

  private val accountId = AccountId.unsafeFromString("account-1")
  private val config = ImageStorageAdmission.CapacityConfig(
    storageMinFreeBytes = 10,
    storageMaxUsedPercent = 90,
  )

  private def check(disk: IO[Option[ImageDiskUsage]], incoming: Long): IO[Either[AppError, Unit]] =
    val inspector = new ImageStorageCapacityInspector[IO]:
      def diskUsage: IO[Option[ImageDiskUsage]] = disk
    ImageStorageAdmission.capacityOnly[IO](inspector, config).ensureCanAccept(accountId, incoming)

  test("accepts both exact limits after reserving space for the upload"):
    check(IO.pure(Some(ImageDiskUsage(100, 20))), 10).map(result => assertEquals(result, Right(())))

  test("allows uploads when storage has no local disk"):
    check(IO.pure(None), 10).map(result => assertEquals(result, Right(())))

  List(
    "below the free-space reserve while only 82% used" -> ImageDiskUsage(50, 19),
    "90.1% used with sufficient free space" -> ImageDiskUsage(1000, 109),
    "subtraction underflow" -> ImageDiskUsage(100, Long.MinValue),
  ).foreach { (reason, disk) =>
    test(s"rejects an upload on a disk with $reason"):
      check(IO.pure(Some(disk)), 10).map(result =>
        assertAppError(result, "SERVICE_UNAVAILABLE", "Image upload storage")
      )
  }

  test("fails closed if the capacity probe fails"):
    check(IO.raiseError(new IllegalStateException("probe unavailable")), 10).map(result =>
      assertAppError(result, "SERVICE_UNAVAILABLE", "Image upload storage")
    )
