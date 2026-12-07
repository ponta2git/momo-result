package momo.api.ports.storage

import java.io.{ByteArrayInputStream, InputStream}

import momo.api.errors.AppError

/** Owns the request bytes so the replay fingerprint and every storage attempt describe the same image. */
final class ImageUpload private (private val bytes: Array[Byte], val contentType: Option[String]):
  val length: Int = bytes.length
  lazy val sha256: Sha256Hex = Sha256Hex.digest(bytes)

  def validate: Either[AppError, ImageUpload.Validated] =
    ImageValidation.validate(bytes, contentType).map(new ImageUpload.Validated(this, _))

object ImageUpload:
  def copyOf(bytes: Array[Byte], contentType: Option[String]): ImageUpload =
    new ImageUpload(bytes.clone(), contentType)

  final class Validated private[ImageUpload] (
      upload: ImageUpload,
      format: ImageValidation.ValidatedImage,
  ):
    export upload.{length, sha256}
    export format.{dimensions, imageType}

    def openStream(): InputStream = new ByteArrayInputStream(upload.bytes)

    def metadataFor(key: SourceImageObjectKey)
        : Either[SourceImageObjectFailure, SourceImageObjectMetadata] =
      Either.cond(
        key.value.endsWith(s".${imageType.extension}"),
        SourceImageObjectMetadata(key, imageType.mediaType, length.toLong, sha256, None),
        SourceImageObjectFailure.IntegrityViolation,
      )
