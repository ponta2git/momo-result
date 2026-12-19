import { describe, expect, it, vi } from "vitest";

import { getAuthMe } from "@/shared/api/auth";
import { apiDownload, apiRequest, resolveDevUser } from "@/shared/api/client";
import { makeSession, setDevUser } from "@/test/auth";
import { installFetchMock } from "@/test/doubles/dom";
import type { FetchMock } from "@/test/doubles/dom";

function headersAt(fetchMock: FetchMock, index = 0) {
  const init = fetchMock.mock.calls[index]?.[1];
  if (!init) throw new Error(`Missing request options for call ${index + 1}`);
  return new Headers(init.headers);
}

describe("apiRequest", () => {
  it("treats blocked dev-user storage as absent", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    expect(resolveDevUser()).toBeUndefined();
  });

  it("adds dev auth and csrf headers only when appropriate", async () => {
    setDevUser();
    const fetchMock = installFetchMock(async () => Response.json({ ok: true }));

    await apiRequest("/api/example");
    await apiRequest("/api/example", { method: "POST", body: { ok: true } });

    const getHeaders = headersAt(fetchMock);
    const postHeaders = headersAt(fetchMock, 1);

    expect(getHeaders.get("X-Momo-Account-Id")).toBe("account_ponta");
    expect(getHeaders.has("X-CSRF-Token")).toBe(false);
    expect(postHeaders.get("X-Momo-Account-Id")).toBe("account_ponta");
    expect(postHeaders.get("X-CSRF-Token")).toBe("dev");
    expect(postHeaders.get("Content-Type")).toBe("application/json");
  });

  it.each([
    { failure: "unauthorized", status: 401, code: "UNAUTHORIZED" },
    { failure: "forbidden", status: 403, code: "FORBIDDEN" },
    { failure: "offline", status: undefined, code: undefined },
  ])(
    "sends the session header until a refresh rejects the principal ($failure)",
    async ({ status, code }) => {
      const session = makeSession();
      const fetchMock = installFetchMock()
        .mockResolvedValueOnce(Response.json(session))
        .mockResolvedValueOnce(Response.json({ ok: true }));
      const mutation = { method: "POST", body: { ok: true } } as const;
      await getAuthMe();
      await apiRequest("/api/example", mutation);
      const before = headersAt(fetchMock, 1);
      expect(before.has("X-Momo-Account-Id")).toBe(false);
      expect(before.get("X-CSRF-Token") === session.csrfToken).toBe(true);

      if (status) {
        fetchMock.mockResolvedValueOnce(
          Response.json(
            {
              type: "about:blank",
              status,
              code,
              title: "Rejected",
              detail: "Authentication is required.",
            },
            { status },
          ),
        );
      } else {
        fetchMock.mockRejectedValueOnce(new Error("network down"));
      }
      await expect(getAuthMe()).rejects.toMatchObject(
        status ? { status, code } : { detail: "応答を受け取れませんでした。" },
      );
      fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
      await apiRequest("/api/example", mutation);
      const after = headersAt(fetchMock, 3);
      if (status) expect(after.has("X-CSRF-Token")).toBe(false);
      else expect(after.get("X-CSRF-Token") === session.csrfToken).toBe(true);
    },
  );

  it("rejects cross-origin API requests before attaching auth headers", async () => {
    setDevUser();
    const fetchMock = installFetchMock(async () => Response.json({ ok: true }));

    await expect(
      apiRequest("https://evil.example/api/example", { method: "POST", body: { ok: true } }),
    ).rejects.toMatchObject({
      detail: "応答を受け取れませんでした。",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { kind: "JSON", run: (signal: AbortSignal) => apiRequest("/api/example", { signal }) },
    {
      kind: "download",
      run: (signal: AbortSignal) => apiDownload("/api/exports/matches?format=csv", { signal }),
    },
  ])("preserves $kind cancellation instead of reporting a failure", async ({ run }) => {
    const cancellation = new DOMException("The operation was aborted.", "AbortError");
    const fetchMock = installFetchMock().mockRejectedValueOnce(cancellation);
    const controller = new AbortController();
    await expect(run(controller.signal)).rejects.toBe(cancellation);
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it("normalizes same-origin absolute API URLs to paths", async () => {
    const fetchMock = installFetchMock(async () => Response.json({ ok: true }));

    await apiRequest(`${window.location.origin}/api/example`);

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/example");
  });

  it("adds idempotency keys only when callers opt in", async () => {
    const fetchMock = installFetchMock(async () => Response.json({ ok: true }));

    await apiRequest("/api/held-events", { method: "POST", body: { ok: true } });
    await apiRequest("/api/matches", {
      method: "POST",
      body: { ok: true },
      idempotency: { key: "operation-key-1" },
    });
    await apiRequest("/api/uploads/images", { method: "POST", formData: new FormData() });
    await apiRequest("/api/auth/logout", { method: "POST" });

    expect(
      fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get("Idempotency-Key")),
    ).toEqual([null, "operation-key-1", null, null]);
  });

  it("preserves the request and caller's key on explicit retry without retrying a mutation automatically", async () => {
    const fetchMock = installFetchMock()
      .mockRejectedValueOnce(new TypeError("response lost"))
      .mockResolvedValueOnce(Response.json({ matchId: "match-1" }));
    const signal = new AbortController().signal;
    const options = {
      method: "POST",
      body: { matchNoInEvent: 1 },
      idempotency: { key: "submit-key-1" },
      signal,
    } as const;

    await expect(apiRequest("/api/matches", options)).rejects.toMatchObject({
      detail: "応答を受け取れませんでした。",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(apiRequest("/api/matches", options)).resolves.toEqual({ matchId: "match-1" });

    const calls = fetchMock.mock.calls;
    expect(calls).toHaveLength(2);
    for (const [path, init] of calls) {
      expect(path).toBe("/api/matches");
      expect(init).toMatchObject({
        method: "POST",
        body: '{"matchNoInEvent":1}',
        credentials: "include",
        signal,
      });
      expect(new Headers(init?.headers).get("Idempotency-Key")).toBe("submit-key-1");
    }
  });

  it("attaches an explicit idempotency key to multipart mutations without setting Content-Type", async () => {
    const fetchMock = installFetchMock(async () => Response.json({ ok: true }));

    await apiRequest("/api/uploads/images", {
      method: "POST",
      formData: new FormData(),
      idempotency: { key: "upload-key-1" },
    });

    const headers = headersAt(fetchMock);
    expect(headers.get("Idempotency-Key")).toBe("upload-key-1");
    expect(headers.has("Content-Type")).toBe(false);
  });

  it("downloads non-JSON files with dev auth and filename metadata", async () => {
    setDevUser();
    const fetchMock = installFetchMock(
      async () =>
        new Response("a,b\n", {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="momo-results-all.csv"',
          },
        }),
    );

    const result = await apiDownload("/api/exports/matches?format=csv");

    expect(fetchMock.mock.calls[0]?.[1]?.credentials).toBe("include");
    expect(headersAt(fetchMock).get("X-Momo-Account-Id")).toBe("account_ponta");
    expect(result.fileName).toBe("momo-results-all.csv");
    expect(result.contentType).toContain("text/csv");
    await expect(result.blob.text()).resolves.toBe("a,b\n");
  });

  it("prefers RFC 5987 filename metadata during file download", async () => {
    installFetchMock(
      async () =>
        new Response("a\tb\n", {
          headers: {
            "Content-Disposition":
              "attachment; filename=\"fallback.tsv\"; filename*=UTF-8''momo-%E7%B5%90%E6%9E%9C.tsv",
          },
        }),
    );

    const result = await apiDownload("/api/exports/matches?format=tsv");

    expect(result.fileName).toBe("momo-結果.tsv");
  });

  it("normalizes problem responses during file download", async () => {
    installFetchMock(async () =>
      Response.json(
        {
          type: "about:blank",
          title: "Validation Failed",
          status: 422,
          detail: "format must be one of: csv, tsv.",
          code: "VALIDATION_FAILED",
        },
        { status: 422 },
      ),
    );

    await expect(apiDownload("/api/exports/matches?format=x")).rejects.toMatchObject({
      status: 422,
      detail: "入力内容を確認してください。",
      code: "VALIDATION_FAILED",
    });
  });

  it("rejects protocol-relative download URLs", async () => {
    const fetchMock = installFetchMock(async () => new Response("ok"));

    await expect(apiDownload("//evil.example/api/export")).rejects.toMatchObject({
      detail: "応答を受け取れませんでした。",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
