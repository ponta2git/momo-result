package momo.api.adapters.postgres

import cats.syntax.all.*
import io.circe.Json

import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract
import momo.api.domain.{SeriesAnalysisArtifactRef, SeriesAnalysisScope, SeriesReviewStatus}
import momo.api.errors.AppError

/**
 * The stored review contains private evidence for the worker. Project it before hydration:
 * only member identifiers and scope come from the review. Readings must come from the
 * separately validated publication for that member and artifact.
 */
private[postgres] object PostgresSeriesAnalysisReviewProjection:
  import SeriesReviewStatus.*

  final case class Reading(
      id: String,
      artifact: SeriesAnalysisArtifactRef,
      scope: SeriesAnalysisScope,
      memberId: String,
      matchCount: Int,
      rules: String,
      body: Json,
  )

  /** Snapshot at the time this resource is requested, including matches not cited by the AI. */
  final case class Previous(
      pointer: String,
      contractId: String,
      revisions: Map[String, Long],
      reading: Reading,
  )

  final case class Publication(
      currentArtifactId: String,
      rules: String,
      status: SeriesReviewStatus,
      permitted: Boolean,
      current: Option[Reading],
      revisions: Map[String, Long],
      previous: Option[Previous],
  )

  def apply(
      chunk: DecodedSeriesAnalysisChunk,
      supported: Boolean,
      publications: Map[String, Publication],
  ): Either[AppError, DecodedSeriesAnalysisChunk] =
    val root = chunk.payload.hcursor
    val invalid = AppError.Internal("Invalid review publication.")
    for
      version <- root.downField("schemaVersion").focus.toRight(invalid)
      scope <- root.downField("scope").focus.toRight(invalid)
      count <- scope.hcursor.get[Int]("matchCount").leftMap(_ => invalid)
      entries <- root.get[List[Json]]("playbookByPlayer").leftMap(_ => invalid)
      ids <- entries.traverse(_.hcursor.downField("player").get[String]("memberId").leftMap(_ =>
        invalid
      ))
      _ <- Either.cond(ids.isEmpty == (count == 0) && ids.sorted == chunk.memberIds, (), invalid)
      players = ids.map(member =>
        player(chunk, member, count, supported, publications.get(member))
      )
      projected = Json.obj(
        "schemaVersion" -> version,
        "scope" -> scope,
        "players" -> Json.fromValues(players),
      )
    yield chunk.copy(
      payload = projected,
      nodeCount = PostgresSeriesAnalysisChunkCodec.jsonNodeCount(projected),
    )

  private def player(
      chunk: DecodedSeriesAnalysisChunk,
      member: String,
      count: Int,
      supported: Boolean,
      publication: Option[Publication],
  ): Json =
    val available = publication.filter(p =>
      supported && count > 0 && p.permitted && p.rules.nonEmpty &&
        p.status != Unsupported &&
        p.currentArtifactId == chunk.artifact.artifactId
    )

    def checked(p: Publication, reading: Reading, revisions: Map[String, Long]): Option[Json] =
      val json = reading.body.mapObject(_.add("readingId", Json.fromString(reading.id)))
      Option.when(
        reading.rules == p.rules && reading.scope == chunk.scope &&
          reading.memberId == member &&
          SeriesAnalysisPayloadValidator.validReading(json, reading.matchCount, revisions)
      )(json)

    val current = available.flatMap(p =>
      p.current.filter(r =>
        r.artifact == chunk.artifact && r.matchCount == count
      ).flatMap(checked(p, _, p.revisions))
    )
    val state =
      if !supported || publication.exists(_.status == Unsupported) then Unsupported
      else if current.isDefined then Ready
      else
        available.map(p => if p.status == Ready then Failed else p.status).getOrElse(NotGenerated)

    val previous = state match
      case NotGenerated | Reserved | Generating | Failed | BudgetShortfall =>
        for
          p <- available
          if p.status == state
          old <- p.previous
          reading = old.reading
          if compatible(chunk.artifact, count, p, old)
          answer <- checked(p, reading, old.revisions)
        yield Json.obj(
          "artifact" -> PostgresSeriesAnalysisChunkCodec.artifactJson(reading.artifact),
          "matchCount" -> Json.fromInt(reading.matchCount),
          "reading" -> answer,
        )
      case Ready | Unsupported => None
    Json.obj(
      "memberId" -> Json.fromString(member),
      "status" -> Json.fromString(state.wire),
      "current" -> current.getOrElse(Json.Null),
      "previous" -> previous.getOrElse(Json.Null),
    )

  private def compatible(
      current: SeriesAnalysisArtifactRef,
      count: Int,
      publication: Publication,
      previous: Previous,
  ): Boolean =
    val old = previous.reading.artifact
    previous.pointer == old.artifactId && old.artifactId != current.artifactId &&
    old.inputRevision <= current.inputRevision &&
    old.gameTitleId == current.gameTitleId && old.algorithmVersion == current.algorithmVersion &&
    SeriesAnalysisArtifactContract.supports(old.artifactSchemaVersion, Some(previous.contractId)) &&
    // An identical republication keeps the count. Added games may all belong
    // to a different season or map, but must increase the overall count.
    previous.reading.matchCount > 0 && previous.reading.matchCount <= count &&
    (if old.inputRevision == current.inputRevision then previous.reading.matchCount == count
     else
       previous.reading.scope != SeriesAnalysisScope.Overall ||
       previous.reading.matchCount < count) &&
    previous.revisions.size == previous.reading.matchCount &&
    publication.revisions.size == count &&
    previous.revisions.forall { case (id, revision) =>
      publication.revisions.get(id).contains(revision)
    }
end PostgresSeriesAnalysisReviewProjection
