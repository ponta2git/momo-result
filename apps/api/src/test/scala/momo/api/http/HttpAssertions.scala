package momo.api.http

import cats.effect.IO
import io.circe.{Decoder, Json}
import munit.Assertions.*
import org.http4s.circe.*
import org.http4s.{EntityDecoder, HttpApp, Request, Response, Status}
import org.typelevel.ci.CIString

object HttpAssertions:
  extension (app: HttpApp[IO])
    def expectStatus(request: Request[IO], expected: Status)(using munit.Location): IO[Unit] =
      app.run(request).flatMap(response =>
        response.body.compile.drain.map(_ =>
          assertEquals(response.status, expected, s"${request.method} ${request.uri.path}")
        )
      )

    def expectOk[A](request: Request[IO])(using EntityDecoder[IO, A], munit.Location): IO[A] =
      app.expectResponse[A](request, Status.Ok)

    def expectResponse[A](
        request: Request[IO],
        expected: Status
    )(using EntityDecoder[IO, A], munit.Location): IO[A] =
      app.run(request).flatMap { response =>
        if response.status.code == expected.code then response.as[A]
        else
          response.body.compile.drain.map(_ =>
            fail(s"expected HTTP ${expected.code}, got ${response.status.code}")
          )
      }

  def assertProblem(
      response: Response[IO],
      expectedStatus: Status,
      expectedCode: String,
  )(using munit.Location): IO[Unit] = response.as[Json].map { body =>
    assertEquals(response.status, expectedStatus)
    assertEquals(
      body.asObject.map(_.keys.toSet),
      Some(Set("type", "title", "status", "detail", "code"))
    )
    assertEquals(jsonField[Int](body, "status"), expectedStatus.code)
    assertEquals(jsonField[String](body, "code"), expectedCode)
    // Never include a possibly private response detail in a failed assertion's diff.
    if jsonField[String](body, "detail") != expectedPublicDetail(expectedCode) then
      fail(s"unexpected public detail for problem code $expectedCode")
  }

  private def expectedPublicDetail(code: String)(using munit.Location): String = code match
    case "BAD_REQUEST" | "VALIDATION_FAILED" => "入力内容を確認してください。"
    case "UNAUTHORIZED" => "ログインが必要です。再度ログインしてください。"
    case "FORBIDDEN" => "この操作を行う権限がありません。"
    case "NOT_FOUND" => "指定されたデータが見つかりませんでした。"
    case "UNSUPPORTED_MEDIA_TYPE" =>
      "対応していないファイル形式です。PNG、JPEG、WebPの画像を選択してください。"
    case "PAYLOAD_TOO_LARGE" => "送信内容が大きすぎます。入力内容を減らしてください。"
    case "CONFLICT" =>
      "保存済みの状態が変わっています。内容を確認して、もう一度実行してください。"
    case "LAST_ENABLED_ADMIN_REQUIRED" => "ログイン可能な管理者を1人以上残してください。"
    case "MATCH_NOTE_VERSION_CONFLICT" =>
      "試合メモが別の利用者に更新されました。最新の内容を確認してください。"
    case "NOTIFICATION_SETTINGS_VERSION_CONFLICT" =>
      "通知設定が更新されています。現在の設定を読み込んで確認してください。"
    case "IDEMPOTENCY_IN_PROGRESS" =>
      "同じ操作を処理中です。少し待ってから、同じ内容で再実行してください。"
    case "IDEMPOTENCY_PAYLOAD_MISMATCH" =>
      "送信内容が変わっています。現在の内容で再実行してください。"
    case "TOO_MANY_REQUESTS" =>
      "操作が集中しています。少し待ってから、もう一度実行してください。"
    case "SERVICE_UNAVAILABLE" | "DEPENDENCY_FAILED" =>
      "現在処理を完了できません。少し待ってから、もう一度実行してください。"
    case "ANALYSIS_ARTIFACT_EXPIRED" =>
      "この分析結果は利用できなくなりました。最新の結果を読み込んでください。"
    case "ANALYSIS_SCOPE_NOT_FOUND" => "指定された分析対象が見つかりませんでした。"
    case "ANALYSIS_SCOPE_NOT_IN_ARTIFACT" =>
      "指定された条件の分析結果は、現在の結果に含まれていません。"
    case "ANALYSIS_READ_BUSY" =>
      "分析結果を読み込めません。少し待ってから、もう一度実行してください。"
    case "ANALYSIS_STATE_UNAVAILABLE" =>
      "分析状態を読み込めません。少し待ってから、もう一度実行してください。"
    case "ANALYSIS_NO_ELIGIBLE_TITLES" => "分析できる作品がありません。"
    case "INTERNAL_ERROR" => "予期しないエラーが発生しました。もう一度お試しください。"
    case other => fail(s"missing public detail assertion for problem code: $other")

  def jsonField[A: Decoder](body: Json, field: String)(using munit.Location): A =
    body.hcursor.get[A](field).fold(
      error => fail(s"expected JSON field '$field': ${error.getMessage}"),
      identity,
    )

  def optionalHeaderValue(response: Response[IO], name: CIString): Option[String] = response.headers
    .get(name).map(_.head.value)

  def headerValue(response: Response[IO], name: CIString)(using munit.Location): String =
    optionalHeaderValue(response, name)
      .getOrElse(fail(s"expected header '${name.toString}' on response status=${response.status}"))
