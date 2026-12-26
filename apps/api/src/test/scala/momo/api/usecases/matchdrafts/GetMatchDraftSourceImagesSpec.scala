package momo.api.usecases.matchdrafts

import java.io.{ByteArrayInputStream, IOException}
import java.net.{HttpURLConnection, SocketTimeoutException, URI}
import java.time.Instant
import java.util.zip.ZipInputStream

import scala.concurrent.duration.DurationInt

import cats.data.Kleisli
import cats.effect.{Deferred, IO, Ref}
import com.comcast.ip4s.*
import fs2.{Chunk, Stream}
import org.http4s.ember.server.EmberServerBuilder
import org.http4s.{HttpApp, Response}

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.inmemory.InMemoryMatchDraftsRepository
import momo.api.domain.ids.*
import momo.api.domain.{MatchDraft, MatchNoInEvent, ScreenType, StoredImage}
import momo.api.errors.AppError
import momo.api.ports.storage.{ImageStorage, ImageUpload, SourceImageObjectStorage, VerifiedImage}
import momo.api.testing.AppErrorAssertions.{assertAppError, assertAppException, assertRight}
import momo.api.testing.{MatchFixtures, NoReadImageStore, TestImageStorage, TestImages}

final class GetMatchDraftSourceImagesSpec extends MomoCatsEffectSuite:
  private val accountId = AccountId.unsafeFromString("account-1")
  private val otherAccountId = AccountId.unsafeFromString("account-2")
  private val createdAt = Instant.parse("2026-05-17T23:59:00Z")
  private val playedAt = Instant.parse("2026-05-16T23:30:00Z")
  private val common = MatchFixtures.draftCommon(
    MatchDraftId.unsafeFromString("match-draft-archive-1"),
    accountId,
    createdAt,
  )
  private val kind = MatchDraftSourceImageKind.TotalAssets

  test("pinned downloads reject replaced images while legacy downloads use the current slot") {
    TestImageStorage.create[IO].flatMap { imageStore =>
      for
        original <- saveImage(imageStore, TestImages.png1x1, "image/png")
        replacementBytes = TestImages.jpeg(1, 1)
        replacement <- saveImage(imageStore, replacementBytes, "image/jpeg")
        matchDrafts <- InMemoryMatchDraftsRepository.create[IO]
        draft = draftWithTotalAssets(original.imageId)
        _ <- matchDrafts.create(draft).map(assertRight)
        service = GetMatchDraftSourceImages[IO](matchDrafts, imageStore)
        before <- service.list(draft.id)
        pinned <- service.preview(draft.id, kind, Some(original.imageId))
        _ <- matchDrafts.attachOcrArtifacts(
          draft.id,
          ScreenType.TotalAssets,
          replacement.imageId,
          OcrDraftId.unsafeFromString("replacement-ocr-draft"),
          createdAt.plusSeconds(1),
        )
        stale <- service.preview(draft.id, kind, Some(original.imageId))
        current <- service.preview(draft.id, kind, Some(replacement.imageId))
        legacy <- service.preview(draft.id, kind, None)
        staleArchive <- service.archive(draft.id, accountId, Some(createdAt))
        currentArchive <- service.archive(draft.id, accountId, Some(createdAt.plusSeconds(1)))
        archiveBody <- assertRight(currentArchive).body.compile.to(Array)
      yield
        assertEquals(before.map(_.map(_.imageId)), Right(List(original.imageId)))
        assertAppError(stale, "CONFLICT", "Source image changed")
        assertEquals(assertRight(pinned).bytes.toVector, TestImages.png1x1.toVector)
        assertEquals(assertRight(current).bytes.toVector, replacementBytes.toVector)
        assertEquals(assertRight(legacy).bytes.toVector, replacementBytes.toVector)
        assertAppError(staleArchive, "CONFLICT", "Draft changed")
        assertEquals(
          zipEntries(archiveBody),
          List("01-total-assets.jpg" -> replacementBytes.toVector)
        )
    }
  }

  test("closed retention hides metadata and blocks both pinned and legacy downloads") {
    val image = NoReadImageStore.storedPng(ImageId.unsafeFromString("retained-image"), 1L)
    val draft = draftWithTotalAssets(image.imageId).withCommon(_.copy(
      sourceImagesRetainedUntil = Some(createdAt),
      sourceImagesDeletedAt = Some(createdAt),
    ))
    for
      service <- serviceFor(draft, NoReadImageStore(image))
      listed <- service.list(draft.id)
      pinned <- service.preview(draft.id, kind, Some(image.imageId))
      legacy <- service.preview(draft.id, kind, None)
      archive <- service.archive(draft.id, accountId, Some(createdAt))
      unpinned <- service.archive(draft.id, accountId, None)
    yield
      assertEquals(listed, Right(Nil))
      assertAppError(pinned, "NOT_FOUND", "source image")
      assertAppError(legacy, "NOT_FOUND", "source image")
      assertAppError(archive, "NOT_FOUND", "source images")
      assertAppError(unpinned, "NOT_FOUND", "source images")
  }

  test("a missing slot cannot serve an image from another slot") {
    val image = NoReadImageStore.storedPng(ImageId.unsafeFromString("assets-only"), 1L)
    val draft = draftWithTotalAssets(image.imageId)
    for
      service <- serviceFor(draft, NoReadImageStore(image))
      result <- service.preview(draft.id, MatchDraftSourceImageKind.Revenue, Some(image.imageId))
    yield assertAppError(result, "NOT_FOUND", "source image")
  }

  test("archives all images with stable public names and the Tokyo match date") {
    val png = TestImages.png1x1
    val jpeg = TestImages.jpeg(1, 1)
    val webp = TestImages.webp(1, 1)
    for
      store <- TestImageStorage.create[IO]
      assets <- saveImage(store, png, "image/png")
      revenue <- saveImage(store, jpeg, "image/jpeg")
      incident <- saveImage(store, webp, "image/webp")
      draft = MatchDraft.NeedsReview(common.copy(
        totalAssetsImageId = Some(assets.imageId),
        revenueImageId = Some(revenue.imageId),
        incidentLogImageId = Some(incident.imageId),
        matchNoInEvent = Some(MatchNoInEvent.unsafeFromInt(3)),
        playedAt = Some(playedAt),
      ))
      service <- serviceFor(draft, store)
      file <- service.archive(draft.id, accountId, None).map(assertRight)
      bytes <- file.body.compile.to(Array)
    yield
      assertEquals(file.contentType, "application/zip")
      assertEquals(file.fileName, "momo-ocr-images-20260517-match-03.zip")
      assertEquals(file.imageCount, 3)
      assertEquals(file.sourceBytes, assets.sizeBytes + revenue.sizeBytes + incident.sizeBytes)
      assertEquals(
        zipEntries(bytes),
        List(
          "01-total-assets.png" -> png.toVector,
          "02-revenue.jpg" -> jpeg.toVector,
          "03-incident-log.webp" -> webp.toVector,
        )
      )
  }

  test("another account can download a partial archive without renumbering missing slots") {
    val png = TestImages.png1x1
    val webp = TestImages.webp(1, 1)
    for
      store <- TestImageStorage.create[IO]
      assets <- saveImage(store, png, "image/png")
      incident <- saveImage(store, webp, "image/webp")
      draft = draftWithTotalAssets(assets.imageId).withCommon(_.copy(
        incidentLogImageId = Some(incident.imageId),
      ))
      service <- serviceFor(draft, store)
      file <- service.archive(draft.id, otherAccountId, None).map(assertRight)
      bytes <- file.body.compile.to(Array)
    yield
      assertEquals(file.fileName, "momo-ocr-images-20260518.zip")
      assertEquals(file.imageCount, 2)
      assertEquals(
        zipEntries(bytes),
        List(
          "01-total-assets.png" -> png.toVector,
          "03-incident-log.webp" -> webp.toVector,
        )
      )
  }

  test("a missing referenced image prevents a silently incomplete ZIP") {
    val image = NoReadImageStore.storedPng(ImageId.unsafeFromString("available"), 1L)
    val draft = draftWithTotalAssets(image.imageId).withCommon(_.copy(
      incidentLogImageId = Some(ImageId.unsafeFromString("unavailable"))
    ))
    for
      service <- serviceFor(draft, NoReadImageStore(image))
      listed <- service.list(draft.id).map(assertRight)
      archive <- service.archive(draft.id, accountId, Some(draft.updatedAt))
    yield
      assertEquals(listed.map(_.imageId), List(image.imageId))
      assertAppError(archive, "NOT_FOUND", "source images")
  }

  test("an image lookup outage is not reported as a missing image") {
    val image = NoReadImageStore.storedPng(ImageId.unsafeFromString("unreachable"), 1L)
    val draft = draftWithTotalAssets(image.imageId)
    val failure = new IOException("lookup unavailable")
    val delegate = NoReadImageStore(image)
    val storage = new ImageStorage[IO]:
      export delegate.{save, findForOcr, readVerified, delete}
      def find(imageId: ImageId): IO[Option[StoredImage]] =
        val _ = imageId
        IO.raiseError(failure)
    for
      service <- serviceFor(draft, storage)
      result <- service.archive(draft.id, accountId, None).attempt
    yield assertEquals(result.swap.toOption, Some(failure))
  }

  test("an archive entry rejects a descriptor changed after the entries were listed") {
    TestImageStorage.create[IO].flatMap { storage =>
      for
        image <- saveImage(storage, TestImages.png1x1, "image/png")
        bytes <- storage.readStream(image.copy(mediaType = "image/jpeg")).compile.toVector.attempt
      yield assertAppException(bytes, "DEPENDENCY_FAILED", "metadata changed")
    }
  }

  test("rejects oversized archives before reading image bytes") {
    val image = NoReadImageStore.storedPng(ImageId.unsafeFromString("too-large"), 2L)
    val draft = draftWithTotalAssets(image.imageId)
    for
      service <- serviceFor(draft, NoReadImageStore(image), maxBytes = 1L)
      archive <- service.archive(draft.id, accountId, None)
    yield assertAppError(archive, "PAYLOAD_TOO_LARGE", "archive is too large")
  }

  test("accepts the exact source byte limit but aborts when the resulting ZIP exceeds it") {
    for
      store <- TestImageStorage.create[IO]
      image <- saveImage(store, TestImages.png1x1, "image/png")
      draft = draftWithTotalAssets(image.imageId)
      service <- serviceFor(draft, store, maxBytes = image.sizeBytes)
      archive <- service.archive(draft.id, accountId, None).map(assertRight)
      result <- archive.body.compile.drain.attempt
    yield assertAppException(result, "PAYLOAD_TOO_LARGE", "archive is too large")
  }

  test("the default cap fits three maximum inputs without recompression") {
    val size = SourceImageObjectStorage.MaxUploadBytes
    val bytes = Array.fill[Byte](size)(0)
    val assets = NoReadImageStore.storedPng(ImageId.unsafeFromString("assets"), size.toLong)
    val draft = draftWithTotalAssets(assets.imageId).withCommon(_.copy(
      revenueImageId = Some(ImageId.unsafeFromString("revenue")),
      incidentLogImageId = Some(ImageId.unsafeFromString("incident")),
    ))
    val delegate = NoReadImageStore(assets)
    val storage = new ImageStorage[IO]:
      export delegate.{save, findForOcr, delete}
      def find(imageId: ImageId): IO[Option[StoredImage]] =
        IO.pure(Some(assets.copy(imageId = imageId)))
      def readVerified(imageId: ImageId): IO[Either[AppError, VerifiedImage]] =
        IO.pure(Right(VerifiedImage(assets.copy(imageId = imageId), Chunk.array(bytes))))
    for
      service <- serviceFor(draft, storage)
      archive <- service.archive(draft.id, accountId, None).map(assertRight)
      output <- archive.body.compile.to(Array)
      custom <- serviceFor(draft, storage, archive.sourceBytes + 512L * 1024L)
      roomy <- custom.archive(draft.id, accountId, None).map(assertRight)
      roomyLength <- roomy.body.compile.count
      tight <- serviceFor(draft, storage, archive.sourceBytes)
      compressed <- tight.archive(draft.id, accountId, None).map(assertRight)
      tightLength <- compressed.body.compile.count
    yield
      assert(output.length.toLong > archive.sourceBytes)
      assert(output.length.toLong <= GetMatchDraftSourceImages.DefaultArchiveMaxBytes)
      assertEquals(roomyLength, output.length.toLong)
      scala.util.Using.resource(ZipInputStream(ByteArrayInputStream(output))) { zip =>
        List("01-total-assets.png", "02-revenue.png", "03-incident-log.png").foreach { name =>
          assertEquals(zip.getNextEntry.getName, name)
          assert(java.util.Arrays.equals(zip.readAllBytes(), bytes))
        }
      }
      assert(tightLength < archive.sourceBytes)
  }

  test("an unconsumed archive opens no source and successful consumption releases it") {
    for
      opened <- Ref.of[IO, Boolean](false)
      closed <- Ref.of[IO, Boolean](false)
      archive <- streamingArchive(
        Stream.bracket(opened.set(true))(_ => closed.set(true)) >>
          Stream.chunk(Chunk.array(TestImages.png1x1))
      )
      before <- opened.get
      bytes <- archive.body.compile.to(Array)
      after <- closed.get
    yield
      assert(!before, "response handoff must not own an open source or ZIP producer")
      assert(after)
      assertEquals(zipEntries(bytes), List("01-total-assets.png" -> TestImages.png1x1.toVector))
  }

  test("canceling a source read closes it and stops ZIP generation") {
    for
      opened <- Deferred[IO, Unit]
      closed <- Ref.of[IO, Boolean](false)
      archive <- streamingArchive(
        Stream.bracket(opened.complete(()))(_ => closed.set(true)) >> Stream.eval(IO.never[Byte])
      )
      outcome <- archive.body.compile.drain.start.bracket { writer =>
        opened.get *> writer.cancel *> writer.join
      }(_.cancel).timeout(5.seconds)
      released <- closed.get
    yield
      assert(outcome.isCanceled)
      assert(released)
  }

  test("stopping an archive mid-image closes its source immediately") {
    for
      closed <- Ref.of[IO, Boolean](false)
      archive <- streamingArchive(incompressibleSource.repeat.onFinalize(closed.set(true)))
      _ <- archive.body.drop(256).take(1).compile.drain.timeout(5.seconds)
      released <- closed.get
    yield assert(released)
  }

  test("a source failure after emitting ZIP bytes fails the transfer and releases the source") {
    val failure = new IllegalStateException("synthetic source read failure")
    for
      closed <- Ref.of[IO, Boolean](false)
      archive <- streamingArchive(
        (incompressibleSource ++ Stream.raiseError[IO](failure)).onFinalize(closed.set(true))
      )
      result <- archive.body.compile.drain.attempt
      released <- closed.get
    yield
      assertEquals(result.swap.toOption, Some(failure))
      assert(released)
  }

  test("an HTTP client rejects an interrupted ZIP body after receiving success headers") {
    for
      archive <- streamingArchive(
        incompressibleSource ++
          Stream.raiseError[IO](new IllegalStateException("synthetic failure"))
      )
      http = Kleisli.pure[IO, org.http4s.Request[IO], Response[IO]](
        Response[IO]().withBodyStream(archive.body)
      )
      _ <- EmberServerBuilder.default[IO].withHost(host"127.0.0.1").withPort(port"0")
        .withHttpApp(http: HttpApp[IO]).withShutdownTimeout(1.second).build.use { server =>
          IO.blocking {
            val connection =
              URI.create(s"http://127.0.0.1:${server.address.getPort.toString}/archive")
                .toURL.openConnection() match
                case http: HttpURLConnection => http
                case _ => fail("expected an HTTP connection")
            try
              connection.setReadTimeout(5000)
              assertEquals(connection.getResponseCode, 200)
              intercept[IOException](connection.getInputStream.readAllBytes()) match
                case _: SocketTimeoutException =>
                  fail("a partial archive must abort consumption promptly")
                case _ => ()
            finally connection.disconnect()
          }
        }
    yield ()
  }

  private def incompressibleSource: Stream[IO, Byte] =
    val bytes = new Array[Byte](256 * 1024)
    new java.util.Random(123L).nextBytes(bytes)
    Stream.chunk(Chunk.array(bytes))

  private def streamingArchive(source: Stream[IO, Byte]): IO[MatchDraftSourceImageArchive[IO]] =
    val image = NoReadImageStore.storedPng(ImageId.unsafeFromString("stream-image"), 1L)
    val delegate = NoReadImageStore(image)
    val storage = new ImageStorage[IO]:
      export delegate.{save, find, findForOcr, readVerified, delete}
      override def readStream(image: StoredImage)(using cats.MonadThrow[IO]): Stream[IO, Byte] =
        val _ = image
        source
    val draft = draftWithTotalAssets(image.imageId)
    serviceFor(draft, storage).flatMap(_.archive(draft.id, accountId, None)).map(assertRight)

  private def serviceFor(
      draft: MatchDraft,
      storage: ImageStorage[IO],
  ): IO[GetMatchDraftSourceImages[IO]] =
    serviceFor(draft, storage, GetMatchDraftSourceImages.DefaultArchiveMaxBytes)

  private def serviceFor(
      draft: MatchDraft,
      storage: ImageStorage[IO],
      maxBytes: Long,
  ): IO[GetMatchDraftSourceImages[IO]] =
    for
      drafts <- InMemoryMatchDraftsRepository.create[IO]
      _ <- drafts.create(draft).map(assertRight)
    yield GetMatchDraftSourceImages[IO](drafts, storage, sourceImageArchiveMaxBytes = maxBytes)

  private def saveImage(
      imageStore: ImageStorage[IO],
      bytes: Array[Byte],
      contentType: String,
  ): IO[StoredImage] =
    imageStore.save(accountId, ImageUpload.copyOf(bytes, Some(contentType)), None)
      .map(assertRight)

  private def draftWithTotalAssets(imageId: ImageId): MatchDraft =
    MatchDraft.NeedsReview(common.copy(totalAssetsImageId = Some(imageId)))

  private def zipEntries(bytes: Array[Byte]): List[(String, Vector[Byte])] =
    // A streaming ZIP reader accepts truncated archives without an end-of-central-directory record.
    assertEquals(bytes.takeRight(22).take(4).toVector, Vector[Byte](0x50, 0x4b, 5, 6))
    val zip = ZipInputStream(ByteArrayInputStream(bytes))
    try
      @annotation.tailrec
      def readNext(result: List[(String, Vector[Byte])]): List[(String, Vector[Byte])] =
        Option(zip.getNextEntry) match
          case None => result.reverse
          case Some(entry) =>
            val body = zip.readAllBytes().toVector
            zip.closeEntry()
            readNext((entry.getName -> body) :: result)
      readNext(Nil)
    finally zip.close()
