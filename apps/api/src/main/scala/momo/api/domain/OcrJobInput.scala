package momo.api.domain

import momo.api.domain.ids.*

final case class OcrJobInput(
    jobId: OcrJobId,
    draftId: OcrDraftId,
    imageId: ImageId,
    imageLocation: StoredImageLocation,
    imageSha256: String,
    imageByteLength: Long,
    imageMediaType: String,
    requestedScreenType: ScreenType,
    hints: OcrJobHints,
    requestId: Option[String],
)

object OcrJobInput:

  def initial(
      jobId: OcrJobId,
      draftId: OcrDraftId,
      screenType: ScreenType,
      image: StoredImage,
      hints: OcrJobHints,
      requestId: Option[String],
  ): OcrJobInput = OcrJobInput(
    jobId = jobId,
    draftId = draftId,
    imageId = image.imageId,
    imageLocation = image.location,
    imageSha256 = image.sha256,
    imageByteLength = image.sizeBytes,
    imageMediaType = image.mediaType,
    requestedScreenType = screenType,
    hints = hints,
    requestId = requestId,
  )
