package momo.api.endpoints

import io.circe.{Codec, Encoder}
import sttp.model.StatusCode
import sttp.tapir.*
import sttp.tapir.json.circe.*

import momo.api.domain.SeriesInsight.*
import momo.api.endpoints.CommonEndpoint.{SecuredMutation, SecuredRead}

final case class SeriesInsightRequest(
    gameTitleId: String,
    mode: String,
    quote: String,
    confirmedTargets: Int,
    confirmedMaxMicros: Long,
    confirmRebuild: Boolean,
) derives Codec.AsObject

final case class SeriesInsightControlsRequest(
    gameTitleId: String,
    expectedVersion: Option[String],
    ocrEnabled: Boolean,
    manualEnabled: Boolean,
    dispatchEnabled: Boolean,
    readingEnabled: Boolean,
) derives Codec.AsObject

object SeriesInsightEndpoints:
  private val noStore = header("Cache-Control", "private, no-store")
  private val base = "api" / "admin" / "series-analysis" / "insights"

  // Optional fields are absent on the wire, including after an idempotency replay.
  private def omitMissing[A](codec: Codec.AsObject[A]): Codec.AsObject[A] =
    Codec
      .AsObject
      .from(
        codec,
        Encoder
          .AsObject
          .instance(value =>
            codec.encodeObject(value).filter { case (_, field) => !field.isNull }
          )
      )

  given Codec.AsObject[Controls] = omitMissing(Codec.AsObject.derived[Controls])
  given Codec.AsObject[Accepted] = Codec.AsObject.derived
  private given Codec.AsObject[ReservationEstimate] = Codec.AsObject.derived
  private given Codec.AsObject[Batch] = omitMissing(Codec.AsObject.derived[Batch])
  private given Codec.AsObject[Budget] = Codec.AsObject.derived
  private given Codec.AsObject[Estimate] = Codec.AsObject.derived
  private given Codec.AsObject[Overview] = omitMissing(Codec.AsObject.derived[Overview])

  private def named[A](schema: Schema[A], name: String): Schema[A] =
    schema.name(Schema.SName("SeriesInsight" + name))
  private def choices(values: String*): Validator[String] =
    Validator.enumeration(values.toList, value => Some(value))

  private given Schema[Controls] = named(Schema.derived[Controls], "Controls")
  private given Schema[Accepted] = named(
    Schema.derived[Accepted].modify(_.status)(_.validate(choices("ready", "waiting"))),
    "Accepted"
  )
  private given Schema[ReservationEstimate] =
    named(Schema.derived[ReservationEstimate], "ReservationEstimate")
  private given Schema[Batch] = named(
    Schema
      .derived[Batch]
      .modify(_.status)(_.validate(choices(
        "preparing",
        "running",
        "succeeded",
        "partial",
        "failed",
        "insufficient",
        "cancelled"
      ))),
    "Batch"
  )
  private given Schema[Budget] = named(Schema.derived[Budget], "Budget")
  private given Schema[Estimate] = named(Schema.derived[Estimate], "Estimate")
  private given Schema[Overview] = named(
    Schema
      .derived[Overview]
      .modify(_.analysisStatus)(_.validate(choices("current", "updating", "unavailable")))
      .modifyUnsafe[String]("latestRequestStatus", Schema.ModifyCollectionElements)(
        _.validate(choices("waiting", "ready", "attached", "reconfirm", "failed", "cancelled"))
      ),
    "Overview"
  )
  private given Schema[SeriesInsightRequest] = Schema
    .derived[SeriesInsightRequest]
    .modify(_.mode)(_.validate(choices("fill", "rebuild")))
  private given Schema[SeriesInsightControlsRequest] = Schema.derived

  val preview: SecuredRead[(String, String, String), ReservationEstimate] = endpoint
    .securityIn(CommonEndpoint.accountHeader)
    .get
    .in("api" / "analytics" / "series-comparison" / "v2" / "insight-reservation")
    .in(query[String]("gameTitleId"))
    .in(query[String]("seasonMasterId"))
    .in(query[String]("mapMasterId"))
    .errorOut(CommonEndpoint.errorOut)
    .out(jsonBody[ReservationEstimate])
    .out(noStore)
    .tag("analytics")

  val overview: SecuredRead[String, Overview] = endpoint
    .securityIn(CommonEndpoint.accountHeader)
    .get
    .in(base)
    .in(query[String]("gameTitleId"))
    .errorOut(CommonEndpoint.errorOut)
    .out(jsonBody[Overview])
    .out(noStore)
    .tag("admin-analysis")

  val configure: SecuredMutation[(Option[String], SeriesInsightControlsRequest), Controls] =
    endpoint
      .securityIn(CommonEndpoint.accountHeader.and(CommonEndpoint.csrfHeader))
      .post
      .in(base / "controls")
      .in(CommonEndpoint.idempotencyKeyHeader)
      .in(jsonBody[SeriesInsightControlsRequest])
      .errorOut(CommonEndpoint.errorOut)
      .out(jsonBody[Controls])
      .out(noStore)
      .tag("admin-analysis")

  val request: SecuredMutation[(Option[String], SeriesInsightRequest), Accepted] = endpoint
    .securityIn(CommonEndpoint.accountHeader.and(CommonEndpoint.csrfHeader))
    .post
    .in(base / "requests")
    .in(CommonEndpoint.idempotencyKeyHeader)
    .in(jsonBody[SeriesInsightRequest])
    .errorOut(CommonEndpoint.errorOut)
    .out(statusCode(StatusCode.Accepted))
    .out(jsonBody[Accepted])
    .out(noStore)
    .tag("admin-analysis")
