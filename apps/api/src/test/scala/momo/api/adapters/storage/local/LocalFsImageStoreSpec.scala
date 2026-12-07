package momo.api.adapters.storage.local

import java.nio.file.attribute.FileTime
import java.nio.file.{Files, Path}
import java.time.Instant

import cats.effect.IO

import momo.api.MomoCatsEffectSuite
import momo.api.domain.ids.{AccountId, ImageId}
import momo.api.domain.{StoredImage, StoredImageLocation}
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageUpload, ImageValidation}
import momo.api.testing.TestImages

final class LocalFsImageStoreSpec extends MomoCatsEffectSuite:
  private val accountId = AccountId.unsafeFromString("account-1")
  private val otherAccountId = AccountId.unsafeFromString("account-2")
  private val pngBytes: Array[Byte] = TestImages.png1x1
  private def pathOf(image: StoredImage): Path = Path.of(image.location.value)

  test("stores PNG images after magic byte and content type validation") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None).flatMap {
        case Right(image) => IO.blocking(Files.exists(pathOf(image))).assertEquals(true) *>
            IO(assertEquals(image.mediaType, "image/png")) *>
            IO(assertEquals(image.sizeBytes, pngBytes.length.toLong))
        case Left(error) => fail(s"expected image to be stored: $error")
      }
    }
  }

  test("stores JPEG images after magic byte and dimension validation") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val bytes = TestImages.jpeg(width = 1280, height = 720)
      store.save(accountId, ImageUpload.copyOf(bytes, Some("image/jpeg")), None).flatMap {
        case Right(image) => IO.blocking(Files.exists(pathOf(image))).assertEquals(true) *>
            IO(assertEquals(image.mediaType, "image/jpeg")) *>
            IO(assertEquals(image.sizeBytes, bytes.length.toLong))
        case Left(error) => fail(s"expected image to be stored: $error")
      }
    }
  }

  test("stores WebP images after magic byte and dimension validation") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val bytes = TestImages.webp(width = 1280, height = 720)
      store.save(accountId, ImageUpload.copyOf(bytes, Some("image/webp")), None).flatMap {
        case Right(image) => IO.blocking(Files.exists(pathOf(image))).assertEquals(true) *>
            IO(assertEquals(image.mediaType, "image/webp")) *>
            IO(assertEquals(image.sizeBytes, bytes.length.toLong))
        case Left(error) => fail(s"expected image to be stored: $error")
      }
    }
  }

  test("tracks unreferenced usage separately for each account") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      for
        first <-
          store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None).flatMap {
            case Right(image) => IO.pure(image)
            case Left(error) => fail(s"expected image to be stored: $error")
          }
        second <- store.save(otherAccountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None)
          .flatMap {
            case Right(image) => IO.pure(image)
            case Left(error) => fail(s"expected image to be stored: $error")
          }
        firstUsage <- store.unreferencedUsage(accountId, Set.empty)
        firstReferencedUsage <- store.unreferencedUsage(accountId, Set(first.imageId))
        secondUsage <- store.unreferencedUsage(otherAccountId, Set.empty)
        foundSecond <- store.find(second.imageId)
      yield
        assertEquals(firstUsage.fileCount, 1)
        assertEquals(firstUsage.sizeBytes, pngBytes.length.toLong)
        assertEquals(firstReferencedUsage.fileCount, 0)
        assertEquals(firstReferencedUsage.sizeBytes, 0L)
        assertEquals(secondUsage.fileCount, 1)
        assertEquals(foundSecond.map(_.imageId), Some(second.imageId))
    }
  }

  test("does not resolve unsafe image ids outside the upload root") {
    tempDirectory("momo-api-image-store-traversal").use { dir =>
      val uploadRoot = dir.resolve("uploads")
      val outsidePath = dir.resolve("outside.png")
      val store = LocalFsImageStore[IO](uploadRoot)
      val unsafeImageId = ImageId.unsafeFromString("../outside")
      for
        _ <- IO.blocking(Files.write(outsidePath, pngBytes))
        found <- store.find(unsafeImageId)
        deleted <- store.delete(unsafeImageId)
        outsideStillExists <- IO.blocking(Files.exists(outsidePath))
      yield
        assertEquals(found, None)
        assertEquals(deleted, false)
        assert(outsideStillExists)
    }
  }

  test("rejects unsupported bytes") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      store.save(
        accountId,
        ImageUpload.copyOf(Array[Byte](1, 2, 3), Some("text/plain")),
        None
      ).map {
        case Left(error: AppError.UnsupportedMediaType) => assert(error.detail.contains("PNG"))
        case other => fail(s"expected unsupported media type, got $other")
      }
    }
  }

  test("rejects image bytes whose dimensions cannot be read") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val headerOnlyPng = Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
      store.save(accountId, ImageUpload.copyOf(headerOnlyPng, Some("image/png")), None).map {
        case Left(error: AppError.UnsupportedMediaType) =>
          assert(error.detail.contains("dimensions"))
        case other => fail(s"expected unsupported media type, got $other")
      }
    }
  }

  test("rejects WebP containers without raster payload chunks") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val canvasOnlyWebp = Array('R', 'I', 'F', 'F').map(_.toByte) ++ Array[Byte](22, 0, 0, 0) ++
        Array('W', 'E', 'B', 'P', 'V', 'P', '8', 'X').map(_.toByte) ++ Array[Byte](10, 0, 0, 0) ++
        Array.fill[Byte](10)(0.toByte)
      store.save(accountId, ImageUpload.copyOf(canvasOnlyWebp, Some("image/webp")), None).map {
        case Left(error: AppError.UnsupportedMediaType) =>
          assert(error.detail.contains("dimensions"))
        case other => fail(s"expected unsupported media type, got $other")
      }
    }
  }

  test("rejects images larger than 3MB") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val tooLarge = Array.fill[Byte](ImageValidation.MaxBytes + 1)(0.toByte)
      store.save(accountId, ImageUpload.copyOf(tooLarge, Some("image/png")), None).map {
        case Left(error: AppError.PayloadTooLarge) =>
          assert(error.detail.contains(ImageValidation.MaxBytes.toString))
        case other => fail(s"expected payload too large, got $other")
      }
    }
  }

  test("accepts an image at the FullHD boundary") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val fullHd = TestImages.png(
        width = ImageValidation.MaxWidth,
        height = ImageValidation.MaxHeight,
      )
      store.save(accountId, ImageUpload.copyOf(fullHd, Some("image/png")), None).map {
        case Right(image) => assertEquals(image.sizeBytes, fullHd.length.toLong)
        case Left(error) => fail(s"expected FullHD image to be stored, got $error")
      }
    }
  }

  test("rejects image header dimensions wider than FullHD") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val tooWide = TestImages.png(width = ImageValidation.MaxWidth + 1, height = 1)
      store.save(accountId, ImageUpload.copyOf(tooWide, Some("image/png")), None).map {
        case Left(error: AppError.PayloadTooLarge) =>
          assert(error.detail.contains(ImageValidation.MaxDimensionsLabel))
        case other => fail(s"expected payload too large, got $other")
      }
    }
  }

  test("rejects image header dimensions taller than FullHD") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val tooTall = TestImages.webp(width = 1, height = ImageValidation.MaxHeight + 1)
      store.save(accountId, ImageUpload.copyOf(tooTall, Some("image/webp")), None).map {
        case Left(error: AppError.PayloadTooLarge) =>
          assert(error.detail.contains(ImageValidation.MaxDimensionsLabel))
        case other => fail(s"expected payload too large, got $other")
      }
    }
  }

  test("deletes stored images by image id") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      for
        stored <-
          store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None).flatMap {
            case Right(image) => IO.pure(image)
            case Left(error) => fail(s"expected image to be stored: $error")
          }
        deleted <- store.delete(stored.imageId)
        existsAfter <- IO.blocking(Files.exists(pathOf(stored)))
      yield
        assertEquals(deleted, true)
        assertEquals(existsAfter, false)
    }
  }

  test("delete returns false when image does not exist") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      store.delete(ImageId.unsafeFromString("missing-image-id"))
        .map(deleted => assertEquals(deleted, false))
    }
  }

  test("deleteOrphans removes only old unreferenced source images") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val now = Instant.parse("2026-05-08T12:00:00Z")
      val old = FileTime.from(now.minusSeconds(3600))
      val recent = FileTime.from(now.minusSeconds(10))
      val keptPath = dir.resolve("kept.png")
      val orphanPath = dir.resolve("orphan.png")
      val recentPath = dir.resolve("recent.png")
      for
        _ <- IO.blocking(Files.write(keptPath, pngBytes))
        _ <- IO.blocking(Files.write(orphanPath, pngBytes))
        _ <- IO.blocking(Files.write(recentPath, pngBytes))
        _ <- IO.blocking(Files.setLastModifiedTime(keptPath, old))
        _ <- IO.blocking(Files.setLastModifiedTime(orphanPath, old))
        _ <- IO.blocking(Files.setLastModifiedTime(recentPath, recent))
        deleted <- store.deleteOrphans(Set(ImageId.unsafeFromString("kept")), now.minusSeconds(60))
        keptExists <- IO.blocking(Files.exists(keptPath))
        orphanExists <- IO.blocking(Files.exists(orphanPath))
        recentExists <- IO.blocking(Files.exists(recentPath))
      yield
        assertEquals(deleted, 1)
        assert(keptExists)
        assert(!orphanExists)
        assert(recentExists)
    }
  }

  test("deleteOrphans ignores files whose names are not valid image ids") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val now = Instant.parse("2026-05-08T12:00:00Z")
      val invalidPath = dir.resolve(".png")
      for
        _ <- IO.blocking(Files.write(invalidPath, pngBytes))
        _ <- IO
          .blocking(Files.setLastModifiedTime(invalidPath, FileTime.from(now.minusSeconds(3600))))
        usage <- store.unreferencedUsage(accountId, Set.empty)
        deleted <- store.deleteOrphans(Set.empty, now.minusSeconds(60))
        invalidExists <- IO.blocking(Files.exists(invalidPath))
      yield
        assertEquals(usage.fileCount, 0)
        assertEquals(usage.sizeBytes, 0L)
        assertEquals(deleted, 0)
        assert(invalidExists)
    }
  }

  test("deleteOrphans removes old unreferenced images from account directories") {
    tempDirectory("momo-api-image-store").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      val now = Instant.parse("2026-05-08T12:00:00Z")
      val old = FileTime.from(now.minusSeconds(3600))
      for
        kept <-
          store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None).flatMap {
            case Right(image) => IO.pure(image)
            case Left(error) => fail(s"expected image to be stored: $error")
          }
        orphan <-
          store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None).flatMap {
            case Right(image) => IO.pure(image)
            case Left(error) => fail(s"expected image to be stored: $error")
          }
        _ <- IO.blocking(Files.setLastModifiedTime(pathOf(kept), old))
        _ <- IO.blocking(Files.setLastModifiedTime(pathOf(orphan), old))
        deleted <- store.deleteOrphans(Set(kept.imageId), now.minusSeconds(60))
        keptExists <- IO.blocking(Files.exists(pathOf(kept)))
        orphanExists <- IO.blocking(Files.exists(pathOf(orphan)))
      yield
        assertEquals(deleted, 1)
        assert(keptExists)
        assert(!orphanExists)
    }
  }

  test("image streams verify the descriptor before emitting replaced content") {
    tempDirectory("momo-api-image-integrity").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      for
        stored <- store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None)
          .flatMap(_.fold(error => fail(s"save failed: $error"), IO.pure))
        original <- store.readStream(stored).compile.toVector
        _ <- IO.blocking(Files.write(pathOf(stored), TestImages.png(2, 1)))
        replaced <- store.readStream(stored).compile.toVector.attempt
      yield
        assertEquals(original, pngBytes.toVector)
        assert(replaced.isLeft)
    }
  }

  test("descriptors cannot read outside the root or follow a symlink") {
    tempDirectory("momo-api-image-read-boundary").use { dir =>
      val store = LocalFsImageStore[IO](dir.resolve("uploads"))
      val outside = dir.resolve("outside.png")
      for
        stored <- store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None)
          .flatMap(_.fold(error => fail(s"save failed: $error"), IO.pure))
        _ <- IO.blocking(Files.write(outside, pngBytes))
        escaped <- store.readStream(stored.copy(location = StoredImageLocation(outside.toString)))
          .compile.toVector.attempt
        _ <- IO.blocking(Files.delete(pathOf(stored)))
        _ <- IO.blocking(Files.createSymbolicLink(pathOf(stored), outside))
        linked <- store.readStream(stored).compile.toVector.attempt
        found <- store.find(stored.imageId)
        deleted <- store.delete(stored.imageId)
        outsideBytes <- IO.blocking(Files.readAllBytes(outside))
      yield
        assert(escaped.isLeft)
        assert(linked.isLeft)
        assertEquals(found, None)
        assertEquals(deleted, false)
        assertEquals(outsideBytes.toVector, pngBytes.toVector)
    }
  }

  test("lookup rejects a file that grew beyond the upload bound") {
    tempDirectory("momo-api-image-size-boundary").use { dir =>
      val store = LocalFsImageStore[IO](dir)
      for
        stored <- store.save(accountId, ImageUpload.copyOf(pngBytes, Some("image/png")), None)
          .flatMap(_.fold(error => fail(s"save failed: $error"), IO.pure))
        _ <- IO.blocking(Files.write(
          pathOf(stored),
          Array.fill[Byte](ImageValidation.MaxBytes + 1)(0)
        ))
        found <- store.find(stored.imageId).attempt
      yield assert(found.isLeft)
    }
  }
