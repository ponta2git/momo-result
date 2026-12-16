package momo.api.testing

import munit.Assertions.*

import momo.api.errors.{AppError, AppException}

object AppErrorAssertions:
  def assertRight[A](result: Either[AppError, A])(using munit.Location): A = result match
    case Right(value) => value
    case Left(error) => fail(s"expected success, got ${error.code}: ${error.detail}")

  def assertValidationFailed(result: Either[AppError, ?], fragment: String)(using
      munit.Location): Unit =
    result match
      case Left(AppError.ValidationFailed(detail)) =>
        assert(detail.contains(fragment), s"'$detail' should mention '$fragment'")
      case Left(error) => fail(s"expected ValidationFailed, got ${error.code}")
      case Right(_) => fail(s"expected ValidationFailed mentioning $fragment, got success")

  def assertAppError(
      result: Either[AppError, ?],
      expectedCode: String,
      detailContains: String,
  )(using munit.Location): Unit = result match
    case Left(error) => assertError(error, expectedCode, detailContains)
    case Right(_) => fail(s"expected $expectedCode, got success")

  def assertAppException(
      result: Either[Throwable, ?],
      expectedCode: String,
      detailContains: String,
  )(using munit.Location): Unit = result match
    case Left(error: AppException) => assertError(error.error, expectedCode, detailContains)
    case Left(error) => fail(s"expected AppException($expectedCode), got ${error.getClass.getName}")
    case Right(_) => fail(s"expected AppException($expectedCode), got success")

  private def assertError(error: AppError, expectedCode: String, detailContains: String)(using
      munit.Location): Unit =
    assertEquals(error.code, expectedCode)
    assert(
      error.detail.contains(detailContains),
      s"expected '$detailContains' in '${error.detail}'"
    )
