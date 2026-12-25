// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import {
  createIdempotencyKey,
  createIdempotencyKeyStore,
  runIdempotentMutation,
} from "@/shared/api/idempotency";

describe("idempotency key store", () => {
  it("identifies equivalent nested JSON without collapsing array positions", () => {
    const store = createIdempotencyKeyStore();
    const keyFor = (payload: unknown) => store.begin("ocrCapture.createUploadJob", payload).key;
    const first = keyFor({
      hints: { slots: [undefined, { kind: "revenue", omitted: undefined }], aliases: ["ぽんた"] },
      imageId: "image-1",
    });
    const slot = { kind: "revenue" };
    expect(
      keyFor({ imageId: "image-1", hints: { aliases: ["ぽんた"], slots: [null, slot] } }),
    ).toBe(first);
    expect(keyFor({ imageId: "image-1", hints: { aliases: ["ぽんた"], slots: [slot] } })).not.toBe(
      first,
    );
  });

  it("separates operations and payloads even while both are in flight", () => {
    const store = createIdempotencyKeyStore();
    const first = store.begin("matchWorkspace.confirmMatch", { a: 1 }).key;
    expect(store.begin("matchWorkspace.confirmMatch", { a: 2 }).key).not.toBe(first);
    expect(store.begin("matchWorkspace.updateMatch", { a: 1 }).key).not.toBe(first);
    expect(store.begin("matchWorkspace.confirmMatch", { a: 1 }).key).toBe(first);
  });

  it("keeps the key for an explicit retry and retires it only after success", async () => {
    const store = createIdempotencyKeyStore();
    const payload = { matchDraftId: "draft-1", slotKind: "total_assets" };
    let lostKey: string | undefined;
    const submit = () =>
      runIdempotentMutation(
        store,
        "ocrCapture.createUploadJob",
        payload,
        async ({ idempotencyKey }) => {
          if (!lostKey) {
            lostKey = idempotencyKey;
            throw new Error("job response was lost");
          }
          return idempotencyKey;
        },
      );

    await expect(submit()).rejects.toThrow("job response was lost");
    await expect(submit()).resolves.toBe(lostKey);
    await expect(submit()).resolves.not.toBe(lostKey);
  });

  it("resets an exact attempt, an operation, or the complete store", () => {
    const store = createIdempotencyKeyStore();
    const firstPayload = { matchDraftId: "draft-1" };
    const secondPayload = { matchDraftId: "draft-2" };
    const firstAttempt = store.begin("ocrCapture.createUploadJob", firstPayload);
    const first = firstAttempt.key;
    const second = store.begin("ocrCapture.createUploadJob", secondPayload).key;
    const unrelated = store.begin("matchWorkspace.confirmMatch", firstPayload).key;

    firstAttempt.reset();
    expect(store.begin("ocrCapture.createUploadJob", firstPayload).key).not.toBe(first);
    expect(store.begin("ocrCapture.createUploadJob", secondPayload).key).toBe(second);

    store.reset("ocrCapture.createUploadJob");
    expect(store.begin("ocrCapture.createUploadJob", secondPayload).key).not.toBe(second);
    expect(store.begin("matchWorkspace.confirmMatch", firstPayload).key).toBe(unrelated);

    store.reset();
    expect(store.begin("matchWorkspace.confirmMatch", firstPayload).key).not.toBe(unrelated);
  });

  it("creates RFC 4122 version 4 keys when randomUUID is unavailable", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(0xab);
        return bytes;
      },
    });

    expect(createIdempotencyKey()).toBe("abababab-abab-4bab-abab-abababababab");
  });

  it("retains a last-resort UUID path when Web Crypto is unavailable", () => {
    vi.stubGlobal("crypto", undefined);
    vi.spyOn(Math, "random").mockReturnValue(0);

    expect(createIdempotencyKey()).toBe("00000000-0000-4000-8000-000000000000");
  });
});
