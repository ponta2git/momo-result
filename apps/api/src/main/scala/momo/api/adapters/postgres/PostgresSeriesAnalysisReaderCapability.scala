package momo.api.adapters.postgres

import java.io.IOException
import java.net.{InetAddress, InetSocketAddress, ServerSocket, Socket, StandardProtocolFamily}
import java.nio.channels.ServerSocketChannel
import java.nio.charset.StandardCharsets
import java.util.UUID

import cats.data.Kleisli
import cats.effect.syntax.all.*
import cats.effect.{Async, Ref, Resource}
import cats.syntax.all.*
import org.http4s.{HttpApp, Response, Status}
import org.typelevel.doobie.*
import org.typelevel.doobie.implicits.*

import momo.api.contracts.seriesanalysis.SeriesAnalysisArtifactContract

private[api] object PostgresSeriesAnalysisReaderCapability:
  // The machine-local release command uses this socket to challenge the running JVM.
  private val AttestationPort = 19371
  private val Challenge = "momo-release-attest-v1\n".getBytes(StandardCharsets.US_ASCII)
  private val ActiveChallenge = "momo-release-active-v1\n".getBytes(StandardCharsets.US_ASCII)

  final class ReaderAdmission[F[_]: Async] private[PostgresSeriesAnalysisReaderCapability] (
      admitted: Ref[F, Boolean],
      register: F[Boolean],
      readerId: String,
  ):
    def attest(requireActive: Boolean): F[String] =
      register.flatTap(admitted.set).flatMap { active =>
        if active || !requireActive then readerId.pure[F]
        else Async[F].raiseError(IllegalStateException("analysis reader is not admitted"))
      }

    def guard(app: HttpApp[F]): HttpApp[F] = Kleisli { request =>
      if request.uri.path.renderString == "/healthz" then app.run(request)
      else
        admitted.get.flatMap {
          case true => app.run(request)
          case false => Async[F].pure(Response[F](Status.ServiceUnavailable))
        }
    }

  def resource[F[_]: Async](
      transactor: Transactor[F],
      listenForAttestation: Boolean,
  ): Resource[F, ReaderAdmission[F]] = resource(
    transactor,
    Option.when(listenForAttestation)(
      Resource.fromAutoCloseable(
        Async[F].blocking(ServerSocketChannel.open(StandardProtocolFamily.INET).socket())
      ).evalTap(server =>
        Async[F].blocking {
          server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), AttestationPort))
        }
      )
    ),
  )

  def resource[F[_]: Async](
      transactor: Transactor[F],
      listener: Option[Resource[F, ServerSocket]],
  ): Resource[F, ReaderAdmission[F]] =
    for
      _ <- Resource.eval(Async[F].delay(SeriesAnalysisPayloadValidator.ensureReady()))
      readerId <- Resource.eval(Async[F].delay(UUID.randomUUID().toString))
      admitted <- Resource.eval(Ref.of[F, Boolean](false))
      admission = ReaderAdmission(admitted, register(readerId, transactor), readerId)
      _ <- Resource.make(admission.attest(requireActive = false))(_ =>
        markDraining(readerId, transactor)
      )
      _ <- listener.traverse_(_.flatMap(server => releaseProbe(server, admission.attest)))
    yield admission

  private def releaseProbe[F[_]: Async](
      server: ServerSocket,
      attest: Boolean => F[String],
  ): Resource[F, Unit] =
    // A failed challenge returns no evidence. A later connection can try again.
    val serve = Resource.fromAutoCloseable(Async[F].blocking(server.accept())).use { socket =>
      Async[F].cancelable(answer(socket, attest), Async[F].blocking(socket.close()))
    }
    // Closing the listener releases accept even while resource acquisition masks cancellation.
    Resource.make(serve.foreverM[Unit].recover {
      case _: IOException if server.isClosed => ()
    }.start)(fiber => Async[F].blocking(server.close()).guarantee(fiber.cancel)).void

  private def answer[F[_]: Async](socket: Socket, attest: Boolean => F[String]): F[Unit] =
    Async[F].blocking {
      socket.setSoTimeout(1000)
      socket.getInputStream.readNBytes(Challenge.length)
    }.flatMap { request =>
      val requireActive = java.util.Arrays.equals(request, ActiveChallenge)
      if requireActive || java.util.Arrays.equals(request, Challenge) then
        attest(requireActive).flatMap { readerId =>
          Async[F].blocking {
            socket.getOutputStream.write((readerId + "\n").getBytes(StandardCharsets.US_ASCII))
          }
        }
      else Async[F].unit
    }.handleError(_ => ())

  private def register[F[_]: Async](readerId: String, transactor: Transactor[F]): F[Boolean] =
    val schema = SeriesAnalysisArtifactContract.ArtifactSchemaVersion
    val contract = SeriesAnalysisArtifactContract.ValidationContractId
    val schemas = io.circe.Json.arr(io.circe.Json.fromInt(schema)).noSpaces
    val contracts = io.circe.Json.arr(io.circe.Json.fromString(contract)).noSpaces
    // Take the registry's row-exclusive lock before the singleton, as promotion does. A
    // candidate can attest before promotion, but cannot serve until its DB contract is active.
    (sql"""
      INSERT INTO series_analysis_reader_capabilities (
        reader_id, artifact_schema_versions, validation_contract_ids, draining, started_at, heartbeat_at
      ) VALUES ($readerId, CAST($schemas AS jsonb), CAST($contracts AS jsonb), false, clock_timestamp(), clock_timestamp())
      ON CONFLICT (reader_id) DO UPDATE SET artifact_schema_versions = EXCLUDED.artifact_schema_versions,
        validation_contract_ids = EXCLUDED.validation_contract_ids, heartbeat_at = clock_timestamp(), draining = false
    """.update.run *>
      sql"""
      SELECT artifact_schema_version = $schema AND validation_contract_id IS NOT DISTINCT FROM $contract
      FROM series_analysis_release_state WHERE singleton_key = 'current' FOR SHARE
    """.query[Boolean].unique).transact(transactor)

  private def markDraining[F[_]: Async](readerId: String, transactor: Transactor[F]): F[Unit] =
    sql"""
    UPDATE series_analysis_reader_capabilities SET draining = true, heartbeat_at = clock_timestamp()
    WHERE reader_id = $readerId
  """.update.run.void.transact(transactor)
