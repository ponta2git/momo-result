package momo.api.integration

import java.io.InputStream
import java.net.{InetAddress, InetSocketAddress, ServerSocket, Socket}
import java.util.concurrent.CountDownLatch

import scala.concurrent.duration.DurationInt

import cats.data.Kleisli
import cats.effect.{Deferred, IO, Resource}
import cats.syntax.all.*
import org.http4s.{Request, Response, Status, Uri}
import org.typelevel.doobie.implicits.*

import momo.api.adapters.postgres.PostgresSeriesAnalysisReaderCapability

final class PostgresSeriesAnalysisReaderCapabilitySpec extends IntegrationSuite:
  test("reader capability is active while the API resource is held and drains on release"):
    for
      active <- PostgresSeriesAnalysisReaderCapability.resource[IO](
        transactor,
        listenForAttestation = false
      )
        .use(_ => capabilityRow)
      draining <- capabilityRow
    yield
      assertEquals(
        active,
        (
          "[11]",
          "[\"series-analysis-artifact-v11-full-validation-v3\"]",
          false
        ),
      )
      assertEquals(
        draining,
        (
          "[11]",
          "[\"series-analysis-artifact-v11-full-validation-v3\"]",
          true
        ),
      )

  for awaitingPeer <- List(true, false) do
    val phase = if awaitingPeer then "waiting for a connection" else "reading a connected peer"
    test(s"shutdown closes the listener and drains while $phase") {
      val accepting = new CountDownLatch(1)
      val reading = new CountDownLatch(1)
      // Observe actual blocking socket operations so release cannot race ahead of the probe.
      val listener = Resource.fromAutoCloseable(IO.blocking {
        new ServerSocket():
          override def accept(): Socket =
            accepting.countDown()
            val peer = new Socket():
              override def getInputStream(): InputStream =
                // Only shutdown can unblock this read, even if the test runs slowly.
                setSoTimeout(0)
                reading.countDown()
                super.getInputStream()
            implAccept(peer)
            peer
      }).evalTap(server =>
        IO.blocking {
          server.setReuseAddress(true)
          server.bind(new InetSocketAddress(InetAddress.getLoopbackAddress, 0))
        }
      )

      listener.use { server =>
        val address = server.getLocalSocketAddress
        val client = Option.unless(awaitingPeer)(Resource.fromAutoCloseable(IO.blocking(
          new Socket(server.getInetAddress, server.getLocalPort)
        ))).sequence
        Deferred[IO, Unit].flatMap { stop =>
          val running = PostgresSeriesAnalysisReaderCapability
            .resource[IO](transactor, Some(Resource.pure[IO, ServerSocket](server)))
            .use(_ => stop.get)
          running.background.use { stopped =>
            (IO.interruptible(accepting.await()) *> client.use { peer =>
              for
                _ <- IO.interruptible(reading.await()).whenA(peer.nonEmpty)
                _ <- stop.complete(())
                _ <- stopped.flatMap(_.embedNever)
                draining <- capabilityRow.map(_._3)
                _ <- IO(assert(draining))
                _ <- peer.traverse_(socket =>
                  IO.blocking {
                    socket.setSoTimeout(2000)
                    assertEquals(socket.getInputStream.read(), -1)
                  }
                )
                _ <- Resource.fromAutoCloseable(IO.blocking(new ServerSocket())).use(rebound =>
                  IO.blocking {
                    rebound.setReuseAddress(true)
                    rebound.bind(address)
                  }
                )
              yield ()
            }).timeout(5.seconds).guarantee(IO.blocking(server.close()))
          }
        }
      }
    }

  test("a waiting candidate is admitted only after its active contract is confirmed"):
    val contract =
      momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract.ValidationContractId
    def publish(target: String): IO[Unit] = sql"""
      UPDATE series_analysis_release_state SET validation_contract_id = $target WHERE singleton_key = 'current'
    """.update.run.transact(transactor).void
    publish("previous-reader-contract") *>
      PostgresSeriesAnalysisReaderCapability.resource[IO](
        transactor,
        listenForAttestation = false
      ).use { reader =>
        val app = reader.guard(Kleisli.pure[IO, Request[IO], Response[IO]](Response[IO](Status.Ok)))
        def status(path: String) =
          app.run(Request[IO](uri = Uri.unsafeFromString(path))).map(_.status)
        for
          pending <- status("/api/matches")
          live <- status("/healthz")
          pendingProof <- reader.attest(requireActive = true).attempt
          _ <- publish(contract)
          before <- status("/api/matches")
          _ <- reader.attest(requireActive = true)
          after <- status("/api/matches")
          _ <- publish("previous-reader-contract")
          _ <- reader.attest(requireActive = false)
          retired <- status("/api/matches")
        yield
          assert(pendingProof.isLeft)
          assertEquals(
            List(pending, live, before, after, retired),
            List(
              Status.ServiceUnavailable,
              Status.Ok,
              Status.ServiceUnavailable,
              Status.Ok,
              Status.ServiceUnavailable
            )
          )
      }

  private def capabilityRow: IO[(String, String, Boolean)] = sql"""
    SELECT artifact_schema_versions::text, validation_contract_ids::text, draining
    FROM series_analysis_reader_capabilities
  """.query[(String, String, Boolean)].unique.transact(transactor)
