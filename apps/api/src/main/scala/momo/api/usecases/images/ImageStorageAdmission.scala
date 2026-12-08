package momo.api.usecases.images

import cats.MonadThrow
import cats.syntax.all.*
import org.typelevel.log4cats.LoggerFactory

import momo.api.domain.ids.AccountId
import momo.api.errors.AppError
import momo.api.logging.SafeLog
import momo.api.ports.storage.{ImageDiskUsage, ImageStorageCapacityInspector}
import momo.api.repositories.SourceImageQuota

trait ImageStorageAdmission[F[_]]:
  def ensureCanAccept(ownerAccountId: AccountId, incomingBytes: Long): F[Either[AppError, Unit]]

object ImageStorageAdmission:
  final case class Config(
      unreferencedCountLimit: Int,
      unreferencedBytesLimit: Long,
      storageMinFreeBytes: Long,
      storageMaxUsedPercent: Int,
  ):
    def quota: SourceImageQuota = SourceImageQuota(
      unreferencedCountLimit = unreferencedCountLimit,
      unreferencedBytesLimit = unreferencedBytesLimit,
    )

    def capacity: CapacityConfig = CapacityConfig(storageMinFreeBytes, storageMaxUsedPercent)

  final case class CapacityConfig(
      storageMinFreeBytes: Long,
      storageMaxUsedPercent: Int,
  )

  private[images] enum Rejection:
    case DiskStatusUnavailable(errorClasses: String)
    case DiskFreeBytesBelowReserve(usableAfter: Long, reserve: Long)
    case DiskUsedPercentExceeded(usedPercentAfter: Long, limit: Int)

    def logFields: String = this match
      case DiskStatusUnavailable(errorClasses) =>
        s"reason=disk_status_unavailable errorClasses=$errorClasses"
      case DiskFreeBytesBelowReserve(usableAfter, reserve) =>
        s"reason=disk_free_bytes_below_reserve usableAfter=$usableAfter reserve=$reserve"
      case DiskUsedPercentExceeded(usedPercentAfter, limit) =>
        s"reason=disk_used_percent_exceeded usedPercentAfter=$usedPercentAfter limit=$limit"

  /**
   * Checks only physical storage capacity.
   *
   * Account quota enforcement for DB-backed object storage belongs to the atomic image
   * reservation transaction, not this preflight check.
   */
  def capacityOnly[F[_]: MonadThrow: LoggerFactory](
      inspector: ImageStorageCapacityInspector[F],
      config: CapacityConfig,
  ): ImageStorageAdmission[F] = CapacityImageStorageAdmission(inspector, config)

private final class CapacityImageStorageAdmission[F[_]: MonadThrow: LoggerFactory](
    inspector: ImageStorageCapacityInspector[F],
    config: ImageStorageAdmission.CapacityConfig,
) extends ImageStorageAdmission[F]:
  import ImageStorageAdmission.Rejection

  private val logger = LoggerFactory[F]
    .getLoggerFromClass(classOf[CapacityImageStorageAdmission[F]])

  override def ensureCanAccept(
      ownerAccountId: AccountId,
      incomingBytes: Long,
  ): F[Either[AppError, Unit]] =
    inspector.diskUsage.attempt.flatMap {
      case Left(error) =>
        reject(ownerAccountId, Rejection.DiskStatusUnavailable(SafeLog.throwableClasses(error)))
      case Right(None) => ().asRight[AppError].pure[F]
      case Right(Some(disk)) => evaluateDisk(disk, incomingBytes) match
          case Some(rejection) => reject(ownerAccountId, rejection)
          case None => ().asRight[AppError].pure[F]
    }

  private def evaluateDisk(disk: ImageDiskUsage, incomingBytes: Long): Option[Rejection] =
    val usableAfter = saturatedSubtract(disk.usableBytes, incomingBytes)
    if usableAfter < config.storageMinFreeBytes then
      Some(Rejection.DiskFreeBytesBelowReserve(usableAfter, config.storageMinFreeBytes))
    else if disk.totalBytes <= 0L then Some(Rejection.DiskStatusUnavailable("invalid_disk_total"))
    else
      val usedAfter = saturatedAdd(disk.usedBytes, incomingBytes)
      val usedPercentAfter = ceilPercent(usedAfter, disk.totalBytes)
      Option.when(usedPercentAfter > config.storageMaxUsedPercent.toLong)(
        Rejection.DiskUsedPercentExceeded(usedPercentAfter, config.storageMaxUsedPercent)
      )

  private def reject(ownerAccountId: AccountId, rejection: Rejection): F[Either[AppError, Unit]] =
    logger.warn(s"image_upload_admission rejected accountId=${ownerAccountId.value} ${rejection
        .logFields}") >> AppError.ServiceUnavailable(
      "Image upload storage is temporarily unavailable. Try again later."
    ).asLeft[Unit].pure[F]

  private def saturatedAdd(left: Long, right: Long): Long =
    if right > 0L && left > Long.MaxValue - right then Long.MaxValue else left + right

  private def saturatedSubtract(left: Long, right: Long): Long =
    if right > 0L && left < Long.MinValue + right then Long.MinValue else left - right

  private def ceilPercent(value: Long, total: Long): Long =
    val percent = (BigInt(value) * 100 + BigInt(total) - 1) / BigInt(total)
    if percent > BigInt(Long.MaxValue) then Long.MaxValue else percent.toLong
