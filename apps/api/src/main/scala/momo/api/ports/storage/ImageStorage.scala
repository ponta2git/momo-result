package momo.api.ports.storage

import cats.MonadThrow
import fs2.{Chunk, Stream}

import momo.api.domain.ids.{AccountId, ImageId}
import momo.api.domain.{OcrSubmissionMember, StoredImage}
import momo.api.errors.{AppError, AppException}

final case class ImageDiskUsage(totalBytes: Long, usableBytes: Long):
  def usedBytes: Long = (totalBytes - usableBytes).max(0L)

/** An immutable descriptor and the bounded bytes verified against it in the same read. */
final case class VerifiedImage(metadata: StoredImage, bytes: Chunk[Byte])

trait ImageStorage[F[_]]:
  def save(
      ownerAccountId: AccountId,
      image: ImageUpload,
      idempotencyHash: Option[SourceImageIdempotencyHash],
  ): F[Either[AppError, StoredImage]]

  def find(imageId: ImageId): F[Option[StoredImage]]

  /** Verify the registered upload and its backing object before accepting a new OCR job. */
  def findForOcr(
      imageId: ImageId,
      owner: AccountId,
      member: OcrSubmissionMember.Input,
  ): F[Either[AppError, StoredImage]]

  /** Verify the bounded image before its success response is selected. */
  def readVerified(imageId: ImageId): F[Either[AppError, VerifiedImage]]

  def readStream(image: StoredImage)(using MonadThrow[F]): Stream[F, Byte] =
    Stream.eval(readVerified(image.imageId)).flatMap {
      case Right(verified) if verified.metadata == image => Stream.chunk(verified.bytes)
      case Right(_) => Stream.raiseError[F](
          AppException(AppError.DependencyFailed("Stored image metadata changed."))
        )
      case Left(error) => Stream.raiseError[F](AppException(error))
    }

  def delete(imageId: ImageId): F[Boolean]

/**
 * Best-effort physical-capacity probe used before external storage I/O.
 *
 * It cannot make account quotas atomic with a later save. DB-backed quota ownership therefore
 * belongs to [[momo.api.repositories.SourceImagesRepository.reserveWithinQuota]].
 */
trait ImageStorageCapacityInspector[F[_]]:
  def diskUsage: F[Option[ImageDiskUsage]]

/** Runs one bounded cleanup batch while owning its reference-consistency policy internally. */
trait ImageOrphanCleaner[F[_]]:
  def runOnce: F[Int]
