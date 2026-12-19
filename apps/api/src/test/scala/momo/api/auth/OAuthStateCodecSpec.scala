package momo.api.auth

import java.nio.charset.StandardCharsets
import java.time.Instant
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

import scala.concurrent.duration.*

import cats.effect.IO

import momo.api.MomoCatsEffectSuite

final class OAuthStateCodecSpec extends MomoCatsEffectSuite:
  private val now = Instant.parse("2026-01-01T00:00:00Z")
  private val key = "test-state-format-key"
  private val codec = OAuthStateCodec[IO](key, 5.minutes, IO.pure(now))

  private def signed(payload: String): IO[String] = IO {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"))
    val bytes = payload.getBytes(StandardCharsets.UTF_8)
    s"${Base64Url.encode(bytes)}.${Base64Url.encode(mac.doFinal(bytes))}"
  }

  test("new states carry a signed format version and preserve their payload") {
    for
      state <- codec.create(silent = true, redirectPath = Some("/exports?format=tsv#latest"))
      payload = Base64Url.decode(state.takeWhile(_ != '.'))
        .map(bytes => String(bytes, StandardCharsets.UTF_8))
      result <- codec.validate(state)
      altered = state.updated(state.length - 1, if state.endsWith("x") then 'y' else 'x')
      tampered <- codec.validate(altered)
    yield
      assertEquals(tampered, None)
      assert(payload.exists(_.startsWith("v2:")))
      assertEquals(
        result,
        Some(codec.Payload(true, Some("/exports?format=tsv#latest"), now.plusSeconds(300)))
      )
  }

  test("signed states expire at the exact end of their lifetime"):
    val deadline = now.plusSeconds(300)
    for
      state <- codec.create(silent = false, redirectPath = None)
      valid <-
        OAuthStateCodec[IO](key, 5.minutes, IO.pure(deadline.minusSeconds(1))).validate(state)
      expired <- OAuthStateCodec[IO](key, 5.minutes, IO.pure(deadline)).validate(state)
    yield
      assert(valid.nonEmpty)
      assertEquals(expired, None)

  test("external redirects are discarded without losing the rest of the payload"):
    for
      state <- codec.create(silent = true, redirectPath = Some("https://example.com/"))
      validated <- codec.validate(state)
    yield assertEquals(validated, Some(codec.Payload(true, None, now.plusSeconds(300))))

  test("rejects alternate encodings of the same signed payload") {
    for
      state <- codec.create(silent = false, redirectPath = None)
      separator = state.indexOf('.')
      payload = state.take(separator)
      padding = "=" * ((4 - payload.length % 4) % 4)
      _ = assert(padding.nonEmpty)
      _ = assertEquals(
        Base64Url.decode(payload + padding).map(_.toList),
        Base64Url.decode(payload).map(_.toList)
      )
      aliased <- codec.validate(payload + padding + state.drop(separator))
      valid <- codec.validate(state)
    yield
      assertEquals(aliased, None)
      assert(valid.nonEmpty)
  }

  test("bounds redirect UTF-8 bytes so issued state remains a usable cookie") {
    val boundaryPath = "/" + ("あ" * 341)
    for
      state <- codec.create(silent = false, redirectPath = Some(boundaryPath))
      valid <- codec.validate(state)
      oversized <- codec.create(silent = false, redirectPath = Some(boundaryPath + "a"))
      fallback <- codec.validate(oversized)
      rejected <- codec.validate("a" * 10000)
    yield
      assertEquals(valid, Some(codec.Payload(false, Some(boundaryPath), now.plusSeconds(300))))
      assert(state.length < 4096)
      assertEquals(fallback, Some(codec.Payload(false, None, now.plusSeconds(300))))
      assertEquals(rejected, None)
  }

  test("previous and unknown formats are rejected even with a valid signature and future expiry") {
    val expires = now.plusSeconds(300).getEpochSecond
    for
      legacy <- signed(s"nonce:$expires:0:")
      unknown <- signed(s"v3:nonce:$expires:0:")
      legacyResult <- codec.validate(legacy)
      unknownResult <- codec.validate(unknown)
    yield
      assertEquals(legacyResult, None)
      assertEquals(unknownResult, None)
  }

  test("changing the format marker without resigning cannot upgrade a legacy state") {
    val payload = s"nonce:${now.plusSeconds(300).getEpochSecond}:0:"
    for
      legacy <- signed(payload)
      upgraded = Base64Url.encode(s"v2:$payload".getBytes(StandardCharsets.UTF_8)) +
        legacy.dropWhile(_ != '.')
      result <- codec.validate(upgraded)
    yield assertEquals(result, None)
  }
