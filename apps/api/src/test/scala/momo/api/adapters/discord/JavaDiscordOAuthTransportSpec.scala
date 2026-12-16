package momo.api.adapters.discord

import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.net.{Authenticator, CookieHandler, InetSocketAddress, ProxySelector, URI, URLDecoder}
import java.nio.charset.StandardCharsets
import java.util.Optional
import java.util.concurrent.{
  CompletableFuture,
  ConcurrentLinkedQueue,
  CountDownLatch,
  Executor,
  TimeUnit
}
import javax.net.ssl.{SSLContext, SSLParameters}

import scala.concurrent.duration.DurationInt
import scala.jdk.CollectionConverters.*

import cats.effect.{IO, Resource}
import com.sun.net.httpserver.HttpServer

import momo.api.MomoCatsEffectSuite
import momo.api.auth.DiscordUser
import momo.api.errors.AppError

/** The production adapter and JDK transport exchange bytes with an owned loopback provider. */
final class JavaDiscordOAuthTransportSpec extends MomoCatsEffectSuite:
  private val config = JavaDiscordOAuthClient.Config(
    "fixture-client",
    "fixture-secret",
    "http://127.0.0.1/callback",
    "identify",
  )
  private val exchanged = 200 -> """{"access_token":"fixture-access-token"}"""
  private val user = 200 -> """{"id":"123456789012345678"}"""
  private val unavailable = AppError.DependencyFailed("Discord OAuth provider request failed.")

  private final case class Received(
      method: String,
      path: String,
      contentType: String,
      authorization: String,
      body: String,
  )

  test("OAuth token exchange and user lookup cross a real local HTTP boundary") {
    provider(exchanged, user).use { case (client, received) =>
      client.fetchUser("fixture code+with&symbols").map { result =>
        assertEquals(result, Right(DiscordUser("123456789012345678")))
        val requests = received.iterator().asScala.toList
        assertEquals(
          requests.map(r => r.method -> r.path),
          List(
            "POST" -> "/api/oauth2/token",
            "GET" -> "/api/users/@me",
          )
        )
        val token = requests.headOption.getOrElse(fail("missing token request"))
        assertEquals(token.contentType, "application/x-www-form-urlencoded")
        val fields = token.body.split("&").toList.map { field =>
          field.split("=", 2).toList match
            case key :: value :: Nil =>
              URLDecoder.decode(key, StandardCharsets.UTF_8) ->
                URLDecoder.decode(value, StandardCharsets.UTF_8)
            case _ => fail("invalid token form")
        }.toMap
        assertEquals(
          fields,
          Map(
            "client_id" -> "fixture-client",
            "client_secret" -> "fixture-secret",
            "grant_type" -> "authorization_code",
            "code" -> "fixture code+with&symbols",
            "redirect_uri" -> "http://127.0.0.1/callback",
          )
        )
        assertEquals(requests.map(_.authorization), List("", "Bearer fixture-access-token"))
      }
    }
  }

  List(
    ("rejected code", 400 -> "{}", AppError.Forbidden("Discord OAuth token exchange failed.")),
    ("rate limit", 429 -> "{}", unavailable),
    ("provider outage", 503 -> "{}", unavailable),
    (
      "oversized response",
      200 -> s"""{"access_token":"${"a" * JavaDiscordOAuthClient.MaxResponseBytes.toInt}"}""",
      unavailable
    ),
  ).foreach { case (label, response, expected) =>
    test(s"OAuth exchange stops before user lookup on $label") {
      provider(response, user).use { case (client, received) =>
        client.fetchUser("fixture-code").map { result =>
          assertEquals(result, Left(expected))
          assertEquals(received.iterator().asScala.toList.map(_.path), List("/api/oauth2/token"))
        }
      }
    }
  }

  List(
    ("forbidden user", 401, AppError.Forbidden("Discord user lookup failed.")),
    ("rate limit", 429, unavailable),
    ("invalid user response", 200, AppError.DependencyFailed("Discord user response is invalid.")),
  ).foreach { case (label, status, expected) =>
    test(s"OAuth user lookup reports $label") {
      provider(exchanged, status -> "{}").use { case (client, received) =>
        client.fetchUser("fixture-code").map { result =>
          assertEquals(result, Left(expected))
          assertEquals(
            received.iterator().asScala.map(_.path).toList,
            List("/api/oauth2/token", "/api/users/@me")
          )
        }
      }
    }
  }

  test("a failed provider request reports a dependency failure"):
    val client =
      JavaDiscordOAuthClient[IO](config, FailedSend(() => new java.io.IOException("offline")))
    client.fetchUser("code").map(result => assertEquals(result, Left(unavailable)))

  test("cancelling the request interrupts a blocked HttpClient.send"):
    val entered = CountDownLatch(1)
    val interrupted = CountDownLatch(1)
    val http = FailedSend { () =>
      entered.countDown()
      try
        val _ = CountDownLatch(1).await(10L, TimeUnit.SECONDS)
        new AssertionError("send was not interrupted")
      catch
        case error: InterruptedException =>
          interrupted.countDown()
          error
    }
    val client = JavaDiscordOAuthClient[IO](config, http)
    client.fetchUser("code").background.use { _ =>
      IO.interruptible(entered.await()).timeout(5.seconds)
    } *> IO(assertEquals(interrupted.getCount, 0L))

  private def provider(exchangeResponse: (Int, String), userResponse: (Int, String))
      : Resource[IO, (JavaDiscordOAuthClient[IO], ConcurrentLinkedQueue[Received])] =
    val received = ConcurrentLinkedQueue[Received]()
    for
      server <- Resource.make(IO.blocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val _ = server.createContext(
          "/",
          exchange => {
            try
              val path = exchange.getRequestURI.getPath
              val _ = received.add(Received(
                exchange.getRequestMethod,
                path,
                Option(exchange.getRequestHeaders.getFirst("Content-Type")).getOrElse(""),
                Option(exchange.getRequestHeaders.getFirst("Authorization")).getOrElse(""),
                String(exchange.getRequestBody.readNBytes(4096), StandardCharsets.UTF_8),
              ))
              val (code, text) = path match
                case "/api/oauth2/token" => exchangeResponse
                case "/api/users/@me" => userResponse
                case _ => 404 -> "{}"
              val bytes = text.getBytes(StandardCharsets.UTF_8)
              exchange.getResponseHeaders.add("Content-Type", "application/json")
              exchange.sendResponseHeaders(code, bytes.length.toLong)
              exchange.getResponseBody.write(bytes)
            finally exchange.close()
          }
        )
        server.start()
        server
      })(server => IO.blocking(server.stop(0)))
      transport <- Resource.fromAutoCloseable(IO.blocking(HttpClient.newHttpClient()))
    yield
      val base = URI.create(s"http://127.0.0.1:${server.getAddress.getPort.toString}")
      (JavaDiscordOAuthClient[IO](config, LoopbackTransport(transport, base)), received)

  /** Test-only route rewrite; every actual network request is constrained to this stub. */
  private final case class LoopbackTransport(delegate: HttpClient, base: URI) extends HttpClient:
    private def local(request: HttpRequest): HttpRequest =
      require(request.uri().getScheme == "https" && request.uri().getAuthority == "discord.com")
      HttpRequest.newBuilder(request, (_, _) => true)
        .uri(base.resolve(request.uri().getRawPath)).build()
    override def cookieHandler(): Optional[CookieHandler] = delegate.cookieHandler()
    override def connectTimeout(): Optional[java.time.Duration] = delegate.connectTimeout()
    override def followRedirects(): HttpClient.Redirect = delegate.followRedirects()
    override def proxy(): Optional[ProxySelector] = delegate.proxy()
    override def sslContext(): SSLContext = delegate.sslContext()
    override def sslParameters(): SSLParameters = delegate.sslParameters()
    override def authenticator(): Optional[Authenticator] = delegate.authenticator()
    override def version(): HttpClient.Version = delegate.version()
    override def executor(): Optional[Executor] = delegate.executor()
    override def send[T](
        request: HttpRequest,
        handler: HttpResponse.BodyHandler[T]
    ): HttpResponse[T] =
      delegate.send(local(request), handler)
    override def sendAsync[T](request: HttpRequest, handler: HttpResponse.BodyHandler[T])
        : CompletableFuture[HttpResponse[T]] = delegate.sendAsync(local(request), handler)
    override def sendAsync[T](
        request: HttpRequest,
        handler: HttpResponse.BodyHandler[T],
        push: HttpResponse.PushPromiseHandler[T],
    ): CompletableFuture[HttpResponse[T]] = delegate.sendAsync(local(request), handler, push)

  // Only failures at the synchronous send boundary need a transport double.
  private final case class FailedSend(error: () => Throwable) extends HttpClient:
    override def cookieHandler(): Optional[CookieHandler] = Optional.empty()
    override def connectTimeout(): Optional[java.time.Duration] = Optional.empty()
    override def followRedirects(): HttpClient.Redirect = HttpClient.Redirect.NEVER
    override def proxy(): Optional[ProxySelector] = Optional.empty()
    override def sslContext(): SSLContext = SSLContext.getDefault
    override def sslParameters(): SSLParameters = SSLParameters()
    override def authenticator(): Optional[Authenticator] = Optional.empty()
    override def version(): HttpClient.Version = HttpClient.Version.HTTP_1_1
    override def executor(): Optional[Executor] = Optional.empty()
    override def send[T](
        request: HttpRequest,
        responseBodyHandler: HttpResponse.BodyHandler[T],
    ): HttpResponse[T] = Optional.empty[HttpResponse[T]].orElseThrow(() => error())
    override def sendAsync[T](
        request: HttpRequest,
        responseBodyHandler: HttpResponse.BodyHandler[T],
    ): CompletableFuture[HttpResponse[T]] =
      CompletableFuture.failedFuture(new UnsupportedOperationException("unexpected async send"))
    override def sendAsync[T](
        request: HttpRequest,
        responseBodyHandler: HttpResponse.BodyHandler[T],
        pushPromiseHandler: HttpResponse.PushPromiseHandler[T],
    ): CompletableFuture[HttpResponse[T]] =
      CompletableFuture.failedFuture(new UnsupportedOperationException("unexpected async send"))
