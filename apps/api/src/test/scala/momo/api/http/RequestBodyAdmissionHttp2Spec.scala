package momo.api.http

import java.io.{BufferedReader, EOFException, InputStreamReader}
import java.net.{InetAddress, ServerSocket, SocketException, URI}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Path

import scala.concurrent.duration.*

import cats.data.Kleisli
import cats.effect.{Deferred, IO, Resource}
import cats.syntax.all.*
import com.comcast.ip4s.*
import fs2.io.net.{Network, Socket}
import fs2.{Chunk, Stream}
import org.http4s.ember.server.EmberServerBuilder
import org.http4s.{HttpApp, Request, Response, Status}
import scodec.bits.ByteVector

import momo.api.MomoCatsEffectSuite
import momo.api.adapters.storage.r2.{
  R2Credentials,
  R2SourceImageObjectStorage,
  R2SourceImageObjectStorageConfig
}
import momo.api.config.{AppConfig, AppEnv, IngressConfig}
import momo.api.domain.ids.ImageId
import momo.api.ports.storage.{ImageValidation, Sha256Hex, SourceImageObjectKey}
import momo.api.testing.TestImages

final class RequestBodyAdmissionHttp2Spec extends MomoCatsEffectSuite:
  List(false, true).foreach { sendHeaders =>
    val phase = if sendHeaders then "body" else "headers"
    test(
      s"resetting a preview awaiting storage $phase closes its connection and releases the download slot"
    ) {
      val path = "/api/match-drafts/example/source-images/"
      val listener = Resource.fromAutoCloseable(IO.blocking {
        val socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        socket.setSoTimeout(5000)
        socket
      })
      listener.use { backend =>
        val credentials = R2Credentials.fromStrings("test", "test").fold(fail(_), identity)
        val config = R2SourceImageObjectStorageConfig.create(
          URI.create(s"http://127.0.0.1:${backend.getLocalPort}"),
          "auto",
          "wire-test",
          credentials,
          java.time.Duration.ofSeconds(20),
          java.time.Duration.ofSeconds(15),
          2,
        ).fold(fail(_), identity)
        val key = SourceImageObjectKey.forImage(ImageId.unsafeFromString("preview"), "png")
          .fold(fail(_), identity)
        R2SourceImageObjectStorage.resource[IO](config).use { storage =>
          for
            admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 1L)
            released <- Deferred[IO, Unit]
            admitted = admission(Kleisli[IO, Request[IO], Response[IO]] { req =>
              if req.uri.path.renderString == path + "total_assets" then
                storage.get(key).map(_.fold(
                  _ => Response[IO](Status.BadGateway),
                  image =>
                    Response[IO](Status.Ok).withBodyStream(Stream.chunk(image.bytes))
                ))
              else IO.pure(Response[IO](Status.Ok).withEntity("recovered"))
            })
            app = Kleisli[IO, Request[IO], Response[IO]](req =>
              admitted.run(req).onCancel(released.complete(()).void)
            )
            _ <- server(app).use { address =>
              peer(address).use { client =>
                client.get(1, path + "total_assets") *>
                  Resource.fromAutoCloseable(IO.blocking(backend.accept())).use { connection =>
                    for
                      _ <- IO.blocking {
                        connection.setSoTimeout(5000)
                        val headers = new BufferedReader(new InputStreamReader(
                          connection.getInputStream,
                          UTF_8
                        ))
                        assert(headers.readLine().startsWith("GET "))
                        while Option(headers.readLine()).exists(_.nonEmpty) do ()
                        if sendHeaders then
                          // Write beyond the socket buffer so the client is consuming the body before reset.
                          connection.setSendBufferSize(8192)
                          val bytes =
                            java.util.Arrays.copyOf(TestImages.png1x1, ImageValidation.MaxBytes)
                          val response =
                            s"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: ${bytes.length}\r\nx-amz-meta-momo-sha256: ${Sha256Hex.digest(bytes).value}\r\n\r\n"
                          connection.getOutputStream.write(response.getBytes(UTF_8))
                          connection.getOutputStream.write(bytes, 0, bytes.length - 1)
                          connection.getOutputStream.flush()
                      }
                      _ <- client.resetAndAwaitAck(1)
                      _ <- IO.blocking {
                        // A canceled fiber alone is insufficient: the storage peer must observe closure.
                        try assertEquals(connection.getInputStream.read(), -1)
                        catch case _: SocketException => ()
                      }
                      _ <- released.get.timeout(5.seconds)
                      _ <- client.get(3, path + "revenue")
                      next <- client.body(3).timeout(5.seconds)
                    yield assertEquals(next, "recovered")
                  }
              }
            }
          yield ()
        }
      }
    }
  }

  test("an authenticated protocol probe recognizes the actual HTTP/2 loopback peer") {
    val credential = "test-only-origin-credential-32-bytes"
    for
      ingress <- IngressConfig.load[IO](
        Map("MOMO_CANONICAL_HOST" -> "localhost", "MOMO_ORIGIN_LOCK_TOKEN" -> credential),
        AppEnv.Prod
      )
      config = AppConfig(AppEnv.Prod, "127.0.0.1", 8080, Path.of("/tmp"), Nil, ingress = ingress)
      app = RuntimeIngressMiddleware[IO](config)(RuntimeHttp2ProbeMiddleware[IO](Kleisli(_ =>
        IO.pure(Response[IO](Status.NotFound))
      )))
      _ <- server(app).use { address =>
        peer(address).use { client =>
          for
            _ <- client.get(
              1,
              RuntimeHttp2ProbeMiddleware.Path,
              List(
                "x-momo-origin-lock" -> credential,
                "x-momo-runtime-probe" -> RuntimeHttp2ProbeMiddleware.HeaderValue,
              )
            )
            result <- client.body(1).timeout(5.seconds)
          yield assert(result.contains("HTTP/2.0"))
        }
      }
    yield ()
  }

  test("ingress rejects an unfinished unauthorized stream without blocking the next health check") {
    for
      ingress <- IngressConfig.load[IO](
        Map(
          "MOMO_CANONICAL_HOST" -> "localhost",
          "MOMO_ORIGIN_LOCK_TOKEN" -> "test-only-origin-credential-32-bytes",
        ),
        AppEnv.Prod
      )
      config = AppConfig(AppEnv.Prod, "127.0.0.1", 8080, Path.of("/tmp"), Nil, ingress = ingress)
      handled <- IO.ref(0)
      app = RuntimeIngressMiddleware[IO](config)(Kleisli(_ =>
        handled.update(_ + 1).as(Response[IO](Status.Ok).withEntity("healthy"))
      ))
      _ <- server(app).use { address =>
        peer(address).use { client =>
          for
            _ <- client.post(1, "/api/rejected", None)
            rejected <- client.body(1).timeout(5.seconds)
            before <- handled.get
            _ <- client.get(3, "/healthz")
            healthy <- client.body(3).timeout(5.seconds)
            after <- handled.get
          yield
            assertEquals(rejected, "")
            assertEquals(before, 0)
            assertEquals(healthy, "healthy")
            assertEquals(after, 1)
        }
      }
    yield ()
  }

  test("HEAD sends no content and releases capacity for the next stream") {
    for
      admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 1L)
      app = HeadResponseMiddleware(admission(Kleisli[IO, Request[IO], Response[IO]](_ =>
        IO.pure(Response[IO](Status.Ok).withEntity("representation"))
      )))
      _ <- server(app).use { address =>
        peer(address).use { client =>
          for
            _ <- client.head(1, "/api/data")
            head <- client.body(1).timeout(5.seconds)
            _ <- client.get(3, "/api/data")
            get <- client.body(3).timeout(5.seconds)
          yield
            assertEquals(head, "")
            assertEquals(get, "representation")
        }
      }
    yield ()
  }

  test("independent requests progress concurrently on the same HTTP/2 connection") {
    for
      admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 2L)
      entered <- Deferred[IO, Unit]
      release <- Deferred[IO, Unit]
      app = admission(Kleisli[IO, Request[IO], Response[IO]] { request =>
        val response = Response[IO](Status.Ok).withEntity("complete")
        if request.uri.path.renderString == "/api/held" then
          entered.complete(()).void *> release.get.as(response)
        else IO.pure(response)
      })
      _ <- server(app).use { address =>
        peer(address).use { client =>
          (for
            _ <- client.get(1, "/api/held")
            _ <- entered.get.timeout(5.seconds)
            _ <- client.get(3, "/api/independent")
            independent <- client.body(3).timeout(5.seconds)
            _ <- release.complete(())
            held <- client.body(1).timeout(5.seconds)
          yield
            assertEquals(independent, "complete")
            assertEquals(held, "complete")
          ).guarantee(release.complete(()).void)
        }
      }
    yield ()
  }

  test("early size rejection leaves an unfinished upload and the connection reusable") {
    for
      handled <- IO.ref(0)
      app = MaxBodySizeMiddleware.requestAndUpload[IO](4L, 8L)(
        Kleisli[IO, Request[IO], Response[IO]](_ =>
          handled.update(_ + 1).as(Response[IO](Status.Ok).withEntity("recovered"))
        )
      )
      _ <- server(app).use { address =>
        peer(address).use { client =>
          for
            _ <- client.post(1, "/api/upload", Some("9"))
            rejected <- client.body(1).timeout(5.seconds)
            before <- handled.get
            _ <- client.get(3, "/api/next")
            next <- client.body(3).timeout(5.seconds)
          yield
            assert(rejected.contains("PAYLOAD_TOO_LARGE"))
            assertEquals(before, 0)
            assertEquals(next, "recovered")
        }
      }
    yield ()
  }

  test("streamed size rejection and a reset upload release mutation capacity") {
    for
      admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 1L)
      reading <- Deferred[IO, Unit]
      finalized <- Deferred[IO, Unit]
      released <- Deferred[IO, Unit]
      limited = MaxBodySizeMiddleware.requestAndUpload[IO](4L, 8L)(admission(
        Kleisli[IO, Request[IO], Response[IO]] { request =>
          val body =
            if request.uri.path.renderString == "/api/reset" then
              Stream.exec(reading.complete(()).void) ++
                request.body
                  .onFinalize(finalized.complete(()).void)
            else request.body
          body.compile.drain.as(Response[IO](Status.Ok).withEntity("recovered"))
        }
      ))
      app = Kleisli[IO, Request[IO], Response[IO]] { request =>
        HttpErrorMiddleware(limited).run(request).guarantee(
          released.complete(()).void.whenA(request.uri.path.renderString == "/api/reset")
        )
      }
      _ <- server(app).use { address =>
        peer(address).use { client =>
          for
            _ <- client.post(1, "/api/write", None)
            _ <- client.data(1, "12345", endStream = false)
            rejected <- client.body(1).timeout(5.seconds)
            _ <- client.post(3, "/api/reset", None)
            _ <- reading.get.timeout(5.seconds)
            _ <- client.resetAndAwaitAck(3)
            _ <- finalized.get.timeout(5.seconds)
            _ <- released.get.timeout(5.seconds)
            _ <- client.post(5, "/api/write", None)
            _ <- client.data(5, "1234", endStream = true)
            next <- client.body(5).timeout(5.seconds)
          yield
            assert(rejected.contains("PAYLOAD_TOO_LARGE"))
            assertEquals(next, "recovered")
        }
      }
    yield ()
  }

  test("a reset before response headers releases read capacity through transfer logging") {
    for
      admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 1L)
      responseReady <- Deferred[IO, Unit]
      returnResponse <- Deferred[IO, Unit]
      payloadEvaluations <- IO.ref(0)
      bodyFinalizations <- IO.ref(0)
      handled <- IO.ref(0)
      underlying = Kleisli[IO, Request[IO], Response[IO]] { request =>
        handled.update(_ + 1).as {
          if request.uri.path.renderString == "/api/canceled" then
            Response[IO](Status.Ok).withBodyStream(
              (Stream.exec(payloadEvaluations.update(_ + 1)) ++ Stream.emit[IO, Byte](1))
                .onFinalize(bodyFinalizations.update(_ + 1))
            )
          else Response[IO](Status.Ok).withEntity("recovered")
        }
      }
      logged = RequestDurationLoggingMiddleware(underlying, admission.apply)
      // Hold the fully wrapped Response so the peer's reset is processed before the server
      // starts sending its headers. The PING acknowledgment below supplies the wire barrier.
      // Preserve ownership while this test-only gate holds an already acquired Response;
      // handler cancellation must not discard it before the server can release its body.
      app = Kleisli[IO, Request[IO], Response[IO]] { request =>
        IO.uncancelable { poll =>
          poll(logged.run(request)).flatMap { response =>
            if request.uri.path.renderString == "/api/canceled" then
              responseReady.complete(()).void *> returnResponse.get.as(response)
            else IO.pure(response)
          }
        }
      }
      _ <- server(app).use { address =>
        peer(address).use { client =>
          (for
            _ <- client.get(1, "/api/canceled")
            _ <- responseReady.get.timeout(5.seconds)
            _ <- client.resetAndAwaitAck(1)
            _ <- returnResponse.complete(())
            _ <- client.get(3, "/api/next")
            first <- client.body(3).timeoutTo(
              5.seconds,
              (handled.get, payloadEvaluations.get, bodyFinalizations.get).tupled.flatMap {
                case (requests, evaluations, finalizations) =>
                  IO.raiseError(new AssertionError(
                    s"follow-up read stalled: handled=$requests payload=$evaluations " +
                      s"finalized=$finalizations"
                  ))
              },
            )
            _ <- client.get(5, "/api/another")
            second <- client.body(5).timeout(5.seconds)
            evaluations <- payloadEvaluations.get
            finalizations <- bodyFinalizations.get
          yield
            assertEquals(first, "recovered")
            assertEquals(second, "recovered")
            assertEquals(evaluations, 0, "reset responses must not execute their payload")
            assertEquals(finalizations, 1, "the abandoned body must be released exactly once")
          ).guarantee(returnResponse.complete(()).void)
        }
      }
    yield ()
  }

  private def server(app: HttpApp[IO]): Resource[IO, SocketAddress[Host]] =
    EmberServerBuilder.default[IO].withHost(host"127.0.0.1").withPort(port"0")
      .withHttp2.withHttpApp(app).withShutdownTimeout(1.second).build.map { running =>
        SocketAddress(host"127.0.0.1", Port.fromInt(running.address.getPort).get)
      }

  private def peer(address: SocketAddress[Host]): Resource[IO, Peer] =
    Network[IO].connect(address).evalMap { socket =>
      val client = new Peer(socket)
      client.initialize.as(client)
    }

  // A minimal prior-knowledge peer exposes RST_STREAM, which ordinary HTTP clients do not
  // let tests place between Response creation and header transmission. It uses only public
  // sockets and HTTP/2 wire fields; the actual server, HPACK encoder and middleware run intact.
  private final class Peer(socket: Socket[IO]):
    private val pingPayload = ByteVector.fromValidHex("0102030405060708")

    def initialize: IO[Unit] =
      socket.write(Chunk.array("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n".getBytes(UTF_8))) *>
        write(Frame(4, 0, 0, ByteVector.empty))

    def get(streamId: Int, path: String): IO[Unit] = get(streamId, path, Nil)

    def get(
        streamId: Int,
        path: String,
        extraHeaders: List[(String, String)],
    ): IO[Unit] =
      headers(streamId, path, post = false, None, head = false, extraHeaders)

    def head(streamId: Int, path: String): IO[Unit] =
      headers(streamId, path, post = false, None, head = true, Nil)

    def post(streamId: Int, path: String, length: Option[String]): IO[Unit] =
      headers(streamId, path, post = true, length, head = false, Nil)

    def data(streamId: Int, value: String, endStream: Boolean): IO[Unit] =
      write(Frame(0, if endStream then 1 else 0, streamId, ByteVector.view(value.getBytes(UTF_8))))

    private def headers(
        streamId: Int,
        path: String,
        post: Boolean,
        length: Option[String],
        head: Boolean,
        extraHeaders: List[(String, String)],
    ): IO[Unit] =
      // HPACK static-table indices: :method GET, :scheme http, :authority, :path.
      // Literal strings use no Huffman coding or dynamic table, so later requests are independent.
      val authority = "localhost".getBytes(UTF_8)
      val target = path.getBytes(UTF_8)
      val method = if head then
        ByteVector(0x02.toByte, 4.toByte) ++ ByteVector.view("HEAD".getBytes(UTF_8))
      else ByteVector((if post then 0x83 else 0x82).toByte)
      val fields = method ++ ByteVector(
        0x86.toByte,
        0x01.toByte,
        authority.length.toByte
      ) ++
        ByteVector.view(authority) ++ ByteVector(0x04.toByte, target.length.toByte) ++
        ByteVector.view(target) ++ length.fold(ByteVector.empty) { value =>
          // Literal without indexing, indexed name 28 (content-length).
          ByteVector(0x0f.toByte, 13.toByte, value.length.toByte) ++
            ByteVector.view(value.getBytes(UTF_8))
        } ++ extraHeaders.foldLeft(ByteVector.empty) { case (bytes, (name, value)) =>
          // Literal header without indexing, with a new name; test values fit one byte.
          bytes ++ ByteVector(0.toByte, name.length.toByte) ++
            ByteVector.view(name.getBytes(UTF_8)) ++
            ByteVector(value.length.toByte) ++ ByteVector.view(value.getBytes(UTF_8))
        }
      write(Frame(1, if post then 4 else 5, streamId, fields)) // END_HEADERS, optional END_STREAM

    def resetAndAwaitAck(streamId: Int): IO[Unit] =
      write(Frame(3, 0, streamId, ByteVector.fromInt(8))) *> // CANCEL
        write(Frame(6, 0, 0, pingPayload)) *> awaitPingAck

    def body(streamId: Int): IO[String] =
      def collect(bytes: ByteVector): IO[String] = read.flatMap { frame =>
        if frame.streamId == streamId && frame.kind == 3 then
          IO.raiseError(new AssertionError(s"follow-up stream $streamId was reset"))
        else if frame.streamId == streamId && (frame.kind == 0 || frame.kind == 1) then
          val next = if frame.kind == 0 then bytes ++ frame.payload else bytes
          if (frame.flags & 1) != 0 then IO.pure(new String(next.toArray, UTF_8))
          else collect(next)
        else acknowledge(frame) *> collect(bytes)
      }
      collect(ByteVector.empty)

    private def awaitPingAck: IO[Unit] = read.flatMap { frame =>
      if frame.kind == 6 && (frame.flags & 1) != 0 &&
        frame.payload.toHex == pingPayload.toHex
      then IO.unit
      else acknowledge(frame) *> awaitPingAck
    }.timeout(5.seconds)

    private def acknowledge(frame: Frame): IO[Unit] =
      if frame.kind == 4 && (frame.flags & 1) == 0 then
        write(Frame(4, 1, 0, ByteVector.empty))
      else if frame.kind == 6 && (frame.flags & 1) == 0 then
        write(Frame(6, 1, 0, frame.payload))
      else if frame.kind == 7 then
        IO.raiseError(new AssertionError(s"HTTP/2 connection closed: ${frame.payload.toHex}"))
      else IO.unit

    private def write(frame: Frame): IO[Unit] =
      val length = frame.payload.length.toInt
      val header = ByteVector(
        (length >> 16).toByte,
        (length >> 8).toByte,
        length.toByte,
        frame.kind.toByte,
        frame.flags.toByte,
      ) ++ ByteVector.fromInt(frame.streamId)
      socket.write(Chunk.byteVector(header ++ frame.payload))

    private def read: IO[Frame] =
      for
        header <- readExactly(9)
        length = ((header(0) & 0xff) << 16) | ((header(1) & 0xff) << 8) | (header(2) & 0xff)
        payload <- readExactly(length)
      yield Frame(
        header(3) & 0xff,
        header(4) & 0xff,
        header.drop(5).toInt() & 0x7fffffff,
        payload,
      )

    private def readExactly(length: Int): IO[ByteVector] =
      if length == 0 then IO.pure(ByteVector.empty)
      else
        socket.readN(length).flatMap { bytes =>
          if bytes.size == length then IO.pure(bytes.toByteVector)
          else IO.raiseError(new EOFException("HTTP/2 peer closed before completing a frame"))
        }

  private final case class Frame(kind: Int, flags: Int, streamId: Int, payload: ByteVector)
