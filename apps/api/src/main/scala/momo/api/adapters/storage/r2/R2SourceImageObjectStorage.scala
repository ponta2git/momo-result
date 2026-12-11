package momo.api.adapters.storage.r2

import java.io.InputStream
import java.util.concurrent.atomic.{AtomicBoolean, AtomicReference}
import java.util.{Base64, HexFormat}

import scala.jdk.CollectionConverters.*

import cats.effect.{Async, Resource}
import cats.syntax.all.*
import software.amazon.awssdk.auth.credentials.{AwsBasicCredentials, StaticCredentialsProvider}
import software.amazon.awssdk.core.checksums.{
  RequestChecksumCalculation,
  ResponseChecksumValidation
}
import software.amazon.awssdk.core.sync.RequestBody
import software.amazon.awssdk.http.apache5.Apache5HttpClient
import software.amazon.awssdk.http.{ExecutableHttpRequest, HttpExecuteRequest, SdkHttpClient}
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.retries.DefaultRetryStrategy
import software.amazon.awssdk.services.s3.S3Client
import software.amazon.awssdk.services.s3.model.*
import software.amazon.awssdk.utils.AttributeMap

import momo.api.ports.storage.{
  ImageUpload,
  ImageValidation,
  Sha256Hex,
  SourceImageObject,
  SourceImageObjectFailure,
  SourceImageObjectKey,
  SourceImageObjectMetadata,
  SourceImageObjectStorage
}

final class R2SourceImageObjectStorage[F[_]: Async] private[r2] (
    client: S3Client,
    bucket: String,
) extends SourceImageObjectStorage[F]:
  import R2SourceImageObjectStorage.*

  override def put(
      key: SourceImageObjectKey,
      image: ImageUpload.Validated,
  ): F[Either[SourceImageObjectFailure, SourceImageObjectMetadata]] = Async[F].defer {
    image.metadataFor(key) match
      case Left(failure) => Async[F].pure(Left(failure))
      case Right(expected) => Async[F].blocking {
          val checksumBase64 =
            Base64.getEncoder.encodeToString(HexFormat.of().parseHex(expected.sha256.value))
          val request = PutObjectRequest.builder().bucket(bucket).key(key.value)
            .contentType(expected.mediaType).contentLength(expected.sizeBytes).ifNoneMatch("*")
            .checksumSHA256(checksumBase64).metadata(Map(Sha256MetadataKey ->
              expected.sha256.value).asJava)
            .build()
          val body = RequestBody.fromContentProvider(
            () => image.openStream(),
            expected.sizeBytes,
            expected.mediaType
          )
          val response = client.putObject(request, body)
          Either.cond(
            Option(response.checksumSHA256()).forall(_ == checksumBase64),
            expected.copy(etag = Option(response.eTag())),
            SourceImageObjectFailure.IntegrityViolation,
          )
        }.recoverWith {
          // A response can be lost after a successful PUT. Reconcile the actual object on
          // replay or a concurrent create; never replace another payload at an immutable key.
          case error: S3Exception if error.statusCode() == 412 || error.statusCode() == 409 =>
            get(key).map(_.flatMap { existing =>
              val metadata = existing.metadata
              Either.cond(
                metadata == expected.copy(etag = metadata.etag),
                metadata,
                SourceImageObjectFailure.IntegrityViolation,
              )
            })
        }.handleError(error => Left(failureFor(error)))
  }

  override def head(
      key: SourceImageObjectKey
  ): F[Either[SourceImageObjectFailure, SourceImageObjectMetadata]] = run {
    val response =
      client.headObject(HeadObjectRequest.builder().bucket(bucket).key(key.value).build())
    metadata(
      key,
      response.contentType(),
      response.contentLength(),
      response.metadata(),
      response.eTag(),
    )
  }

  override def get(
      key: SourceImageObjectKey
  ): F[Either[SourceImageObjectFailure, SourceImageObject]] = Async[F].defer {
    val cancellation = new GetCancellation
    Async[F].cancelable(
      run {
        ScopedValue.where(ActiveGet, cancellation).call { () =>
          val response =
            client.getObject(GetObjectRequest.builder().bucket(bucket).key(key.value).build())
          try
            val result = readAndValidate(key, response.response(), response)
            // Closing an unread Apache response drains it to reuse the connection. Reject invalid
            // lengths or metadata immediately, even when the provider is still sending the body.
            if result.isLeft then response.abort()
            result
          finally response.close()
        }
      },
      Async[F].blocking(cancellation.cancel())
    )
  }

  override def delete(
      key: SourceImageObjectKey
  ): F[Either[SourceImageObjectFailure, Unit]] = run {
    val _ = client.deleteObject(DeleteObjectRequest.builder().bucket(bucket).key(key.value).build())
    Right(())
  }.map {
    case Left(SourceImageObjectFailure.NotFound) => Right(())
    case result => result
  }

  private def run[A](operation: => Either[SourceImageObjectFailure, A]): F[Either[
    SourceImageObjectFailure,
    A,
  ]] = Async[F].blocking(operation).handleError(error => Left(failureFor(error)))

object R2SourceImageObjectStorage:
  private val Sha256MetadataKey = "momo-sha256"
  private val AllowedMediaTypes = Set("image/png", "image/jpeg", "image/webp")
  private val ActiveGet = ScopedValue.newInstance[GetCancellation]()

  // One GET can have multiple SDK attempts. Aborting the current request releases both a header
  // wait and a partially consumed response; a cancellation between attempts prevents the next one.
  private final class GetCancellation:
    private val canceled = new AtomicBoolean()
    private val active = new AtomicReference[ExecutableHttpRequest]()

    def attach(call: ExecutableHttpRequest): Unit =
      active.set(call)
      if canceled.get() then call.abort()

    def cancel(): Unit =
      canceled.set(true)
      Option(active.get()).foreach(_.abort())

  private final class HttpClientBuilder(config: R2SourceImageObjectStorageConfig)
      extends SdkHttpClient.Builder[HttpClientBuilder]:
    override def buildWithDefaults(defaults: AttributeMap): SdkHttpClient =
      val underlying =
        Apache5HttpClient.builder().connectionTimeout(config.apiCallAttemptTimeout)
          .socketTimeout(config.apiCallAttemptTimeout).buildWithDefaults(defaults)
      new SdkHttpClient:
        override def prepareRequest(request: HttpExecuteRequest): ExecutableHttpRequest =
          val call = underlying.prepareRequest(request)
          if ActiveGet.isBound then ActiveGet.get().attach(call)
          call
        override def clientName(): String = underlying.clientName()
        override def close(): Unit = underlying.close()

  def resource[F[_]: Async](
      config: R2SourceImageObjectStorageConfig
  ): Resource[F, R2SourceImageObjectStorage[F]] = Resource
    .make(Async[F].blocking(buildClient(config)))(client => Async[F].blocking(client.close()))
    .map(client => R2SourceImageObjectStorage(client, config.bucket))

  private[r2] def fromClient[F[_]: Async](
      client: S3Client,
      bucket: String,
  ): R2SourceImageObjectStorage[F] = R2SourceImageObjectStorage(client, bucket)

  private def buildClient(config: R2SourceImageObjectStorageConfig): S3Client =
    val credentials = AwsBasicCredentials.create(
      config.credentials.accessKeyId,
      config.credentials.secretAccessKey,
    )
    val retryStrategy = DefaultRetryStrategy.standardStrategyBuilder()
      .maxAttempts(config.maxAttempts).build()

    S3Client.builder().endpointOverride(config.endpoint).region(Region.of(config.region))
      .credentialsProvider(StaticCredentialsProvider.create(credentials))
      .httpClientBuilder(new HttpClientBuilder(config))
      .overrideConfiguration { builder =>
        val _ = builder.apiCallTimeout(config.apiCallTimeout)
          .apiCallAttemptTimeout(config.apiCallAttemptTimeout).retryStrategy(retryStrategy)
        ()
      }
      .requestChecksumCalculation(RequestChecksumCalculation.WHEN_SUPPORTED)
      .responseChecksumValidation(ResponseChecksumValidation.WHEN_SUPPORTED).forcePathStyle(true)
      .build()

  private def metadata(
      key: SourceImageObjectKey,
      rawMediaType: String,
      sizeBytes: Long,
      rawMetadata: java.util.Map[String, String],
      rawEtag: String,
  ): Either[SourceImageObjectFailure, SourceImageObjectMetadata] =
    val mediaType = Option(rawMediaType).map(ImageValidation.normalizeMediaType)
    val sha256 = Option(rawMetadata).flatMap(metadata =>
      Option(metadata.get(Sha256MetadataKey)).flatMap(Sha256Hex.fromString(_).toOption)
    )
    (mediaType, sha256) match
      case (Some(validMediaType), Some(validSha256))
          if AllowedMediaTypes.contains(validMediaType) && sizeBytes > 0L &&
            sizeBytes <= ImageValidation.MaxBytes.toLong =>
        Right(SourceImageObjectMetadata(
          key,
          validMediaType,
          sizeBytes,
          validSha256,
          Option(rawEtag),
        ))
      case _ => Left(SourceImageObjectFailure.IntegrityViolation)

  private def readAndValidate(
      key: SourceImageObjectKey,
      response: GetObjectResponse,
      input: InputStream,
  ): Either[SourceImageObjectFailure, SourceImageObject] = metadata(
    key,
    response.contentType(),
    response.contentLength(),
    response.metadata(),
    response.eTag(),
  ).flatMap(objectMetadata => SourceImageObject.read(key, input, Some(objectMetadata)))

  private def failureFor(error: Throwable): SourceImageObjectFailure = error match
    case _: NoSuchKeyException => SourceImageObjectFailure.NotFound
    case serviceError: S3Exception if serviceError.statusCode() == 404 =>
      SourceImageObjectFailure.NotFound
    case serviceError: S3Exception
        if serviceError.statusCode() == 401 || serviceError.statusCode() == 403 =>
      SourceImageObjectFailure.AccessDenied
    case _ => SourceImageObjectFailure.Unavailable
