package momo.api.adapters.storage.r2

import java.net.{InetSocketAddress, URI}
import java.nio.charset.StandardCharsets.UTF_8
import java.time.Duration
import java.util.Base64
import java.util.concurrent.atomic.{AtomicBoolean, AtomicReference}
import java.util.concurrent.{CountDownLatch, TimeUnit}

import scala.concurrent.duration.DurationInt

import cats.effect.{IO, Resource}
import com.sun.net.httpserver.{HttpExchange, HttpServer}

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.ImageId
import momo.api.ports.storage.{
  ImageValidation,
  Sha256Hex,
  SourceImageObjectFailure,
  SourceImageObjectKey
}
import momo.api.testing.TestImages

/** Exercises the production SDK and HTTP transport against a disposable loopback service. */
final class R2SourceImageWireSpec extends MomoCatsEffectSuite:
  private val key = SourceImageObjectKey.forImage(ImageId.unsafeFromString("wire-test"), "png")
    .fold(fail(_), identity)

  test(
    "SDK retries a partially consumed create with the original bytes and reconciles precondition failures"
  ) {
    val bytes = TestImages.png1x1
    val checksum = Sha256Hex.digest(bytes)
    val checksumBase64 =
      Base64.getEncoder.encodeToString(java.util.HexFormat.of().parseHex(checksum.value))
    val source = bytes.clone()
    val upload = TestImages.validatedUpload(source)
    java.util.Arrays.fill(source, 0.toByte)
    val failFirst = AtomicBoolean(true)
    val interrupted = AtomicReference[Vector[Byte]](Vector.empty)
    val received = AtomicReference[Vector[Byte]](Vector.empty)
    val exists = AtomicBoolean(false)
    val conditions = AtomicReference[List[Option[String]]](Nil)
    storageFor { exchange =>
      val (status, response) = exchange.getRequestMethod match
        case "PUT" =>
          val condition = Option(exchange.getRequestHeaders.getFirst("If-None-Match"))
          val _ = conditions.updateAndGet(condition :: _)
          if failFirst.getAndSet(false) then
            interrupted.set(readImage(exchange, 7))
            503 -> "<Error><Code>ServiceUnavailable</Code></Error>".getBytes(UTF_8)
          else if exists.getAndSet(true) && condition.contains("*") then
            412 -> "<Error><Code>PreconditionFailed</Code></Error>".getBytes(UTF_8)
          else
            received.set(readImage(exchange, bytes.length))
            exchange.getResponseHeaders.set("ETag", "\"wire-etag\"")
            exchange.getResponseHeaders.set("x-amz-checksum-sha256", checksumBase64)
            200 -> Array.emptyByteArray
        case "GET" =>
          exchange.getResponseHeaders.set("Content-Type", "image/png")
          exchange.getResponseHeaders.set("ETag", "\"wire-etag\"")
          exchange.getResponseHeaders.set("x-amz-meta-momo-sha256", checksum.value)
          exchange.getResponseHeaders.set("x-amz-checksum-sha256", checksumBase64)
          200 -> bytes
        case _ => 405 -> Array.emptyByteArray
      exchange.sendResponseHeaders(
        status,
        if response.isEmpty then -1L else response.length.toLong
      )
      if response.nonEmpty then exchange.getResponseBody.write(response)
    }.use { storage =>
      val other = TestImages.png(2, 1)
      for
        first <- storage.put(key, upload)
        replay <- storage.put(key, upload)
        conflict <- storage.put(key, TestImages.validatedUpload(other))
      yield
        assert(first.isRight)
        assertEquals(replay, first)
        assertEquals(conflict, Left(SourceImageObjectFailure.IntegrityViolation))
        assertEquals(conditions.get(), List.fill(4)(Some("*")))
        assertEquals(interrupted.get(), bytes.take(7).toVector)
        assertEquals(received.get(), bytes.toVector)
    }
  }

  test("an oversized GET is rejected before the storage peer sends the body") {
    val release = new CountDownLatch(1)
    storageFor { exchange =>
      exchange.getResponseHeaders.set("Content-Type", "image/png")
      exchange.getResponseHeaders.set(
        "x-amz-meta-momo-sha256",
        Sha256Hex.digest(TestImages.png1x1).value
      )
      exchange.sendResponseHeaders(200, ImageValidation.MaxBytes.toLong + 1L)
      exchange.getResponseBody.flush()
      val _ = release.await(10, TimeUnit.SECONDS)
    }.use(storage =>
      storage.get(key).timeout(3.seconds).guarantee(IO(release.countDown())).map { result =>
        assertEquals(result.left.toOption, Some(SourceImageObjectFailure.IntegrityViolation))
      }
    )
  }

  private def storageFor(handler: HttpExchange => Unit)
      : Resource[IO, R2SourceImageObjectStorage[IO]] =
    Resource.make(IO.blocking {
      val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
      val _ = http.createContext(
        "/",
        exchange =>
          try handler(exchange)
          finally exchange.close()
      )
      http.start()
      http
    })(http => IO.blocking(http.stop(0))).flatMap { http =>
      val credentials =
        R2Credentials.fromStrings("test-access", "test-secret").fold(fail(_), identity)
      val config = R2SourceImageObjectStorageConfig.create(
        URI.create(s"http://127.0.0.1:${http.getAddress.getPort}"),
        "auto",
        "wire-test",
        credentials,
        Duration.ofSeconds(10),
        Duration.ofSeconds(5),
        2,
      ).fold(fail(_), identity)
      R2SourceImageObjectStorage.resource[IO](config)
    }

  private def readImage(exchange: HttpExchange, limit: Int): Vector[Byte] =
    val input = exchange.getRequestBody
    // The small fixture occupies one chunk when the SDK uses signed AWS chunk framing.
    val length =
      if Option(
          exchange.getRequestHeaders.getFirst("Content-Encoding")
        ).exists(_.contains("aws-chunked"))
      then
        val header =
          Iterator.continually(input.read()).takeWhile(byte => byte >= 0 && byte != '\n'.toInt)
            .map(_.toChar).mkString
        Integer.parseInt(header.takeWhile(_ != ';').trim, 16)
      else exchange.getRequestHeaders.getFirst("Content-Length").toInt
    input.readNBytes(length.min(limit)).toVector
