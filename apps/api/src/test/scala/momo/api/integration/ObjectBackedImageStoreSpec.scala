package momo.api.integration

import java.time.Instant

import cats.effect.IO
import org.typelevel.doobie.Transactor
import org.typelevel.doobie.implicits.*

import momo.api.adapters.postgres.PostgresSourceImagesRepository
import momo.api.adapters.storage.objectstore.ObjectBackedImageStore
import momo.api.domain.ids.{AccountId, ImageId}
import momo.api.domain.{OcrSubmissionMember, ScreenType}
import momo.api.errors.{AppError, AppException}
import momo.api.ports.storage.*
import momo.api.repositories.{SourceImageQuota, SourceImageStatus}
import momo.api.testing.{RecordingSourceImageObjectStorage, TestImages}

final class ObjectBackedImageStoreSpec extends IntegrationSuite:
  private val now = Instant.parse("2026-08-12T00:00:00Z")
  private val accountId = AccountId.unsafeFromString("account_ponta")
  private val imageId = ImageId.unsafeFromString("source-object-store")
  private val idempotencyHash = SourceImageIdempotencyHash.fromRawKey("upload-key-1")

  test("idempotent save converges on one object and supports read and delete"):
    for
      objects <- RecordingSourceImageObjectStorage.create
      store = imageStore(objects)
      first <- store.save(
        accountId,
        ImageUpload.copyOf(TestImages.png1x1, Some("image/png")),
        Some(idempotencyHash)
      )
      second <- store.save(
        accountId,
        ImageUpload.copyOf(TestImages.png1x1, Some("image/png")),
        Some(idempotencyHash)
      )
      stored <- first.fold(error => fail(s"expected stored image, got $error"), IO.pure)
      downloaded <- store.readStream(stored).compile.to(Array)
      putCount <- objects.putCount
      deleted <- store.delete(stored.imageId)
      deletedAgain <- store.delete(stored.imageId)
    yield
      assertEquals(second.map(_.imageId), Right(stored.imageId))
      assertEquals(downloaded.toList, TestImages.png1x1.toList)
      assertEquals(putCount, 1)
      assert(deleted)
      assert(!deletedAgain)

  test("same idempotency key with a different valid image is rejected before a second put"):
    val firstBytes = TestImages.png(width = 1, height = 1)
    val differentBytes = TestImages.png(width = 2, height = 1)

    for
      objects <- RecordingSourceImageObjectStorage.create
      store = imageStore(objects)
      first <- store.save(
        accountId,
        ImageUpload.copyOf(firstBytes, Some("image/png")),
        Some(idempotencyHash)
      )
      second <- store.save(
        accountId,
        ImageUpload.copyOf(differentBytes, Some("image/png")),
        Some(idempotencyHash)
      )
      putCount <- objects.putCount
    yield
      assert(first.isRight)
      second match
        case Left(_: AppError.IdempotencyPayloadMismatch) => ()
        case other => fail(s"expected payload mismatch, got $other")
      assertEquals(putCount, 1)

  test("OCR checks the upload binding before storage access and rejects inconsistent metadata"):
    val bytes = TestImages.blackPixelPng
    val member = OcrSubmissionMember.Input(
      ScreenType.TotalAssets,
      idempotencyHash.value,
      Sha256Hex.digest(bytes).value,
      bytes.length
    )
    for
      objects <- RecordingSourceImageObjectStorage.create
      store = imageStore(objects)
      image <-
        store.save(accountId, ImageUpload.copyOf(bytes, Some("image/png")), Some(idempotencyHash))
          .flatMap(_.fold(error => fail(s"unexpected upload failure: $error"), IO.pure))
      _ <- objects.failNextGet(SourceImageObjectFailure.Unavailable)
      wrongOwner <- store.findForOcr(imageId, AccountId.unsafeFromString("account_eu"), member)
      wrongMember <-
        store.findForOcr(imageId, accountId, member.copy(imageByteLength = bytes.length + 1))
      outage <- store.findForOcr(imageId, accountId, member)
      key = SourceImageObjectKey.fromString(image.location.value).fold(fail(_), identity)
      _ <- objects.put(key, TestImages.validatedUpload(TestImages.whitePixelPng))
      mismatch <- store.findForOcr(imageId, accountId, member)
    yield
      assertEquals(wrongOwner.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(wrongMember.left.toOption.map(_.code), Some("CONFLICT"))
      assertEquals(outage.left.toOption.map(_.code), Some("SERVICE_UNAVAILABLE"))
      assertEquals(mismatch.left.toOption.map(_.code), Some("DEPENDENCY_FAILED"))

  test("failed put is retried forward from FAILED without Python or local storage fallback"):
    for
      objects <- RecordingSourceImageObjectStorage.create
      _ <- objects.failNextPut(SourceImageObjectFailure.Unavailable)
      store = imageStore(objects)
      first <- store.save(
        accountId,
        ImageUpload.copyOf(TestImages.png1x1, Some("image/png")),
        Some(idempotencyHash)
      )
      failedRow <- PostgresSourceImagesRepository[IO](transactor).find(imageId)
      second <- store.save(
        accountId,
        ImageUpload.copyOf(TestImages.png1x1, Some("image/png")),
        Some(idempotencyHash)
      )
      availableRow <- PostgresSourceImagesRepository[IO](transactor).find(imageId)
      putCount <- objects.putCount
    yield
      first match
        case Left(_: AppError.ServiceUnavailable) => ()
        case other => fail(s"expected storage unavailable, got $other")
      assertEquals(failedRow.map(_.status), Some(SourceImageStatus.Failed))
      assert(second.isRight)
      assertEquals(availableRow.map(_.status), Some(SourceImageStatus.Available))
      assertEquals(putCount, 2)

  test("read checks the stored body against the provider checksum and the DB reservation"):
    val original = TestImages.blackPixelPng
    val replacement = TestImages.whitePixelPng
    val replacementHash = Sha256Hex.digest(replacement)
    assertEquals(original.length, replacement.length)
    assertNotEquals(Sha256Hex.digest(original), replacementHash)

    for
      objects <- RecordingSourceImageObjectStorage.create
      store = imageStore(objects)
      saved <- store.save(
        accountId,
        ImageUpload.copyOf(original, Some("image/png")),
        Some(idempotencyHash)
      )
      stored <- saved.fold(error => fail(s"expected stored image, got $error"), IO.pure)
      key = SourceImageObjectKey.fromString(stored.location.value).fold(fail(_), identity)
      _ <- objects.tamper(key.value, replacement)
      providerMismatch <- store.readStream(stored).compile.drain.attempt
      _ <- objects.put(key, TestImages.validatedUpload(replacement))
      verified <- objects.get(key)
      dbMismatch <- store.readStream(stored).compile.drain.attempt
    yield
      assertEquals(verified.map(_.bytes.toList), Right(replacement.toList))
      List(providerMismatch, dbMismatch).foreach {
        case Left(error: AppException) => assertEquals(error.error.code, "DEPENDENCY_FAILED")
        case other => fail(s"expected integrity failure, got $other")
      }

  test("concurrent uploads cannot overrun the account reservation quota"):
    val firstId = ImageId.unsafeFromString("source-quota-first")
    val secondId = ImageId.unsafeFromString("source-quota-second")
    val bytes = TestImages.png1x1
    val quota = SourceImageQuota(unreferencedCountLimit = 1, unreferencedBytesLimit = Long.MaxValue)

    def save(xa: Transactor[IO], objects: SourceImageObjectStorage[IO], id: ImageId) =
      ObjectBackedImageStore[IO](
        PostgresSourceImagesRepository[IO](xa),
        objects,
        IO.pure(id),
        IO.pure(now),
        quota,
      ).save(accountId, ImageUpload.copyOf(bytes, Some("image/png")), None)

    for
      objects <- RecordingSourceImageObjectStorage.create
      (accepted, rejected) <- commitWhileBlocked(
        xa => save(xa, objects, firstId),
        save(transactor, objects, secondId),
      )
      rows <- sql"""SELECT id, status, byte_length FROM source_images
        WHERE owner_account_id = ${accountId.value}"""
        .query[(String, String, Long)].to[List].transact(transactor)
      putCount <- objects.putCount
    yield
      assertEquals(accepted.map(_.imageId), Right(firstId))
      rejected match
        case Left(_: AppError.TooManyRequests) => ()
        case other => fail(s"expected an upload quota rejection, got $other")
      assertEquals(rows, List((firstId.value, "AVAILABLE", bytes.length.toLong)))
      assertEquals(putCount, 1)

  private def imageStore(objects: SourceImageObjectStorage[IO]): ObjectBackedImageStore[IO] =
    ObjectBackedImageStore[IO](
      PostgresSourceImagesRepository[IO](transactor),
      objects,
      IO.pure(imageId),
      IO.pure(now),
      SourceImageQuota(1000, Long.MaxValue),
    )
