package momo.api.integration

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.MessageDigest
import java.time.Instant

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.parser.parse
import org.typelevel.doobie
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*
import org.typelevel.doobie.postgres.implicits.*

import momo.api.adapters.postgres.PostgresMeta.given
import momo.api.adapters.postgres.{PostgresGameTitlesRepository, PostgresSeriesAnalysisRepositories}
import momo.api.config.SeriesAnalysisReadConfig
import momo.api.contracts.seriesanalysis.{
  SeriesAnalysisArtifactContract,
  SeriesAnalysisResponseSchemas
}
import momo.api.domain.*
import momo.api.domain.ids.{GameTitleId, MemberId}
import momo.api.errors.AppError
import momo.api.testing.JsonSchemaAssertions

final class PostgresSeriesAnalysisOutlookSpec extends IntegrationSuite with JsonSchemaAssertions:
  private val title = GameTitleId.unsafeFromString("title-outlook-read")
  private val member = MemberId.unsafeFromString("member_ponta")
  private val artifactId = "artifact-outlook-read"

  test("zero-game overall resources remain readable outside the aggregate scope index"):
    val summary = withTitle(fixture("outlook-summary-empty-payload-v1.json"))
    val review = parse("""{
      "schemaVersion":8,
      "scope":{"kind":"overall","matchCount":0},
      "baseline":{"matchCount":0,"playerCount":0,"qualityStatus":"no_target"},
      "dataQuality":{"items":[],"summary":{"noTargetCount":0,"okCount":0,"referenceCount":0}},
      "commonPlaybookTopics":[],"opponentComparisons":[],"playbookByPlayer":[]
    }""").fold(error => fail(error.toString), identity)
    for
      _ <- seed(Some(summary), None, Some(review))
      repository <-
        PostgresSeriesAnalysisRepositories.create[IO](
          transactor,
          SeriesAnalysisReadConfig.defaults
        ).map(_.analysis)
      result <- repository.chunk(request(SeriesAnalysisChunkKind.OutlookSummary))
      aggregateResult <- repository.chunk(request(SeriesAnalysisChunkKind.Aggregate))
      reviewResult <- repository.chunk(request(SeriesAnalysisChunkKind.Review))
    yield
      val response = json(result)
      assertEquals(response.hcursor.get[String]("qualityStatus"), Right("no_target"))
      assertEquals(response.hcursor.downField("scope").get[Int]("matchCount"), Right(0))
      assertEquals(response.hcursor.get[Vector[Json]]("players"), Right(Vector.empty))
      assertEquals(response.hcursor.downField("scope").get[String]("displayName"), Right("総合"))
      assertEquals(
        json(aggregateResult).hcursor.downField("scope").get[Int]("matchCount"),
        Right(0)
      )
      val projected = json(reviewResult)
      assertEquals(projected.hcursor.downField("players").focus, Some(Json.arr()))
      val resource = SeriesAnalysisResponseSchemas.reviewV3
      assertInlineJsonSchemaValid(
        resource.componentName,
        SeriesAnalysisResponseSchemas.schemaFor(resource).noSpaces,
        projected.noSpaces,
      )

  test(
    "stored reference reads project bounded windows and examples with pinned identity and current names"
  ):
    val reference = withTitle(fixture("outlook-reference-payload-v1.json"))
      .mapObject(_.add("memberId", Json.fromString(member.value)))
    val count = reference.hcursor.downField("source").get[Int]("titleMatchCount").toOption.get
    val read = request(SeriesAnalysisChunkKind.OutlookReference).copy(
      memberId = Some(member),
      projection = SeriesAnalysisChunkProjection.OutlookExamples,
    )
    for
      _ <- seed(None, Some(reference), None)
      repository <-
        PostgresSeriesAnalysisRepositories.create[IO](
          transactor,
          SeriesAnalysisReadConfig.defaults
        ).map(_.analysis)
      name <-
        sql"SELECT display_name FROM members WHERE id = $member".query[String].unique.transact(
          transactor
        )
      window <-
        repository.chunk(read.copy(projection = SeriesAnalysisChunkProjection.OutlookWindow(1)))
      insufficient <- repository.chunk(read.copy(projection =
        SeriesAnalysisChunkProjection.OutlookWindow(count + 1)
      ))
      examples <-
        repository.chunk(read.copy(projection = SeriesAnalysisChunkProjection.OutlookExamples))
      expired <- repository.chunk(read.copy(artifactId = "other-artifact"))
      unknown <-
        repository.chunk(read.copy(memberId = Some(MemberId.unsafeFromString("unknown-member"))))
    yield
      val result = json(window)
      assertEquals(result.hcursor.get[String]("displayName"), Right(name))
      assertEquals(result.hcursor.get[String]("status"), Right("available"))
      assertEquals(result.hcursor.downField("window").get[Int]("windowSize"), Right(1))
      assertEquals(
        result.hcursor.downField("artifact").get[String]("artifactId"),
        Right(artifactId)
      )
      assertEquals(
        result.hcursor.downField("source").get[String]("gameTitleId"),
        Right(title.value)
      )
      assert(!result.asObject.get.contains("bestWindows"))
      assertEquals(json(insufficient).hcursor.get[String]("status"), Right("insufficient"))
      assertEquals(json(insufficient).hcursor.downField("window").focus, Some(Json.Null))
      assertEquals(
        json(examples).hcursor.downField("examples").focus,
        reference.hcursor.downField("examples").focus
      )
      assertEquals(expired, Left(AppError.AnalysisArtifactExpired()))
      assertEquals(unknown, Left(AppError.NotFound("member", "unknown-member")))

  test("outlook projections keep the member name from the artifact read in one transaction"):
    val reference = withTitle(fixture("outlook-reference-payload-v1.json"))
      .mapObject(_.add("memberId", Json.fromString(member.value)))
    val read = request(SeriesAnalysisChunkKind.OutlookReference).copy(memberId = Some(member))
    val transactions = new java.util.concurrent.atomic.AtomicInteger(0)
    val memberName = sql"SELECT display_name FROM members WHERE id = $member".query[String].unique
    def renameMember(name: String): ConnectionIO[Unit] =
      sql"UPDATE members SET display_name = $name WHERE id = $member".update.run.void
    val after =
      doobie.free.connection.delay(transactions.incrementAndGet()).flatMap {
        case 1 => renameMember("読取後の名前")
        case _ => ().pure[ConnectionIO]
      } *> doobie.free.connection.commit
    (memberName <* renameMember("読取時の名前")).transact(transactor).bracket { _ =>
      for
        _ <- seed(None, Some(reference), None)
        repository <- PostgresSeriesAnalysisRepositories.create[IO](
          Transactor.after.set(transactor, after),
          SeriesAnalysisReadConfig.defaults,
        ).map(_.analysis)
        examples <-
          repository.chunk(read.copy(projection = SeriesAnalysisChunkProjection.OutlookExamples))
        currentName <- memberName.transact(transactor)
        window <-
          repository.chunk(read.copy(projection = SeriesAnalysisChunkProjection.OutlookWindow(1)))
      yield
        assertEquals(json(examples).hcursor.get[String]("displayName"), Right("読取時の名前"))
        assertEquals(currentName, "読取後の名前")
        assertEquals(json(window).hcursor.get[String]("displayName"), Right("読取後の名前"))
        assertEquals(transactions.get(), 2)
    }(originalName => renameMember(originalName).transact(transactor))

  private def seed(
      summary: Option[Json],
      reference: Option[Json],
      review: Option[Json]
  ): IO[Unit] =
    val version = SeriesAnalysisArtifactContract.ArtifactSchemaVersion
    val contract = SeriesAnalysisArtifactContract.ValidationContractId
    val aggregateCount = 1
    val summaryPayload = summary.getOrElse(withTitle(fixture("outlook-summary-payload-v1.json")))
    val referencePayloads = reference.toList.flatMap(value =>
      List("member_ponta", "member_eu", "member_akane_mami", "member_otaka").map { id =>
        MemberId.unsafeFromString(id) -> value.mapObject(_.add("memberId", Json.fromString(id)))
      }
    )
    val keys = if reference.isDefined then Array("overall") else Array.empty[String]
    val aggregatePayload = withTitle(fixture("aggregate-payload-v8.json"))
    val allBytes =
      (List(aggregatePayload, summaryPayload) ++ review.toList ++ referencePayloads.map(_._2))
        .map(bytes(_).length.toLong).sum
    val header = sql"""
      INSERT INTO series_analysis_artifacts (
        id, game_title_id, input_revision, algorithm_version, artifact_schema_version,
        source_input_checksum, root_checksum, status, aggregate_chunk_count, review_chunk_count,
        drilldown_chunk_count, match_context_chunk_count, outlook_summary_chunk_count,
        outlook_reference_chunk_count, encoded_bytes, decoded_bytes, scope_keys
      ) VALUES ($artifactId, $title, 0, 'series-analysis-v22', $version,
        'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        'staging', $aggregateCount, ${review.size}, 0, 0, 1, ${referencePayloads.size}, $allBytes, $allBytes, $keys)
    """.update.run.void
    val aggregate =
      val payload = bytes(aggregatePayload)
      sql"""INSERT INTO series_analysis_scope_aggregate_artifacts (
        artifact_id, scope_key, scope_kind, payload, encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum
      ) VALUES ($artifactId, 'overall', 'overall', $payload, ${payload.length}, ${payload.length},
        0, ${depth(aggregatePayload)}, ${checksum(payload)})""".update.run.void
    val reviews = review.traverse_ { value =>
      val payload = bytes(value)
      sql"""INSERT INTO series_analysis_scope_review_artifacts (
        artifact_id, scope_key, scope_kind, payload, encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum
      ) VALUES ($artifactId, 'overall', 'overall', $payload, ${payload.length}, ${payload.length},
        0, ${depth(value)}, ${checksum(payload)})""".update.run.void
    }
    val summaries = List(summaryPayload).traverse_ { value =>
      val payload = bytes(value)
      val items = value.hcursor.get[Vector[Json]]("players").toOption.get.size
      sql"""INSERT INTO series_analysis_outlook_summary_artifacts (
        artifact_id, scope_key, scope_kind, payload, encoded_bytes, decoded_bytes, item_count, nesting_depth, checksum
      ) VALUES ($artifactId, 'overall', 'overall', $payload, ${payload.length}, ${payload.length},
        $items, ${depth(value)}, ${checksum(payload)})""".update.run.void
    }
    val references = referencePayloads.traverse_ { case (memberId, value) =>
      val payload = bytes(value)
      val items = value.hcursor.get[Vector[Json]]("bestWindows").toOption.get.size +
        value.hcursor.downField("examples").get[Vector[Json]]("types").toOption.get.size
      sql"""INSERT INTO series_analysis_outlook_reference_artifacts (
        artifact_id, scope_key, scope_kind, member_id, payload, encoded_bytes, decoded_bytes,
        item_count, nesting_depth, checksum
      ) VALUES ($artifactId, 'overall', 'overall', $memberId, $payload, ${payload.length}, ${payload.length},
        $items, ${depth(value)}, ${checksum(payload)})""".update.run.void
    }
    val publish =
      sql"""UPDATE series_analysis_artifacts SET validation_contract_id = $contract
      WHERE id = $artifactId""".update.run *>
        sql"""
      UPDATE series_analysis_artifacts SET status = 'published', published_at = now() WHERE id = $artifactId
    """.update.run *>
        sql"""UPDATE series_analysis_title_states SET current_artifact_id = $artifactId,
      pending_work = false WHERE game_title_id = $title""".update.run.void
    new PostgresGameTitlesRepository[IO](transactor).createWithNextDisplayOrder(
      GameTitle(title, "見通し読取", "momotetsu_2", 1, Instant.parse("2026-01-01T00:00:00Z"))
    ) *>
      (header *> aggregate *> reviews *> summaries *> references *> publish).transact(transactor)

  private def request(kind: SeriesAnalysisChunkKind): SeriesAnalysisChunkRequest =
    SeriesAnalysisChunkRequest(kind, title, artifactId, SeriesAnalysisScope.Overall)
  private def json(result: Either[AppError, SeriesAnalysisChunk]): Json = result
    .flatMap(value =>
      parse(new String(value.payload, StandardCharsets.UTF_8))
        .leftMap(error => AppError.Internal(error.toString))
    ).fold(error => fail(error.toString), identity)
  private def withTitle(value: Json): Json = value.hcursor.downField("source")
    .withFocus(_.mapObject(_.add("gameTitleId", Json.fromString(title.value)))).top.get
  private def fixture(name: String): Json = parse(Files.readString(repositoryFile(
    s"docs/schemas/fixtures/series-analysis/$name"
  ))).fold(error => fail(error.toString), identity)
  private def bytes(value: Json): Array[Byte] = value.noSpaces.getBytes(StandardCharsets.UTF_8)
  private def checksum(value: Array[Byte]): String = "sha256:" +
    MessageDigest.getInstance("SHA-256").digest(value).map(b => f"${b & 0xff}%02x").mkString
  private def depth(value: Json): Int = value.arrayOrObject(
    1,
    values => 1 + values.map(depth).maxOption.getOrElse(0),
    fields => 1 + fields.values.map(depth).maxOption.getOrElse(0)
  )
