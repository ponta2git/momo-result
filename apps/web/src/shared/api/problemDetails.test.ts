// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  formatApiError,
  normalizeApiErrorResponse,
  normalizeUnknownApiError,
} from "@/shared/api/problemDetails";

describe("problemDetails", () => {
  it("retains raw ProblemDetails for branching without exposing its English detail", async () => {
    const error = await normalizeApiErrorResponse(
      Response.json(
        {
          type: "about:blank",
          title: "Forbidden",
          status: 403,
          detail: "not allowed",
          code: "FORBIDDEN",
        },
        { status: 403 },
      ),
    );

    expect(error).toMatchObject({
      status: 403,
      title: "操作を完了できませんでした",
      detail: "この操作を行う権限がありません。",
      code: "FORBIDDEN",
      problem: { detail: "not allowed" },
    });
    expect(error.detail).not.toContain("not allowed");
  });

  it("normalizes text/plain errors", async () => {
    const error = await normalizeApiErrorResponse(
      new Response("Invalid value for: body", {
        status: 400,
        headers: { "content-type": "text/plain" },
      }),
    );

    expect(error).toMatchObject({
      status: 400,
      title: "通信に失敗しました",
      detail: "応答を受け取れませんでした。",
    });
  });

  it("normalizes network failures", () => {
    expect(normalizeUnknownApiError(new Error("fetch failed"))).toMatchObject({
      title: "通信に失敗しました",
      detail: "応答を受け取れませんでした。",
    });
  });

  it.each([
    {
      code: "CONFLICT",
      detail: "Idempotency-Key is already processing. Retry later.",
      category: "idempotency_in_progress",
    },
    {
      code: "CONFLICT",
      detail: "Idempotency-Key was reused with a different request payload.",
      category: "idempotency_payload_mismatch",
    },
    { code: "IDEMPOTENCY_IN_PROGRESS", detail: "pending", category: "idempotency_in_progress" },
    {
      code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
      detail: "changed",
      category: "idempotency_payload_mismatch",
    },
  ])("explains $category for $code", async ({ code, detail, category }) => {
    const error = await normalizeApiErrorResponse(
      Response.json(
        { type: "about:blank", title: "Conflict", status: 409, code, detail },
        { status: 409 },
      ),
    );

    expect(error.category).toBe(category);
    expect(formatApiError(error, "fallback")).toMatch(
      category === "idempotency_in_progress"
        ? /処理中.*同じ内容で再実行/u
        : /送信内容が変わっています.*現在の内容で再実行/u,
    );
  });

  it("formats payload-too-large as a validation message", async () => {
    const error = await normalizeApiErrorResponse(
      Response.json(
        {
          type: "about:blank",
          title: "Payload Too Large",
          status: 413,
          detail: "Request body is too large.",
          code: "PAYLOAD_TOO_LARGE",
        },
        { status: 413 },
      ),
    );

    expect(formatApiError(error, "fallback")).toBe(
      "送信内容が大きすぎます。入力を減らすか、画像アップロードを使ってください。",
    );
  });
});
