package momo.api.domain

import java.time.Instant

import momo.api.domain.ids.*

final case class OcrSubmissionMember(
    input: OcrSubmissionMember.Input,
    outcome: OcrSubmissionMember.Outcome
)

object OcrSubmissionMember:
  final case class Input(
      screenType: ScreenType,
      uploadIdempotencyKeyHash: String,
      imageSha256: String,
      imageByteLength: Int,
  ) derives CanEqual:
    def pending: OcrSubmissionMember = OcrSubmissionMember(this, Outcome.Pending)

    def matchesUpload(keyHash: String, sha256: Option[String], bytes: Option[Long]): Boolean =
      uploadIdempotencyKeyHash == keyHash && sha256.contains(imageSha256) &&
        bytes.contains(imageByteLength.toLong)

  enum Outcome derives CanEqual:
    case Pending
    case Registered(jobId: OcrJobId)
    case Failed(reason: Failure)

  enum Failure(val wire: String) derives CanEqual:
    case AdmissionFailed extends Failure("admission_failed")
    case AdmissionTimeout extends Failure("admission_timeout")

/** The member set and reading conditions are immutable after admission. */
final case class OcrSubmission(
    id: String,
    ownerAccountId: AccountId,
    matchDraftId: MatchDraftId,
    ocrHints: OcrJobHints,
    status: String,
    admissionDeadline: Instant,
    createdAt: Instant,
    finishedAt: Option[Instant],
    members: List[OcrSubmissionMember],
):
  def member(screenType: ScreenType): Option[OcrSubmissionMember] =
    members.find(_.input.screenType == screenType)

  /** Evaluate fresh admission only; registered jobs are replayed before this decision. */
  def canAdmit(screenType: ScreenType, now: Instant): Boolean =
    status == "open" && now.isBefore(admissionDeadline) &&
      member(screenType).exists(_.outcome == OcrSubmissionMember.Outcome.Pending)

  def sameRequest(other: OcrSubmission): Boolean =
    ownerAccountId == other.ownerAccountId && matchDraftId == other.matchDraftId &&
      ocrHints == other.ocrHints && orderedInputs == other.orderedInputs

  private def orderedInputs: List[OcrSubmissionMember.Input] =
    members.map(_.input).sortBy(_.screenType.wire)

object OcrSubmission:
  def validateNewMembers(members: List[OcrSubmissionMember.Input]): Either[String, Unit] =
    if members.isEmpty || members.size > 3 ||
      members.map(_.screenType).distinct.size != members.size ||
      members.map(_.uploadIdempotencyKeyHash).distinct.size != members.size
    then Left("Choose one to three distinct OCR screen types.")
    else if members.exists(_.screenType == ScreenType.Auto) then
      Left("Choose an explicit OCR screen type.")
    else Right(())
