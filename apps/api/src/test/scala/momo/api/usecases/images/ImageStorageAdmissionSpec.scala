package momo.api.usecases.images

import cats.effect.IO
import org.typelevel.log4cats.LoggerFactory
import org.typelevel.log4cats.noop.NoOpFactory

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.AccountId
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageDiskUsage, ImageStorageCapacityInspector}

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

  test("allows an upload at the disk usage limit and when storage has no local disk") {
    for
      atLimit <- check(IO.pure(Some(ImageDiskUsage(1000, 110))), 10)
      remote <- check(IO.pure(None), 10)
    yield
      assertEquals(atLimit, Right(()))
      assertEquals(remote, Right(()))
  }

  test(
    "returns service unavailable for insufficient free space, excessive usage and a failed probe"
  ) {
    val large = Long.MaxValue
    for
      lowFree <- check(IO.pure(Some(ImageDiskUsage(100, 15))), 10)
      highUsage <- check(IO.pure(Some(ImageDiskUsage(1000, 105))), 10)
      underflow <- check(IO.pure(Some(ImageDiskUsage(100, Long.MinValue))), large)
      failed <- check(IO.raiseError(new IllegalStateException("probe unavailable")), 10)
    yield List(lowFree, highUsage, underflow, failed).foreach(result =>
      assertEquals(result.swap.toOption.map(_.code), Some("SERVICE_UNAVAILABLE"))
    )
  }
