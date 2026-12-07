package momo.api.usecases.images

import cats.Monad
import cats.syntax.all.*

import momo.api.domain.StoredImage
import momo.api.domain.ids.AccountId
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageStorage, ImageUpload, SourceImageIdempotencyHash}

final class UploadImage[F[_]: Monad](
    imageStore: ImageStorage[F],
    admission: ImageStorageAdmission[F],
):
  def run(
      ownerAccountId: AccountId,
      image: ImageUpload,
      idempotencyHash: Option[SourceImageIdempotencyHash],
  ): F[Either[AppError, StoredImage]] =
    admission.ensureCanAccept(ownerAccountId, image.length.toLong).flatMap {
      case Left(error) => error.asLeft[StoredImage].pure[F]
      case Right(_) => imageStore.save(ownerAccountId, image, idempotencyHash)
    }
