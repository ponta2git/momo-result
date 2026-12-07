package momo.api.http

import sttp.model.Part

import momo.api.errors.AppError
import momo.api.ports.storage.ImageUpload

private[http] final case class MultipartUpload(
    fileName: Option[String],
    image: ImageUpload,
)

private[http] object MultipartUpload:
  def file(parts: Seq[Part[Array[Byte]]]): Either[AppError, MultipartUpload] = parts
    .filter(_.name == "file").toList match
    case Nil => Left(AppError.ValidationFailed("Multipart field 'file' is required."))
    case part :: Nil =>
      Right(MultipartUpload(
        part.fileName,
        ImageUpload.copyOf(part.body, part.contentType.map(_.toString))
      ))
    case _ => Left(AppError.ValidationFailed("Multipart field 'file' must be provided once."))
