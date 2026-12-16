package momo.api.http

import scala.concurrent.duration.*

import cats.data.Kleisli
import cats.effect.testkit.TestControl
import cats.effect.{Deferred, IO, Outcome, Resource}
import cats.~>
import ch.qos.logback.classic.Level
import fs2.Stream
import org.http4s.{Header, HttpApp, HttpVersion, Method, Request, Response, Status, Uri}

import momo.api.MomoCatsEffectSuite
import momo.api.testing.LogbackCapture

final class RequestDurationLoggingMiddlewareSpec extends MomoCatsEffectSuite:
  private val request = Request[IO](
    uri = Uri.unsafeFromString("/stream"),
    httpVersion = HttpVersion.`HTTP/2`,
  ).putHeaders(Header.Raw(RequestIdMiddleware.HeaderName, "request-stream-1"))

  List((Method.HEAD, Status.Ok), (Method.GET, Status.NoContent), (Method.GET, Status.NotModified))
    .foreach { case (method, status) =>
      test(s"${method.name} ${status.code} preserves cleanup without reporting a body transfer") {
        captureLogs { events =>
          for
            releases <- IO.ref(0)
            app = RequestDurationLoggingMiddleware[IO](Kleisli(_ =>
              IO.pure(Response[IO](status).withBodyStream(
                Stream.empty.onFinalize(releases.update(_ + 1))
              ))
            ))
            response <- app.run(request.withMethod(method))
            _ <- response.body.compile.drain
            released <- releases.get
            logged <- events
          yield
            assertEquals(released, 1)
            assertEquals(logged.count(_.startsWith("http_response_ready ")), 1)
            assert(!logged.exists(_.startsWith("http_response_transfer_completed ")))
        }
      }
    }

  test("logs readiness before pull and successful transfer only after the body is consumed"):
    val app = middleware(Stream.emits[IO, Byte](Array[Byte](1, 2, 3)))

    captureLogs { events =>
      for
        response <- app.run(request)
        beforePull <- events
        body <- response.body.compile.toList
        afterPull <- events
      yield
        assertEquals(body, List[Byte](1, 2, 3))
        val ready = beforePull.filter(_.startsWith("http_response_ready "))
        assertEquals(ready.size, 1)
        assert(ready.head.contains("httpVersion=HTTP/2.0"))
        assert(!beforePull.exists(_.startsWith("http_response_transfer_completed ")))
        val completed = completedTransfer(afterPull)
        assert(completed.contains("httpVersion=HTTP/2.0"))
        assert(completed.contains("outcome=succeeded"))
        assert(completed.contains("bodyBytes=3"))
        assert(completed.contains("requestId=request-stream-1"))
    }

  test("logs an errored body once with only bytes pulled from the observed stream"):
    val failure = new RuntimeException("stream failed")
    val body = Stream.emits[IO, Byte](Array[Byte](1, 2)) ++ Stream.raiseError[IO](failure)
    val app = middleware(body)

    captureLogs { events =>
      for
        response <- app.run(request)
        result <- response.body.compile.drain.attempt
        captured <- events
      yield
        assertEquals(result, Left(failure))
        val completed = completedTransfer(captured)
        assert(completed.contains("outcome=errored"))
        assert(completed.contains("bodyBytes=2"))
        assert(completed.contains("errorClass=java.lang.RuntimeException"))
        assert(!completed.contains(failure.getMessage))
    }

  test("logs cancellation once and does not report the transfer as successful"):
    captureLogs { events =>
      for
        started <- Deferred[IO, Unit]
        body = Stream.exec(started.complete(()).void) ++ Stream.never[IO]
        response <- middleware(body).run(request)
        _ <- response.body.compile.drain.background.use(_ => started.get)
        captured <- events
      yield
        val completed = completedTransfer(captured)
        assert(completed.contains("outcome=canceled"))
        assert(completed.contains("bodyBytes=0"))
    }

  test("cancellation during response handoff preserves the body release for the consumer"):
    TestControl.executeEmbed {
      val readRequest = request.withUri(Uri.unsafeFromString("/api/matches"))
      for
        admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 1L)
        responseReady <- Deferred[IO, Unit]
        finishHandoff <- Deferred[IO, Unit]
        bodiesReleased <- IO.ref(0)
        admitted = admission(Kleisli[IO, Request[IO], Response[IO]](_ =>
          IO.pure(Response[IO](Status.Ok).withBodyStream(
            Stream.empty.onFinalize(bodiesReleased.update(_ + 1))
          ))
        ))
        // The response already owns the permit while this masked finalizer is running.
        // A cancellation must not lose it between the inner app and the logging wrapper.
        app = RequestDurationLoggingMiddleware[IO](Kleisli(value =>
          admitted.run(value).guaranteeCase {
            case Outcome.Succeeded(_) => responseReady.complete(()).void *> finishHandoff.get
            case _ => IO.unit
          }
        ))
        consumer = Resource.makeFull[IO, Response[IO]](poll => poll(app.run(readRequest)))(
          _.body.compile.drain
        )
        fiber <- consumer.use(_ => IO.never[Unit]).start
        _ <- responseReady.get
        cancellation <- fiber.cancel.start
        _ <- IO.sleep(1.millis)
        _ <- finishHandoff.complete(())
        outcome <- fiber.join
        _ <- cancellation.joinWithNever
        released <- bodiesReleased.get
        next <- app.run(readRequest)
        _ <- next.body.compile.drain
      yield
        assert(outcome.isCanceled)
        assertEquals(released, 1)
        assertEquals(next.status, Status.Ok)
    }

  test("cancellation at the first body scope releases admission before transfer observation"):
    TestControl.executeEmbed {
      val readRequest = request.withUri(Uri.unsafeFromString("/api/matches"))
      for
        admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 1L)
        firstEffect <- IO.ref(true)
        app = RequestDurationLoggingMiddleware[IO](
          Kleisli(_ => IO.pure(Response[IO](Status.Ok).withEntity("recovered"))),
          admission.apply,
        )
        response <- app.run(readRequest)
        // Cancel just as the leading body resource finishes acquisition. With observation
        // outside admission, only the observer finalizes and the next read stays busy.
        outcome <- response.body.translate(new (IO ~> IO):
          def apply[A](effect: IO[A]): IO[A] = firstEffect.getAndSet(false).flatMap { first =>
            if first then effect <* IO.canceled else effect
          }).compile.drain.start.flatMap(_.join)
        next <- app.run(readRequest)
        content <- next.bodyText.compile.string
      yield
        assert(outcome.isCanceled)
        assertEquals(next.status, Status.Ok)
        assertEquals(content, "recovered")
    }

  test("admission denials retain readiness logging with the time spent queueing"):
    TestControl.executeEmbed {
      captureLogs { events =>
        val readRequest = request.withUri(Uri.unsafeFromString("/api/matches"))
        for
          admission <- RequestBodyAdmission.create[IO](1L, 1L, 1L, 1L, 1L)
          app = RequestDurationLoggingMiddleware[IO](
            Kleisli(_ => IO.pure(Response[IO](Status.Ok).withEntity("held"))),
            admission.apply,
          )
          first <- app.run(readRequest)
          denied <- app.run(readRequest)
          _ <- denied.body.compile.drain
          _ <- first.body.compile.drain
          captured <- events
        yield
          assertEquals(denied.status, Status.ServiceUnavailable)
          assert(captured.exists(message =>
            message.startsWith("http_response_ready ") && message.contains("status=503") &&
              message.contains("handlerDurationMs=5000")
          ))
      }
    }

  private def middleware(body: Stream[IO, Byte]): HttpApp[IO] =
    RequestDurationLoggingMiddleware[IO](Kleisli(_ =>
      IO.pure(
        Response[IO](Status.Ok).withBodyStream(body)
      )
    ))

  private def completedTransfer(messages: Vector[String])(using munit.Location): String =
    val completed = messages.filter(_.startsWith("http_response_transfer_completed "))
    assertEquals(completed.size, 1)
    completed.head

  private def captureLogs[A](
      use: IO[Vector[String]] => IO[A]
  ): IO[A] = LogbackCapture.withEvents(
    "momo.api.http.RequestDurationLoggingMiddleware",
    Level.INFO,
  ) { events =>
    use(events.map(_.collect {
      case event if event.getMDCPropertyMap.get(RequestIdMiddleware.MdcKey) == "request-stream-1" =>
        event.getFormattedMessage
    }))
  }
