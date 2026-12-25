package momo.api.http

import munit.FunSuite
import org.http4s.Method

final class HttpMethodPredicatesSpec extends FunSuite:
  test("http4s admission and Tapir authorization classify the same write methods"):
    List(
      Method.POST -> true,
      Method.PUT -> true,
      Method.PATCH -> true,
      Method.DELETE -> true,
      Method.GET -> false,
      Method.HEAD -> false,
      Method.OPTIONS -> false,
    ).foreach { (method, mutating) =>
      assertEquals(HttpMethodPredicates.isMutating(method), mutating, method.name)
      assertEquals(HttpMethodPredicates.isMutating(method.name), mutating, method.name)
    }
