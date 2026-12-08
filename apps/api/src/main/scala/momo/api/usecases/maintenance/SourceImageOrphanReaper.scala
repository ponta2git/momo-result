package momo.api.usecases.maintenance

import scala.concurrent.duration.FiniteDuration

import cats.effect.{Concurrent, Resource, Temporal}
import cats.syntax.all.*
import org.typelevel.log4cats.LoggerFactory

import momo.api.ports.storage.ImageOrphanCleaner

final class SourceImageOrphanReaper[F[_]: Concurrent: LoggerFactory](
    cleaner: ImageOrphanCleaner[F],
):
  private val logger = LoggerFactory[F].getLogger

  def runOnce: F[Int] = cleaner.runOnce.flatTap(deleted =>
    logger.info(s"source_image_orphan_reaper deleted=${deleted.toString}")
  )

object SourceImageOrphanReaper:
  def resource[F[_]: Concurrent: Temporal: LoggerFactory](
      cleaner: ImageOrphanCleaner[F],
      interval: FiniteDuration,
  ): Resource[F, Unit] =
    val reaper = SourceImageOrphanReaper[F](cleaner)
    PeriodicMaintenance.resource("source_image_orphan_reaper", interval)(reaper.runOnce.void)
