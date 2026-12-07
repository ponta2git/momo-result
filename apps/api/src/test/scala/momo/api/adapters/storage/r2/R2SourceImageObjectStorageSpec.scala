package momo.api.adapters.storage.r2

import java.io.ByteArrayInputStream
import java.net.URI
import java.time.Duration
import java.util.concurrent.atomic.{AtomicInteger, AtomicReference}

import scala.util.Failure

import cats.effect.IO
import cats.syntax.all.*
import software.amazon.awssdk.core.ResponseInputStream
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.*

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.ImageId
import momo.api.ports.storage.{Sha256Hex, SourceImageObjectFailure, SourceImageObjectKey}
import momo.api.testing.TestImages

final class R2SourceImageObjectStorageSpec extends MomoCatsEffectSuite:
  private val bucket = "momo-result-source-images"
  private val key = SourceImageObjectKey
    .forImage(ImageId.unsafeFromString("018f50e2-88aa-7d1d-a8a6-9f3f8cf58d90"), "png")
    .fold(fail(_), identity)
  private val bytes = TestImages.png1x1
  private val sha256 = Sha256Hex.digest(bytes)

  test("put, head, get, and idempotent delete preserve source image integrity"):
    val client = StubS3Client()
    val storage = R2SourceImageObjectStorage.fromClient[IO](client, bucket)

    for
      put <- storage.put(key, TestImages.validatedUpload(bytes))
      head <- storage.head(key)
      get <- storage.get(key)
      deleted <- storage.delete(key)
      deletedAgain <- storage.delete(key)
      missing <- storage.head(key)
    yield
      assertEquals(put.map(_.sha256), Right(sha256))
      assertEquals(head.map(_.sizeBytes), Right(bytes.length.toLong))
      assertEquals(get.map(_.metadata.mediaType), Right("image/png"))
      val stored = get.fold(error => fail(s"expected readable image, got $error"), identity)
      val consumerArray = stored.bytes.toArraySlice[Byte]
      consumerArray.values(consumerArray.offset) = 0
      assertEquals(stored.bytes.toList, bytes.toList)
      assertEquals(deleted, Right(()))
      assertEquals(deletedAgain, Right(()))
      assertEquals(missing, Left(SourceImageObjectFailure.NotFound))

  test("put verifies the checksum supplied by the storage service"):
    val client = StubS3Client()
    val storage = R2SourceImageObjectStorage.fromClient[IO](client, bucket)
    client.returnWrongChecksum()

    storage.put(key, TestImages.validatedUpload(bytes)).map { result =>
      assertEquals(result, Left(SourceImageObjectFailure.IntegrityViolation))
      assertEquals(client.putCalls, 1)
    }

  test("repeated PUT verifies existing content and never replaces a different image"):
    val client = StubS3Client()
    val storage = R2SourceImageObjectStorage.fromClient[IO](client, bucket)
    val replacement = TestImages.png(2, 1)

    for
      original <- storage.put(key, TestImages.validatedUpload(bytes))
      replayed <- storage.put(key, TestImages.validatedUpload(bytes))
      replaced <- storage.put(key, TestImages.validatedUpload(replacement))
      retained <- storage.get(key)
    yield
      assert(original.isRight)
      assertEquals(replayed, original)
      assertEquals(replaced, Left(SourceImageObjectFailure.IntegrityViolation))
      assertEquals(retained.map(_.bytes.toVector), Right(bytes.toVector))

  test("concurrent creates at one key retain exactly one complete payload"):
    val client = StubS3Client()
    val storage = R2SourceImageObjectStorage.fromClient[IO](client, bucket)
    val replacement = TestImages.png(2, 1)

    for
      results <- (
        storage.put(key, TestImages.validatedUpload(bytes)),
        storage.put(key, TestImages.validatedUpload(replacement)),
      ).parTupled
      retained <- storage.get(key)
    yield
      val writes = List(results._1, results._2)
      assertEquals(writes.count(_.isRight), 1)
      assertEquals(writes.count(_ == Left(SourceImageObjectFailure.IntegrityViolation)), 1)
      assertEquals(
        retained.map(_.metadata.sha256).toOption,
        writes.flatMap(_.toOption).headOption.map(_.sha256)
      )

  test("get rejects a different, same-size image under the uploaded checksum"):
    val original = TestImages.blackPixelPng
    val client = StubS3Client()
    val storage = R2SourceImageObjectStorage.fromClient[IO](client, bucket)

    for
      stored <- storage.put(key, TestImages.validatedUpload(original))
      _ = assert(stored.isRight)
      _ = client.tamperBody(TestImages.whitePixelPng)
      result <- storage.get(key)
    yield assertEquals(result, Left(SourceImageObjectFailure.IntegrityViolation))

  test("provider status codes are mapped without leaking provider errors"):
    val forbiddenClient = StubS3Client()
    forbiddenClient.failNext(403)
    val unavailableClient = StubS3Client()
    unavailableClient.failNext(503)
    val forbiddenStorage = R2SourceImageObjectStorage.fromClient[IO](forbiddenClient, bucket)
    val unavailableStorage = R2SourceImageObjectStorage.fromClient[IO](unavailableClient, bucket)

    for
      forbidden <- forbiddenStorage.head(key)
      unavailable <- unavailableStorage.head(key)
    yield
      assertEquals(forbidden, Left(SourceImageObjectFailure.AccessDenied))
      assertEquals(unavailable, Left(SourceImageObjectFailure.Unavailable))

  test("R2 configuration rejects remote plaintext endpoints and more than two attempts"):
    val credentials = R2Credentials.fromStrings("access", "secret").fold(fail(_), identity)
    val valid = R2SourceImageObjectStorageConfig.create(
      URI.create("https://account.r2.cloudflarestorage.com"),
      "auto",
      bucket,
      credentials,
      Duration.ofSeconds(10),
      Duration.ofSeconds(5),
      maxAttempts = 2,
    )
    val plaintext = R2SourceImageObjectStorageConfig.create(
      URI.create("http://account.r2.cloudflarestorage.com"),
      "auto",
      bucket,
      credentials,
      Duration.ofSeconds(10),
      Duration.ofSeconds(5),
      maxAttempts = 2,
    )
    val excessiveRetries = R2SourceImageObjectStorageConfig.create(
      URI.create("https://account.r2.cloudflarestorage.com"),
      "auto",
      bucket,
      credentials,
      Duration.ofSeconds(10),
      Duration.ofSeconds(5),
      maxAttempts = 3,
    )

    assert(valid.isRight)
    assert(plaintext.isLeft)
    assert(excessiveRetries.isLeft)
    assert(!credentials.toString.contains("access"))
    assert(!credentials.toString.contains("secret"))
    val rendered = valid.fold(fail(_), _.toString)
    assert(!rendered.contains("account.r2.cloudflarestorage.com"))
    assert(!rendered.contains(bucket))
    assert(rendered.contains("[REDACTED]"))

  test("R2 endpoints reject credentials, queries, fragments and missing hosts"):
    val credentials = R2Credentials.fromStrings("access", "secret").fold(fail(_), identity)
    List(
      "https:/",
      "https://user:secret@example.com",
      "https://example.com?query=value",
      "https://example.com#fragment",
      "https://example.com:99999",
    ).foreach { endpoint =>
      assert(R2SourceImageObjectStorageConfig.create(
        URI.create(endpoint),
        "auto",
        bucket,
        credentials,
        Duration.ofSeconds(10),
        Duration.ofSeconds(5),
        maxAttempts = 2,
      ).isLeft)
    }

  private final case class StoredObject(
      contentType: String,
      metadata: java.util.Map[String, String],
      bytes: Array[Byte],
  )

  private final class StubS3Client extends S3Client:
    private val maybeStored = AtomicReference[Option[StoredObject]](None)
    private val nextStatus = AtomicReference[Option[Int]](None)
    private val putCallCount = AtomicInteger(0)

    private val returnedChecksum = AtomicReference[Option[String]](None)
    def returnWrongChecksum(): Unit = returnedChecksum.set(Some("different"))
    def putCalls: Int = putCallCount.get()

    def tamperBody(tampered: Array[Byte]): Unit =
      val _ = maybeStored.updateAndGet(_.map(_.copy(bytes = tampered)))
      ()

    def failNext(status: Int): Unit = nextStatus.set(Some(status))

    override def serviceName(): String = "s3"

    override def close(): Unit = ()

    override def putObject(request: PutObjectRequest, requestBody: RequestBody): PutObjectResponse =
      raisePendingFailure()
      val _ = putCallCount.incrementAndGet()
      val input = requestBody.contentStreamProvider().newStream()
      val requestBytes = try input.readAllBytes()
      finally input.close()
      val stored = Some(StoredObject(
        request.contentType(),
        request.metadata(),
        requestBytes,
      ))
      if Option(request.ifNoneMatch()).contains("*") then
        if !maybeStored.compareAndSet(None, stored) then
          val _ = Failure[Unit](S3Exception.builder().statusCode(412).build()).get
      else maybeStored.set(stored)
      PutObjectResponse.builder().checksumSHA256(
        returnedChecksum.get().getOrElse(request.checksumSHA256())
      ).eTag("etag-1").build()

    override def headObject(_request: HeadObjectRequest): HeadObjectResponse =
      raisePendingFailure()
      val stored = maybeStored.get().getOrElse(Failure[StoredObject](notFound()).get)
      HeadObjectResponse.builder().contentType(stored.contentType)
        .contentLength(stored.bytes.length.toLong).metadata(stored.metadata).eTag("etag-1").build()

    override def getObject(
        _request: GetObjectRequest
    ): ResponseInputStream[GetObjectResponse] =
      raisePendingFailure()
      val stored = maybeStored.get().getOrElse(Failure[StoredObject](notFound()).get)
      val response = GetObjectResponse.builder().contentType(stored.contentType)
        .contentLength(stored.bytes.length.toLong).metadata(stored.metadata).eTag("etag-1").build()
      ResponseInputStream(response, ByteArrayInputStream(stored.bytes))

    override def deleteObject(_request: DeleteObjectRequest): DeleteObjectResponse =
      raisePendingFailure()
      maybeStored.set(None)
      DeleteObjectResponse.builder().build()

    private def raisePendingFailure(): Unit = nextStatus.getAndSet(None).foreach { status =>
      val error = S3Exception.builder().statusCode(status).message("provider failure").build()
      val _ = Failure[Unit](error).get
    }

    private def notFound(): Throwable = S3Exception.builder().statusCode(404)
      .message("not found").build()

  private object StubS3Client:
    def apply(): StubS3Client = new StubS3Client()
