package momo.api.adapters.postgres

import java.time.Instant

import scala.collection.mutable
import scala.util.control.NoStackTrace

import cats.syntax.all.*
import io.circe.jawn.JawnParser
import io.circe.{Json, JsonObject, Printer}

import momo.api.config.SeriesAnalysisReadConfig
import momo.api.contracts.seriesanalysis.{
  SeriesAnalysisArtifactContract,
  SeriesAnalysisResponseSchemas
}
import momo.api.domain.*
import momo.api.domain.ids.{GameTitleId, MatchId, MemberId}
import momo.api.errors.AppError
import momo.api.util.Sha256

/** Owner and revision were read in the same statement snapshot as the pinned chunk. */
private[postgres] final case class SeriesAnalysisMatchSnapshot(
    sourceMatchRevision: Long,
    ownerMemberId: MemberId,
)

private[postgres] final case class SeriesAnalysisStoredChunk(
    artifactId: String,
    artifactGameTitleId: GameTitleId,
    inputRevision: Long,
    algorithmVersion: String,
    artifactSchemaVersion: Int,
    validationContractId: Option[String],
    publishedAt: Instant,
    scopeKind: Option[String],
    payload: Option[Array[Byte]],
    encodedBytes: Option[Int],
    decodedBytes: Option[Int],
    itemCount: Option[Int],
    nestingDepth: Option[Int],
    checksum: Option[String],
    radarBasisCreatedAt: Option[Instant] = None,
    radarBasisAppliedAt: Option[Instant] = None,
):
  def artifact: SeriesAnalysisArtifactRef = SeriesAnalysisArtifactRef(
    artifactId,
    artifactGameTitleId,
    inputRevision,
    algorithmVersion,
    artifactSchemaVersion,
    publishedAt,
    radarBasisCreatedAt,
    radarBasisAppliedAt,
  )

/**
 * Validated JSON retained only inside the Postgres adapter. The repository boundary exposes the
 * final bounded UTF-8 bytes, so HTTP rendering cannot create another full JSON String.
 */
private[postgres] final case class DecodedSeriesAnalysisChunk(
    artifact: SeriesAnalysisArtifactRef,
    scope: SeriesAnalysisScope,
    payload: Json,
    memberIds: List[String],
    nodeCount: Int,
)

// Allocation-free bounded scans, copy-on-write hydration and Appendable counters are deliberately
// imperative so a maximum chunk does not create iterator and accumulator copies.
// scalafix:off DisableSyntax.var
private[postgres] object PostgresSeriesAnalysisChunkCodec:
  private val MaximumMemberCount = 4

  private final case class JsonInspection(
      depth: Int,
      nodeCount: Int,
      memberIds: List[String],
      tooManyMembers: Boolean,
      invalidUnicode: Boolean,
  )

  def decode(
      row: SeriesAnalysisStoredChunk,
      request: SeriesAnalysisChunkRequest,
      config: SeriesAnalysisReadConfig,
      sourceMatchRevision: Option[Long],
  ): Either[AppError, DecodedSeriesAnalysisChunk] =
    decode(row, request, config, sourceMatchRevision, reviewSupported = false, readings = None)

  def decode(
      row: SeriesAnalysisStoredChunk,
      request: SeriesAnalysisChunkRequest,
      config: SeriesAnalysisReadConfig,
      sourceMatchRevision: Option[Long],
      reviewSupported: Boolean,
      readings: Option[PostgresSeriesInsightReadings.Snapshot],
  ): Either[AppError, DecodedSeriesAnalysisChunk] =
    val metadata = (
      row.scopeKind,
      row.payload,
      row.encodedBytes,
      row.decodedBytes,
      row.itemCount,
      row.nestingDepth,
      row.checksum,
    ).tupled.toRight(AppError.AnalysisScopeNotInArtifact())
    metadata.flatMap { case (scopeKind, payload, encoded, decoded, itemCount, depth, checksum) =>
      val metadataValid =
        SeriesAnalysisArtifactContract.supports(
          row.artifactSchemaVersion,
          row.validationContractId,
        ) &&
          scopeKind == request.scope.kind && encoded >= 2 && decoded == encoded && itemCount >= 0 &&
          depth >= 1 && encoded.toLong <= config.maxEncodedBytes &&
          decoded.toLong <= config.maxDecodedBytes && itemCount <= config.maxItemCount &&
          depth <= config.maxNestingDepth && payload.length == encoded &&
          checksum == sha256(payload)
      for
        _ <- Either.cond(
          metadataValid,
          (),
          AppError.Internal(
            "Invalid analysis artifact metadata."
          )
        )
        _ <- validateUtf8(payload)
        nodeLimit = config.admittedJsonNodeLimit(encoded.toLong)
        _ <- validateJsonTextBounds(payload, config.maxNestingDepth, nodeLimit)
        // The schema now sees the parsed tree. Reject duplicates before any value can be hidden.
        json <- JawnParser(
          math.min(config.maxDecodedBytes, Int.MaxValue.toLong).toInt,
          allowDuplicateKeys = false,
        )
          .parseByteArray(payload)
          .leftMap(_ => AppError.Internal("Invalid analysis artifact payload."))
        inspection <- inspectJson(json, config.maxNestingDepth, nodeLimit)
        _ <- Either.cond(
          !inspection.tooManyMembers,
          (),
          AppError.Internal("Analysis artifact contains too many member identifiers."),
        )
        _ <- Either.cond(
          !inspection.invalidUnicode,
          (),
          AppError.Internal("Analysis artifact contains invalid Unicode."),
        )
        _ <- validateDecodedJson(
          json,
          request,
          sourceMatchRevision,
          row.artifactSchemaVersion,
          depth,
          inspection.depth,
        )
        chunk = DecodedSeriesAnalysisChunk(
          row.artifact,
          request.scope,
          json,
          inspection.memberIds,
          inspection.nodeCount,
        )
        projected <- request.kind match
          case SeriesAnalysisChunkKind.Review =>
            val publications =
              readings.fold(Map.empty[String, PostgresSeriesAnalysisReviewProjection.Publication])(
                _.publications(
                  chunk,
                  raw => decodeReading(raw, config, encoded, inspection.nodeCount)
                )
              )
            PostgresSeriesAnalysisReviewProjection(chunk, reviewSupported, publications)
          case SeriesAnalysisChunkKind.MatchContext =>
            val matched = json.hcursor.downField("match").withFocus(publicMatch).top
            matched.toRight(AppError.Internal("Missing match context.")).map(value =>
              chunk.copy(payload = value, nodeCount = jsonNodeCount(value))
            )
          case _ => chunk.asRight[AppError]
      yield projected
    }

  // The current and previous readings are mutually exclusive for a player. Charge all four
  // against the same materialization permit as the private review. A corrupt reading should
  // suppress that player’s answer without blocking the remaining players.
  private def decodeReading(
      raw: Array[Byte],
      config: SeriesAnalysisReadConfig,
      storedBytes: Int,
      storedNodes: Int
  ): Option[Json] =
    val bytes = storedBytes.toLong + MaximumMemberCount.toLong * raw.length
    val nodes = (config.admittedJsonNodeLimit(bytes) - storedNodes) / MaximumMemberCount
    for
      _ <- Option.when(bytes <= config.maxEncodedBytes && bytes <= config.maxDecodedBytes &&
        nodes > 0)(())
      _ <- validateJsonTextBounds(raw, config.maxNestingDepth, nodes).toOption
      json <- JawnParser(raw.length, allowDuplicateKeys = false).parseByteArray(raw).toOption
    yield json

  def hydrateAndRender(
      chunk: DecodedSeriesAnalysisChunk,
      memberNames: Map[String, String],
      scopeName: Option[String],
      config: SeriesAnalysisReadConfig,
      mapNames: Map[String, String],
  ): Either[AppError, SeriesAnalysisChunk] =
    hydrateAndRender(chunk, memberNames, scopeName, config, mapNames, None, Map.empty)

  def hydrateAndRender(
      chunk: DecodedSeriesAnalysisChunk,
      memberNames: Map[String, String],
      scopeName: Option[String],
      config: SeriesAnalysisReadConfig,
      mapNames: Map[String, String],
      achievementMetadata: Option[AchievementDisplayMetadata],
      matchNotes: Map[String, String],
  ): Either[AppError, SeriesAnalysisChunk] = scopeName
    .filter(displayName =>
      displayName.nonEmpty && memberNames.values.forall(_.nonEmpty) &&
        memberNames.keySet == chunk.memberIds.toSet
    )
    .toRight(AppError.Internal("Analysis display metadata is unavailable."))
    .flatMap { displayName =>
      Either.cond(
        chunk.nodeCount +
          PostgresSeriesAnalysisEvidenceNotes.addedNodeCount(chunk.payload) <= config.maxJsonNodes,
        achievementMetadata.fold(
          PostgresSeriesAnalysisEvidenceNotes.hydrate(
            hydratePayload(chunk, memberNames, displayName, mapNames),
            matchNotes,
          )
        )(
          PostgresAchievementDisplayOps.hydrate(
            hydratePayload(chunk, memberNames, displayName, mapNames),
            _
          )
        ),
        AppError.Internal("Analysis artifact exceeds the JSON node bound."),
      )
    }
    .flatMap(renderJson(_, config.maxResponseBytes))
    .map(bytes => SeriesAnalysisChunk(chunk.artifact, chunk.scope, bytes))

  private def publicMatch(value: Json): Json =
    val retained = value.mapObject(_.filterKeys(SeriesAnalysisResponseSchemas.matchFields.contains))
    retained.mapObject(fields =>
      fields("players").fold(fields)(players =>
        fields.add(
          "players",
          players.mapArray(
            _.map(
              _.mapObject(_.filterKeys(SeriesAnalysisResponseSchemas.matchPlayerFields.contains))
            )
          )
        )
      )
    )

  def includedContext(
      chunk: DecodedSeriesAnalysisChunk,
      snapshot: SeriesAnalysisMatchSnapshot,
  ): Either[AppError, DecodedSeriesAnalysisChunk] =
    val owner = snapshot.ownerMemberId.value
    val matched = chunk.payload.hcursor.downField("match").focus
    val players = matched.flatMap(_.hcursor.downField("players").focus).flatMap(_.asArray)
    val ownerIsPlayer = players.exists(values =>
      values.size <= MaximumMemberCount &&
        values.exists(_.hcursor.get[String]("memberId").contains(owner))
    )
    Either.cond(
      owner.nonEmpty && owner.length <= 4096 &&
        owner.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= 4096 && ownerIsPlayer,
      chunk.copy(
        payload = chunk.payload.mapObject(fields =>
          fields.remove("sourceMatchRevision").add(
            "inclusion",
            Json.obj(
              "status" -> Json.fromString("included"),
              "sourceMatchRevision" -> Json.fromString(snapshot.sourceMatchRevision.toString),
            ),
          ).add(
            "match",
            matched.getOrElse(Json.Null).mapObject(
              _.add("ownerMemberId", Json.fromString(owner))
            ),
          )
        ),
        // Revision moves under inclusion; its wrapper, status and owner add three nodes.
        nodeCount = chunk.nodeCount + 3,
      ),
      AppError.Internal("Analysis match owner is not a valid participant."),
    )

  def excludedContext(
      artifact: SeriesAnalysisArtifactRef,
      scope: SeriesAnalysisScope,
      matchId: MatchId,
      reason: SeriesAnalysisMatchContextExclusion,
  ): DecodedSeriesAnalysisChunk =
    val payload = Json.obj(
      "schemaVersion" -> Json.fromInt(2),
      "artifact" -> artifactJson(artifact),
      "scope" -> scopeJson(scope),
      "matchId" -> Json.fromString(matchId.value),
      "inclusion" -> Json.obj("status" -> Json.fromString(reason.wire)),
      "match" -> Json.Null,
    )
    DecodedSeriesAnalysisChunk(
      artifact,
      scope,
      payload,
      memberIds = Nil,
      nodeCount = jsonNodeCount(payload),
    )

  private[postgres] def renderJson(
      json: Json,
      maximumBytes: Long,
  ): Either[AppError, Array[Byte]] =
    try
      val counter = new CountingUtf8Appendable(maximumBytes)
      Printer.noSpaces.unsafePrintToAppendable(json, counter)
      val output = new Array[Byte](counter.size)
      val writer = new ArrayUtf8Appendable(output)
      Printer.noSpaces.unsafePrintToAppendable(json, writer)
      Either.cond(
        writer.size == output.length,
        output,
        AppError.Internal("Analysis response encoding failed."),
      )
    catch
      case _: Utf8LimitExceeded =>
        AppError.Internal("Analysis response exceeds the configured bound.").asLeft

  private def hydratePayload(
      chunk: DecodedSeriesAnalysisChunk,
      names: Map[String, String],
      scopeName: String,
      mapNames: Map[String, String],
  ): Json =
    val memberHydrated = hydrateMemberObjects(chunk.payload, names, mapNames)
    val storedScope = memberHydrated.hcursor.downField("scope").focus
      .flatMap(_.asObject).orElse(scopeJson(chunk.scope).asObject)
      .getOrElse(io.circe.JsonObject.empty)
    val hydratedScope = Json.fromJsonObject(
      storedScope.add("displayName", Json.fromString(scopeName))
    )
    memberHydrated.mapObject(jsonObject =>
      jsonObject
        .add("artifact", artifactJson(chunk.artifact))
        .add("scope", hydratedScope)
    )

  /** Preserve reference identity on unchanged paths, including the leaves of large histories. */
  private def hydrateMemberObjects(
      json: Json,
      names: Map[String, String],
      mapNames: Map[String, String],
  ): Json = json.arrayOrObject(
    json,
    values =>
      var hydrated = values
      var index = 0
      while index < values.length do
        val value = values(index)
        val child = hydrateMemberObjects(value, names, mapNames)
        if child ne value then hydrated = hydrated.updated(index, child)
        index += 1
      if hydrated eq values then json else Json.fromValues(hydrated)
    ,
    fields =>
      var hydrated = fields
      fields.toIterable.foreach { case (key, value) =>
        val child = hydrateMemberObjects(value, names, mapNames)
        if child ne value then hydrated = hydrated.add(key, child)
      }
      fields("memberId").flatMap(_.asString).flatMap(names.get).foreach { name =>
        hydrated = hydrated.add("displayName", Json.fromString(name))
      }
      if isRadarMapCount(fields) then
        fields("mapMasterId").flatMap(_.asString).foreach { id =>
          hydrated = hydrated.add("displayName", mapNames.get(id).fold(Json.Null)(Json.fromString))
        }
      if hydrated eq fields then json else Json.fromJsonObject(hydrated),
  )

  private def isRadarMapCount(fields: JsonObject): Boolean =
    fields.size == 2 && fields.contains("mapMasterId") && fields.contains("matchCount")

  private[postgres] def radarMapIds(value: Json): List[String] =
    value.asObject.flatMap(_("playerRadar")).fold(List.empty[String]) { radar =>
      val ids = mutable.LinkedHashSet.empty[String]
      def collect(json: Json): Unit = json.asObject match
        case Some(fields) if isRadarMapCount(fields) =>
          fields("mapMasterId").flatMap(_.asString).foreach { id =>
            val _ = ids.add(id)
          }
        case Some(fields) => fields.values.foreach(collect)
        case None => json.asArray match
            case Some(values) => values.foreach(collect)
            case None => ()
      collect(radar)
      ids.toList
    }

  private def validateUtf8(payload: Array[Byte]): Either[AppError, Unit] = Either.cond(
    isValidUtf8(payload),
    (),
    AppError.Internal("Invalid UTF-8 analysis artifact payload."),
  )

  /** Strict RFC 3629 validation without allocating a decoded character buffer. */
  private def isValidUtf8(bytes: Array[Byte]): Boolean =
    def continuation(index: Int): Boolean =
      index < bytes.length && (bytes(index) & 0xc0) == 0x80

    var index = 0
    var valid = true
    while valid && index < bytes.length do
      val first = bytes(index) & 0xff
      if first <= 0x7f then index += 1
      else if first >= 0xc2 && first <= 0xdf then
        valid = continuation(index + 1)
        index += 2
      else if first == 0xe0 then
        valid = index + 2 < bytes.length && {
          val second = bytes(index + 1) & 0xff
          second >= 0xa0 && second <= 0xbf && continuation(index + 2)
        }
        index += 3
      else if (first >= 0xe1 && first <= 0xec) || (first >= 0xee && first <= 0xef) then
        valid = continuation(index + 1) && continuation(index + 2)
        index += 3
      else if first == 0xed then
        valid = index + 2 < bytes.length && {
          val second = bytes(index + 1) & 0xff
          second >= 0x80 && second <= 0x9f && continuation(index + 2)
        }
        index += 3
      else if first == 0xf0 then
        valid = index + 3 < bytes.length && {
          val second = bytes(index + 1) & 0xff
          second >= 0x90 && second <= 0xbf && continuation(index + 2) &&
          continuation(index + 3)
        }
        index += 4
      else if first >= 0xf1 && first <= 0xf3 then
        valid = continuation(index + 1) && continuation(index + 2) && continuation(index + 3)
        index += 4
      else if first == 0xf4 then
        valid = index + 3 < bytes.length && {
          val second = bytes(index + 1) & 0xff
          second >= 0x80 && second <= 0x8f && continuation(index + 2) &&
          continuation(index + 3)
        }
        index += 4
      else valid = false
    valid

  /** Counts values, not object keys; Jawn remains responsible for complete JSON syntax. */
  private def validateJsonTextBounds(
      bytes: Array[Byte],
      maximumDepth: Int,
      maximumNodes: Int,
  ): Either[AppError, Unit] =
    val objectContainers = new Array[Boolean](maximumDepth)
    var index = 0
    var depth = 0
    var nodeCount = 0
    var inString = false
    var escaped = false
    var expectsValue = true
    var valid = true
    while valid && nodeCount <= maximumNodes && index < bytes.length do
      val character = bytes(index) & 0xff
      if inString then
        if escaped then escaped = false
        else if character == '\\' then escaped = true
        else if character == '"' then inString = false
      else if character == '"' then
        if expectsValue then nodeCount += 1
        expectsValue = false
        inString = true
      else if character == '{' || character == '[' then
        nodeCount += 1
        if depth >= maximumDepth then valid = false
        else
          objectContainers(depth) = character == '{'
          depth += 1
          expectsValue = character == '['
      else if character == '}' || character == ']' then
        if depth <= 0 then valid = false else depth -= 1
        expectsValue = false
      else if character == ':' then expectsValue = true
      else if character == ',' then
        expectsValue = depth > 0 && !objectContainers(depth - 1)
      else if character != ' ' && character != '\t' && character != '\r' && character != '\n' &&
        expectsValue
      then
        nodeCount += 1
        expectsValue = false
      index += 1
    if nodeCount > maximumNodes then
      AppError.Internal("Analysis artifact exceeds the JSON node bound.").asLeft
    else
      Either.cond(
        valid && !inString && depth == 0,
        (),
        AppError.Internal("Analysis artifact exceeds the JSON nesting bound."),
      )

  private def inspectJson(
      json: Json,
      maximumDepth: Int,
      maximumNodes: Int,
  ): Either[AppError, JsonInspection] =
    val memberIds = mutable.HashSet.empty[String]
    // One iterator per open level. Its position gives the depth without a pair per node.
    val pending = mutable.ArrayDeque(Iterator.single(json))
    var deepest = 0
    var nodeCount = 0
    var tooManyMembers = false
    var invalidUnicode = false

    while pending.nonEmpty && nodeCount <= maximumNodes && deepest <= maximumDepth do
      val values = pending.last
      if !values.hasNext then
        val _ = pending.removeLast()
      else
        val value = values.next()
        nodeCount += 1
        deepest = math.max(deepest, pending.size)
        value.asString.foreach(string => invalidUnicode ||= !isUnicodeScalarString(string))
        val children = value.arrayOrObject(
          Iterator.empty,
          _.iterator,
          fields =>
            fields.keys.foreach(key => invalidUnicode ||= !isUnicodeScalarString(key))
            fields("memberId").flatMap(_.asString).filter(_.nonEmpty).foreach { memberId =>
              if memberIds.size < MaximumMemberCount || memberIds.contains(memberId) then
                val _ = memberIds.add(memberId)
              else tooManyMembers = true
            }
            fields.values.iterator,
        )
        if children.hasNext then pending.append(children)

    if nodeCount > maximumNodes then
      AppError.Internal("Analysis artifact exceeds the JSON node bound.").asLeft
    else if deepest > maximumDepth then
      AppError.Internal("Analysis artifact exceeds the JSON nesting bound.").asLeft
    else
      JsonInspection(
        deepest,
        nodeCount,
        memberIds.toList.sorted,
        tooManyMembers,
        invalidUnicode,
      ).asRight

  private def isUnicodeScalarString(value: String): Boolean =
    var index = 0
    var valid = true
    while valid && index < value.length do
      val character = value.charAt(index)
      if Character.isHighSurrogate(character) then
        valid = index + 1 < value.length && Character.isLowSurrogate(value.charAt(index + 1))
        index += 2
      else if Character.isLowSurrogate(character) then valid = false
      else index += 1
    valid

  // Only bounded projections and the fixed exclusion response reach this traversal.
  private[postgres] def jsonNodeCount(value: Json): Int =
    var count = 0
    def visit(node: Json): Unit =
      count += 1
      node.asArray match
        case Some(values) => values.foreach(visit)
        case None => node.asObject match
            case Some(fields) => fields.values.foreach(visit)
            case None => ()
    visit(value)
    count

  private def validateDecodedJson(
      json: Json,
      request: SeriesAnalysisChunkRequest,
      sourceMatchRevision: Option[Long],
      artifactSchemaVersion: Int,
      declaredDepth: Int,
      actualDepth: Int,
  ): Either[AppError, Unit] = Either.cond(
    SeriesAnalysisPayloadValidator.validate(
      json,
      request,
      sourceMatchRevision,
      artifactSchemaVersion,
    ) && actualDepth == declaredDepth,
    (),
    AppError.Internal("Analysis artifact schema validation failed."),
  )

  private def sha256(bytes: Array[Byte]): String =
    s"sha256:${Sha256.hex(bytes)}"

  private[postgres] def artifactJson(value: SeriesAnalysisArtifactRef): Json = Json.obj(
    "artifactId" -> Json.fromString(value.artifactId),
    "gameTitleId" -> Json.fromString(value.gameTitleId.value),
    "inputRevision" -> Json.fromString(value.inputRevision.toString),
    "algorithmVersion" -> Json.fromString(value.algorithmVersion),
    "artifactSchemaVersion" -> Json.fromInt(value.artifactSchemaVersion),
    "publishedAt" -> Json.fromString(value.publishedAt.toString),
    "radarBasisCreatedAt" ->
      value.radarBasisCreatedAt.fold(Json.Null)(at => Json.fromString(at.toString)),
    "radarBasisAppliedAt" ->
      value.radarBasisAppliedAt.fold(Json.Null)(at => Json.fromString(at.toString)),
  )

  private def scopeJson(value: SeriesAnalysisScope): Json = Json.obj(
    List(
      Some("kind" -> Json.fromString(value.kind)),
      value.seasonMasterId.map(id => "seasonMasterId" -> Json.fromString(id.value)),
      value.mapMasterId.map(id => "mapMasterId" -> Json.fromString(id.value)),
    ).flatten*
  )

  private final class Utf8LimitExceeded extends RuntimeException with NoStackTrace

  private abstract class Utf8Appendable extends Appendable:
    def size: Int
    protected def writeByte(value: Int): Unit

    final override def append(value: CharSequence): Appendable =
      val actual = java.util.Objects.requireNonNullElse(value, "null")
      append(actual, 0, actual.length)

    final override def append(value: CharSequence, start: Int, end: Int): Appendable =
      val actual = java.util.Objects.requireNonNullElse(value, "null")
      var index = start
      while index < end do
        val character = actual.charAt(index)
        if character <= 0x7f then writeByte(character)
        else if character <= 0x7ff then
          writeByte(0xc0 | character >> 6)
          writeByte(0x80 | character & 0x3f)
        else if Character.isHighSurrogate(character) && index + 1 < end &&
          Character.isLowSurrogate(actual.charAt(index + 1))
        then
          val codePoint = Character.toCodePoint(character, actual.charAt(index + 1))
          writeByte(0xf0 | codePoint >> 18)
          writeByte(0x80 | codePoint >> 12 & 0x3f)
          writeByte(0x80 | codePoint >> 6 & 0x3f)
          writeByte(0x80 | codePoint & 0x3f)
          index += 1
        else if Character.isSurrogate(character) then writeByte('?')
        else
          writeByte(0xe0 | character >> 12)
          writeByte(0x80 | character >> 6 & 0x3f)
          writeByte(0x80 | character & 0x3f)
        index += 1
      this

    final override def append(value: Char): Appendable =
      if value <= 0x7f then writeByte(value)
      else if value <= 0x7ff then
        writeByte(0xc0 | value >> 6)
        writeByte(0x80 | value & 0x3f)
      else if Character.isSurrogate(value) then writeByte('?')
      else
        writeByte(0xe0 | value >> 12)
        writeByte(0x80 | value >> 6 & 0x3f)
        writeByte(0x80 | value & 0x3f)
      this

  // Appendable cannot return Either; this private sentinel aborts Printer immediately at the byte
  // bound and is caught at renderJson's module boundary.
  // scalafix:off DisableSyntax.throw
  private final class CountingUtf8Appendable(maximumBytes: Long) extends Utf8Appendable:
    private var written = 0
    override def size: Int = written
    override protected def writeByte(value: Int): Unit =
      if written.toLong >= maximumBytes || written == Int.MaxValue then
        throw new Utf8LimitExceeded
      written += 1

  private final class ArrayUtf8Appendable(output: Array[Byte]) extends Utf8Appendable:
    private var written = 0
    override def size: Int = written
    override protected def writeByte(value: Int): Unit =
      if written >= output.length then throw new Utf8LimitExceeded
      output(written) = value.toByte
      written += 1
  // scalafix:on DisableSyntax.throw

end PostgresSeriesAnalysisChunkCodec
// scalafix:on DisableSyntax.var
