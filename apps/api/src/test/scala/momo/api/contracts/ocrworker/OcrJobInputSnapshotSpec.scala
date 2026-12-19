package momo.api.contracts.ocrworker

import java.nio.file.Files

import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite

import momo.api.domain.ids.*
import momo.api.domain.{OcrJobHints, PlayerAliasHint, ScreenType}
import momo.api.testing.JsonSchemaAssertions

final class OcrJobInputSnapshotSpec extends FunSuite with JsonSchemaAssertions:
  private val threeMiB = 3L * 1024 * 1024

  test("Scala producer matches the shared Rust consumer fixture at the 3 MiB limit") {
    val fixture = Files.readString(
      repositoryFile("docs/schemas/fixtures/ocr-worker/valid-job-input-v2.json")
    )
    val fixtureJson = parse(fixture).fold(error => fail(error.message), identity)

    assertEquals(OcrJobInputSnapshot.toJson(canonicalPayload()), fixtureJson)
    assertOcrJobInputSnapshotSchemaValid(fixtureJson)
  }

  test("serializes bounded hints and omits an absent request id") {
    val hints = OcrJobHints(
      gameTitle = Some("桃鉄2"),
      layoutFamily = Some("momotetsu_2"),
      knownPlayerAliases = List(
        PlayerAliasHint(MemberId.unsafeFromString("member-ponta"), List("ぽんた", "PONTA"))
      ),
      computerPlayerAliases = List("さくま"),
    )
    val payload =
      build(canonicalInput.copy(hints = hints, requestId = None)).fold(fail(_), identity)

    assertOcrJobInputSnapshotSchemaValid(payload)
    assertEquals(
      payload.fields.get(OcrJobInputSnapshot.HintsKey).map(parse),
      Some(parse("""{
        "gameTitle": "桃鉄2",
        "layoutFamily": "momotetsu_2",
        "knownPlayerAliases": [{"memberId": "member-ponta", "aliases": ["ぽんた", "PONTA"]}],
        "computerPlayerAliases": ["さくま"]
      }""")),
    )
    assert(!payload.fields.contains(OcrJobInputSnapshot.RequestIdKey))
  }

  test("accepts only explicit screen types") {
    val result = build(canonicalInput.copy(requestedScreenType = ScreenType.Auto))
    assertEquals(result, Left("requestedScreenType=auto is not supported by schemaVersion 2"))

    val autoJson = OcrJobInputSnapshot.toJson(canonicalPayload()).mapObject(
      _.add("requestedScreenType", Json.fromString("auto"))
    )
    assertJsonSchemaInvalid(ocrJobInputSchemaPath, autoJson.noSpaces)
  }

  test("accepted legacy hints remain byte-for-byte values in immutable job snapshots") {
    val hints = OcrJobHints.empty.copy(layoutFamily = Some(" MoMoTeTsU2\t"))
    val payload = build(canonicalInput.copy(hints = hints)).fold(fail(_), identity)
    val encoded = payload.fields.get(OcrJobInputSnapshot.HintsKey).getOrElse(fail("missing hints"))
    assertEquals(
      parse(encoded).flatMap(_.hcursor.get[String]("layoutFamily")),
      Right(" MoMoTeTsU2\t")
    )
    assertOcrJobInputSnapshotSchemaValid(payload)
  }

  test("rejects URL-like, absolute, ambiguous, or unsafe object keys") {
    rejectField(
      "imageObjectKey",
      List(
        "/source-images/image.png",
        "https://example.invalid/image.png",
        "s3:bucket/image.png",
        "source-images//image.png",
        "source-images/./image.png",
        "source-images/../image.png",
        "source-images/image.png/",
        "source-images/画像.png",
      )
    )(key => canonicalInput.copy(imageObjectKey = key))
  }

  test("producer and schema enforce verified image metadata and size limits") {
    val smallest = build(canonicalInput.copy(byteLength = 1L)).fold(fail(_), identity)
    assertEquals(smallest.fields.get("byteLength"), Some("1"))
    assertOcrJobInputSnapshotSchemaValid(smallest)
    rejectField("byteLength", List(0L, threeMiB + 1L))(size =>
      canonicalInput.copy(byteLength = size)
    )
    rejectField("sha256", List("AB" * 32, "a" * 63))(hash => canonicalInput.copy(sha256 = hash))
    rejectField("mediaType", List("image/gif"))(media => canonicalInput.copy(mediaType = media))
  }

  test("job and request IDs keep their full wire lengths without accepting longer values") {
    val job = "x" * 128
    val request = "r" * 64
    val input = canonicalInput.copy(jobId = job, requestId = Some(request))
    val payload = build(input).fold(fail(_), identity)
    assertEquals(payload.fields.get("jobId"), Some(job))
    assertEquals(payload.fields.get("requestId"), Some(request))
    assertOcrJobInputSnapshotSchemaValid(payload)
    rejectField("jobId", List(job + "x", "job-日本語"))(id => canonicalInput.copy(jobId = id))
    rejectField("requestId", List(request + "r", "bad value"))(id =>
      canonicalInput.copy(requestId = Some(id))
    )
  }

  // Every v2 value, including the byte count, crosses the worker boundary as a string.
  private def rejectField[A](field: String, values: List[A])(change: A => BuildInput)(using
      munit.Location): Unit =
    val valid = OcrJobInputSnapshot.toJson(canonicalPayload())
    values.foreach { value =>
      assert(build(change(value)).isLeft, clues(field, value))
      val invalid = valid.mapObject(_.add(field, Json.fromString(value.toString)))
      assertJsonSchemaInvalid(ocrJobInputSchemaPath, invalid.noSpaces)
    }

  test("rejects semantically invalid and oversized hint payloads") {
    val invalid = OcrJobHints.empty.copy(gameTitle = Some(""))
    assert(build(canonicalInput.copy(hints = invalid)).isLeft)

    val wide = "桃" * OcrJobHints.MaxAliasLength
    val oversized = OcrJobHints(
      gameTitle = Some(wide),
      layoutFamily = Some(wide),
      knownPlayerAliases = List.tabulate(OcrJobHints.MaxKnownPlayerAliases) { index =>
        PlayerAliasHint(
          MemberId.unsafeFromString(s"member-$index-${"x" * 100}"),
          List.fill(OcrJobHints.MaxAliasesPerPlayer)(wide),
        )
      },
      computerPlayerAliases = List.fill(OcrJobHints.MaxComputerPlayerAliases)(wide),
    )
    assertEquals(
      build(canonicalInput.copy(hints = oversized)),
      Left(
        s"ocrHintsJson must be ${OcrJobInputSnapshot.MaxHintsUtf8Bytes} UTF-8 bytes or shorter"
      ),
    )
  }

  test("JSON Schema rejects v1, local-path, and provider-bearing payload shapes") {
    val baseJson = OcrJobInputSnapshot.toJson(canonicalPayload())

    List(
      baseJson.mapObject(_.add("schemaVersion", Json.fromString("1"))),
      baseJson.mapObject(_.add("imagePath", Json.fromString("/tmp/image.webp"))),
      baseJson.mapObject(_.add("bucket", Json.fromString("private-bucket"))),
      baseJson.mapObject(_.add("objectUrl", Json.fromString("https://example.invalid/image"))),
      baseJson.mapObject(_.add("byteLength", Json.fromLong(42L))),
      baseJson.mapObject(_.add("attempt", Json.fromString("1"))),
      baseJson.mapObject(_.add("enqueuedAt", Json.fromString("2026-08-11T00:00:00Z"))),
    ).foreach(json => assertJsonSchemaInvalid(ocrJobInputSchemaPath, json.noSpaces))
  }

  private final case class BuildInput(
      jobId: String,
      imageObjectKey: String,
      sha256: String,
      byteLength: Long,
      mediaType: String,
      requestedScreenType: ScreenType,
      hints: OcrJobHints,
      requestId: Option[String],
  )

  private def canonicalInput: BuildInput = BuildInput(
    jobId = "job-v2-1",
    imageObjectKey = "source-images/2026/image-v2-1.webp",
    sha256 = "ab" * 32,
    byteLength = threeMiB,
    mediaType = "image/webp",
    requestedScreenType = ScreenType.IncidentLog,
    hints = OcrJobHints.empty,
    requestId = Some("req_v2-1"),
  )

  private def canonicalPayload(): OcrJobInputSnapshot =
    build(canonicalInput).fold(fail(_), identity)

  private def build(input: BuildInput): Either[String, OcrJobInputSnapshot] =
    OcrJobInputSnapshot.build(
      jobId = OcrJobId.unsafeFromString(input.jobId),
      draftId = OcrDraftId.unsafeFromString("draft-v2-1"),
      sourceImageId = ImageId.unsafeFromString("image-v2-1"),
      imageObjectKey = input.imageObjectKey,
      sha256 = input.sha256,
      byteLength = input.byteLength,
      mediaType = input.mediaType,
      requestedScreenType = input.requestedScreenType,
      hints = input.hints,
      requestId = input.requestId,
    )
