package momo.api.testing

import java.io.ByteArrayInputStream

import cats.effect.{IO, Ref}

import momo.api.ports.storage.*

final class RecordingSourceImageObjectStorage private (
    ref: Ref[IO, RecordingSourceImageObjectStorage.State]
) extends SourceImageObjectStorage[IO]:
  import RecordingSourceImageObjectStorage.StoredObject

  override def put(
      key: SourceImageObjectKey,
      image: ImageUpload.Validated,
  ): IO[Either[SourceImageObjectFailure, SourceImageObjectMetadata]] = ref.modify { state =>
    val next = state.copy(putCount = state.putCount + 1, nextPutFailure = None)
    state.nextPutFailure match
      case Some(failure) => next -> Left(failure)
      case None =>
        image.metadataFor(key) match
          case Left(error) => next -> Left(error)
          case Right(expected) =>
            val metadata = expected.copy(etag = Some("etag-recording"))
            val bytes = scala.util.Using.resource(image.openStream())(_.readAllBytes())
            next.copy(objects = next.objects.updated(key, StoredObject(metadata, bytes))) ->
              Right(metadata)
  }

  override def head(
      key: SourceImageObjectKey
  ): IO[Either[SourceImageObjectFailure, SourceImageObjectMetadata]] = get(key)
    .map(_.map(_.metadata))

  override def get(
      key: SourceImageObjectKey
  ): IO[Either[SourceImageObjectFailure, SourceImageObject]] = ref.modify { state =>
    val next = state.copy(nextGetFailure = None)
    state.nextGetFailure match
      case Some(failure) => next -> Left(failure)
      case None => next -> state.objects.get(key).toRight(SourceImageObjectFailure.NotFound)
  }.map(_.flatMap(stored =>
    SourceImageObject.read(key, ByteArrayInputStream(stored.bytes), Some(stored.metadata))
  ))

  override def delete(
      key: SourceImageObjectKey
  ): IO[Either[SourceImageObjectFailure, Unit]] = ref.modify { state =>
    val next = state.copy(nextDeleteFailure = None)
    state.nextDeleteFailure match
      case Some(failure) => next -> Left(failure)
      case None => next.copy(objects = state.objects.removed(key)) -> Right(())
  }

  def failNextPut(failure: SourceImageObjectFailure): IO[Unit] = ref.update(
    _.copy(nextPutFailure = Some(failure))
  )

  def failNextGet(failure: SourceImageObjectFailure): IO[Unit] = ref.update(
    _.copy(nextGetFailure = Some(failure))
  )

  def failNextDelete(failure: SourceImageObjectFailure): IO[Unit] = ref.update(
    _.copy(nextDeleteFailure = Some(failure))
  )

  def putCount: IO[Int] = ref.get.map(_.putCount)

  def contains(key: SourceImageObjectKey): IO[Boolean] = ref.get.map(_.objects.contains(key))

  def tamper(rawKey: String, bytes: Array[Byte]): IO[Unit] = SourceImageObjectKey
    .fromString(rawKey).fold(
      message => IO.raiseError(new IllegalArgumentException(message)),
      key =>
        ref.update(state =>
          state.copy(objects = state.objects.updatedWith(key)(_.map(_.copy(bytes = bytes.clone()))))
        ),
    )

object RecordingSourceImageObjectStorage:
  private final case class StoredObject(metadata: SourceImageObjectMetadata, bytes: Array[Byte])

  private final case class State(
      objects: Map[SourceImageObjectKey, StoredObject],
      putCount: Int,
      nextPutFailure: Option[SourceImageObjectFailure],
      nextGetFailure: Option[SourceImageObjectFailure],
      nextDeleteFailure: Option[SourceImageObjectFailure],
  )

  def create: IO[RecordingSourceImageObjectStorage] = Ref.of[IO, State](State(
    objects = Map.empty,
    putCount = 0,
    nextPutFailure = None,
    nextGetFailure = None,
    nextDeleteFailure = None,
  )).map(new RecordingSourceImageObjectStorage(_))
