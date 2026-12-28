package momo.api.domain

import java.time.Instant

import momo.api.domain.ids.GameTitleId
import momo.api.errors.AppError

/** A charge decision is independent of the generation queue and the current publication. */
object SeriesInsightSettlement:
  val states = List("unknown", "estimated", "resolved")
  val reasons = List(
    "provider_not_received",
    "provider_usage",
    "billing_record",
    "records_inconclusive",
    "records_unavailable",
  )
  private val reference = "[0-9a-f]{64}".r

  final case class Query(title: Option[GameTitleId], state: String, after: Option[String]):
    def validate: Either[AppError, Query] = Either.cond(
      states.contains(state) && after.forall(reference.matches),
      this,
      AppError.ValidationFailed("Invalid charge state or cursor.")
    )

  final case class Command(
      attemptRef: String,
      action: String,
      basis: String,
      amountMicros: Long,
      reasonCode: String,
  ) derives CanEqual:
    // Keep provider payloads, account identifiers and unrestricted notes out of the ledger.
    def validate: Either[AppError, Command] =
      val evidence = basis match
        case "no_delivery" => action == "resolve" && amountMicros == 0 &&
          reasonCode == "provider_not_received"
        case "usage" => (action == "resolve" || action == "correct") &&
          (reasonCode == "provider_usage" || reasonCode == "billing_record")
        case "maximum" => action == "resolve" && amountMicros > 0 &&
          (reasonCode == "records_inconclusive" || reasonCode == "records_unavailable")
        case _ => false
      Either.cond(
        evidence && amountMicros >= 0 && reference.matches(attemptRef),
        this,
        AppError.ValidationFailed("Check the charge reference, decision, amount and evidence.")
      )

    def validateAgainst(
        status: String,
        maxMicros: Long,
        originalBasis: Option[String],
        corrected: Boolean,
    ): Either[AppError, Unit] =
      if amountMicros > maxMicros || (basis == "maximum" && amountMicros != maxMicros) then
        Left(AppError.ValidationFailed("The amount must match the reserved charge bounds."))
      else
        Either.cond(
          (action == "resolve" && status == "unknown" && originalBasis.isEmpty) ||
            (action == "correct" && status == "settled" && originalBasis.contains("maximum") &&
              !corrected),
          (),
          AppError.Conflict("Review the current charge before settling.")
        )

  final case class Receipt(
      attemptRef: String,
      month: String,
      action: String,
      basis: String,
      amountMicros: Long,
      reasonCode: String,
      decidedAt: Instant,
  )
  final case class Decision(
      basis: String,
      amountMicros: Long,
      reasonCode: String,
      decidedAt: Instant,
      decidedBy: Option[String],
  )
  final case class Attempt(
      attemptRef: String,
      gameTitleName: Option[String],
      memberName: Option[String],
      scopeKind: String,
      seasonName: Option[String],
      mapName: Option[String],
      sentAt: Instant,
      month: String,
      maxMicros: Long,
      cause: String,
      original: Option[Decision],
      correction: Option[Decision],
  )
  final case class Page(state: String, items: List[Attempt], next: Option[String])
