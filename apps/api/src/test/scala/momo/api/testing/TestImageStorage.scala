package momo.api.testing

import cats.effect.std.Random
import cats.effect.{Ref, Sync}
import cats.syntax.all.*
import fs2.Stream

import momo.api.domain.ids.{AccountId, ImageId}
import momo.api.domain.{StoredImage, StoredImageLocation}
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageStorage, ImageUpload, SourceImageIdempotencyHash}

/** Supplies image descriptors and bytes to HTTP, OCR and download tests. */
object TestImageStorage:
  def create[F[_]: Sync: Random]: F[ImageStorage[F]] = create(Sync[F].pure(Option.empty[AppError]))

  def create[F[_]: Sync: Random](saveFailure: F[Option[AppError]]): F[ImageStorage[F]] = Ref
    .of[F, Map[ImageId, (StoredImage, ImageUpload.Validated)]](Map.empty).map { images =>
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
                  images.update(_.updated(id, (stored, validated))).as(stored)
                }
              }
          }

        def find(imageId: ImageId): F[Option[StoredImage]] =
          images.get.map(_.get(imageId).map(_._1))

        def readStream(image: StoredImage): Stream[F, Byte] =
          fs2.io.readInputStream(images.get.map(_(image.imageId)._2.openStream()), 8192)

        def delete(imageId: ImageId): F[Boolean] =
          images.modify(values => values.removed(imageId) -> values.contains(imageId))
    }
