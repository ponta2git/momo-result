package momo.api.testing

import cats.effect.std.Random
import cats.effect.{Ref, Sync}
import cats.syntax.all.*
import fs2.Stream

import momo.api.domain.ids.{AccountId, ImageId}
import momo.api.domain.{OcrSubmissionMember, StoredImage, StoredImageLocation}
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageStorage, ImageUpload, SourceImageIdempotencyHash}

/** Supplies image descriptors and bytes to HTTP, OCR and download tests. */
object TestImageStorage:
  private final case class Upload(
      owner: AccountId,
      key: SourceImageIdempotencyHash,
      stored: StoredImage,
      bytes: ImageUpload.Validated
  )

  def create[F[_]: Sync: Random]: F[ImageStorage[F]] = create(Sync[F].pure(Option.empty[AppError]))

  def create[F[_]: Sync: Random](saveFailure: F[Option[AppError]]): F[ImageStorage[F]] = Ref
    .of[F, Map[ImageId, Upload]](Map.empty).map { images =>
      new ImageStorage[F]:
        def save(
            ownerAccountId: AccountId,
            image: ImageUpload,
            idempotencyHash: Option[SourceImageIdempotencyHash]
        )
            : F[Either[AppError, StoredImage]] =
          saveFailure.flatMap {
            case Some(error) => error.asLeft[StoredImage].pure[F]
            case None => image.validate.traverse { validated =>
                ImageId.fresh[F].flatMap { id =>
                  val stored = StoredImage(
                    id,
                    StoredImageLocation(id.value),
                    validated.imageType.mediaType,
                    validated.length.toLong,
                    validated.sha256.value
                  )
                  val key = idempotencyHash.getOrElse(SourceImageIdempotencyHash.uniqueFor(id))
                  images.update(_.updated(
                    id,
                    Upload(ownerAccountId, key, stored, validated)
                  )).as(stored)
                }
              }
          }

        def find(imageId: ImageId): F[Option[StoredImage]] =
          images.get.map(_.get(imageId).map(_.stored))

        def findForOcr(imageId: ImageId, owner: AccountId, member: OcrSubmissionMember.Input)
            : F[Either[AppError, StoredImage]] = images.get.map(_.get(imageId) match
          case Some(upload)
              if upload.owner == owner && member.matchesUpload(
                upload.key.value,
                Some(upload.stored.sha256),
                Some(upload.stored.sizeBytes)
              ) => Right(upload.stored)
          case Some(_) =>
            Left(AppError.Conflict("This submission member does not match the image."))
          case None => Left(AppError.NotFound("image", imageId.value)))

        def readStream(image: StoredImage): Stream[F, Byte] =
          fs2.io.readInputStream(images.get.map(_(image.imageId).bytes.openStream()), 8192)

        def delete(imageId: ImageId): F[Boolean] =
          images.modify(values => values.removed(imageId) -> values.contains(imageId))
    }
