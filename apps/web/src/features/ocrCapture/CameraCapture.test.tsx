import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CameraCapture } from "@/features/ocrCapture/CameraCapture";
import { createDeferred } from "@/test/deferred";
import {
  createMockMediaStream,
  installGetUserMediaMock,
  installCameraSpies,
} from "@/test/doubles/dom";
import type { GetUserMediaController } from "@/test/doubles/dom";

function renderCamera() {
  const props = { slotLabel: "総資産", onSelect: vi.fn(), onValidationError: vi.fn() };
  const view = render(<CameraCapture {...props} />, { reactStrictMode: true });
  return {
    ...props,
    unmount: view.unmount,
    setDisabled: (disabled: boolean) =>
      view.rerender(<CameraCapture {...props} disabled={disabled} />),
  };
}

describe("CameraCapture", () => {
  let getUserMedia: GetUserMediaController | undefined;
  let camera: ReturnType<typeof installCameraSpies>;

  beforeEach(() => {
    camera = installCameraSpies();
  });

  afterEach(() => {
    getUserMedia?.restore();
    getUserMedia = undefined;
  });

  function deferCaptures() {
    const pending: BlobCallback[] = [];
    camera.toBlob.mockImplementation((callback) => {
      pending.push(callback);
    });
    return async (contents: string) => {
      const complete = pending.shift();
      if (!complete) throw new Error("No capture is awaiting image encoding");
      await act(async () => complete(new Blob([contents], { type: "image/png" })));
    };
  }

  it("captures a file only while the camera is active and releases the stream on stop", async () => {
    const user = userEvent.setup();
    const { stream, track } = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(stream));

    const { onSelect, onValidationError } = renderCamera();

    const captureButton = screen.getByRole("button", { name: "静止画を撮影" });
    expect(captureButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "停止" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));

    expect(screen.getByRole("button", { name: "カメラ使用中" })).toBeDisabled();
    expect(captureButton).toBeEnabled();
    expect(screen.getByRole("button", { name: "停止" })).toBeEnabled();

    expect(getUserMedia.getUserMedia).toHaveBeenCalledExactlyOnceWith({
      video: true,
      audio: false,
    });
    await user.click(captureButton);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.any(File), "camera");
    expect(onValidationError).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "停止" }));

    expect(track.stop).toHaveBeenCalledOnce();
    expect(camera.pause).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "停止" })).toBeDisabled();
  });

  it("rejects capture when the video is not yet ready", async () => {
    const user = userEvent.setup();
    const { stream } = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(stream));

    const { onSelect, onValidationError } = renderCamera();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    camera.setReady(false);
    await user.click(screen.getByRole("button", { name: "静止画を撮影" }));

    expect(onSelect).not.toHaveBeenCalled();
    expect(onValidationError).toHaveBeenCalledWith(expect.stringContaining("カメラの準備"));
  });

  it("guards against double-clicking カメラ開始 while the previous start is in flight", async () => {
    const user = userEvent.setup();
    const permission = createDeferred<MediaStream>();
    getUserMedia = installGetUserMediaMock(() => permission.promise);

    renderCamera();

    const startButton = screen.getByRole("button", { name: "カメラ開始" });
    await user.click(startButton);
    await user.click(screen.getByRole("button", { name: /起動中/u }));

    expect(getUserMedia.getUserMedia).toHaveBeenCalledTimes(1);
    await act(async () => permission.resolve(createMockMediaStream().stream));
    expect(screen.getByRole("button", { name: "カメラ使用中" })).toBeDisabled();
  });

  it("discards and stops a permission result that resolves after capture is disabled", async () => {
    const user = userEvent.setup();
    const permission = createDeferred<MediaStream>();
    const { stream, track } = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => permission.promise);
    const { onSelect, onValidationError, setDisabled } = renderCamera();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    setDisabled(true);

    await act(async () => permission.resolve(stream));

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.play).not.toHaveBeenCalled();
    expect(screen.getByLabelText("総資産のカメラプレビュー")).toHaveProperty("srcObject", null);
    expect(screen.getByRole("button", { name: "カメラ開始" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeDisabled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onValidationError).not.toHaveBeenCalled();
  });

  it("stops a late permission result after StrictMode unmount", async () => {
    const user = userEvent.setup();
    const permission = createDeferred<MediaStream>();
    const { stream, track } = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => permission.promise);
    const { unmount } = renderCamera();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    unmount();
    await act(async () => permission.resolve(stream));

    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(camera.play).not.toHaveBeenCalled();
  });

  it("continues camera startup when device enumeration is blocked", async () => {
    const user = userEvent.setup();
    const { stream } = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(stream));
    Object.assign(navigator.mediaDevices, {
      enumerateDevices: vi.fn().mockRejectedValue(new DOMException("blocked", "NotAllowedError")),
    });

    renderCamera();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));

    expect(getUserMedia.getUserMedia).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "カメラ使用中" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeEnabled();
  });

  it("starts the preview without waiting for an unresolved device enumeration", async () => {
    const user = userEvent.setup();
    const { stream } = createMockMediaStream();
    const enumeration = createDeferred<MediaDeviceInfo[]>();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(stream));
    Object.assign(navigator.mediaDevices, {
      enumerateDevices: vi.fn(() => enumeration.promise),
    });

    renderCamera();
    await user.click(screen.getByRole("button", { name: "カメラ開始" }));

    expect(screen.getByLabelText("総資産のカメラプレビュー")).toHaveProperty("srcObject", stream);
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeEnabled();
    await act(async () =>
      enumeration.resolve([mediaDevice({ deviceId: "camera-1", label: "カメラ 1" })]),
    );
    expect(screen.getByRole("combobox", { name: "カメラ" })).toBeInTheDocument();
  });

  it("releases the camera and offers a retry when preview playback fails", async () => {
    const user = userEvent.setup();
    const { stream, track } = createMockMediaStream();
    const next = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(next.stream));
    getUserMedia.getUserMedia.mockResolvedValueOnce(stream);
    camera.play.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));

    renderCamera();
    await user.click(screen.getByRole("button", { name: "カメラ開始" }));

    expect(screen.getByRole("alert")).toHaveTextContent("カメラの利用が許可されていません");
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "カメラ開始" })).toBeEnabled();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("総資産のカメラプレビュー")).toHaveProperty("srcObject", null);

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeEnabled();
    expect(screen.getByLabelText("総資産のカメラプレビュー")).toHaveProperty(
      "srcObject",
      next.stream,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reports an image creation exception and allows the next capture", async () => {
    const user = userEvent.setup();
    const { stream } = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(stream));
    camera.toBlob.mockImplementationOnce(() => {
      throw new DOMException("encoding failed", "SecurityError");
    });
    const { onSelect, onValidationError } = renderCamera();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    await user.click(screen.getByRole("button", { name: "静止画を撮影" }));

    expect(onValidationError).toHaveBeenCalledWith(
      expect.stringContaining("撮影画像を生成できませんでした"),
    );
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "静止画を撮影" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("omits cameras without a selectable id and de-duplicates device options", async () => {
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(createMockMediaStream().stream));
    Object.assign(navigator.mediaDevices, {
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([
          mediaDevice({ deviceId: "", label: "権限付与前のカメラ" }),
          mediaDevice({ deviceId: "camera-1", label: "カメラ 1" }),
          mediaDevice({ deviceId: "camera-1", label: "重複したカメラ" }),
        ]),
    });

    renderCamera();

    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: "カメラ" }));
    const cameraOption = await screen.findByRole("option", { name: "カメラ 1" });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.getByRole("option", { name: "ブラウザの既定カメラ" })).toBeInTheDocument();
    await user.click(cameraOption);
    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    expect(getUserMedia.getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: false,
      video: { deviceId: { exact: "camera-1" } },
    });
  });

  it("keeps a restarted camera capture pending when an obsolete toBlob completes", async () => {
    const user = userEvent.setup();
    const first = createMockMediaStream();
    const second = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(second.stream));
    getUserMedia.getUserMedia.mockResolvedValueOnce(first.stream);
    const finishCapture = deferCaptures();
    const { onSelect, onValidationError, setDisabled } = renderCamera();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    await user.click(screen.getByRole("button", { name: "静止画を撮影" }));
    expect(screen.getByRole("button", { name: "撮影中…" })).toBeDisabled();

    setDisabled(true);
    setDisabled(false);
    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    await user.click(screen.getByRole("button", { name: "静止画を撮影" }));
    await finishCapture("obsolete");

    expect(onSelect).not.toHaveBeenCalled();
    expect(onValidationError).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "撮影中…" })).toBeDisabled();
    expect(first.track.stop).toHaveBeenCalledTimes(1);
    expect(second.track.stop).not.toHaveBeenCalled();

    await finishCapture("current");

    expect(onSelect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ size: "current".length }),
      "camera",
    );
    expect(screen.getByRole("button", { name: "静止画を撮影" })).toBeEnabled();
  });

  it("drops a toBlob completion and releases the preview after unmount", async () => {
    const user = userEvent.setup();
    const { stream, track } = createMockMediaStream();
    getUserMedia = installGetUserMediaMock(() => Promise.resolve(stream));
    const finishCapture = deferCaptures();
    const { onSelect, onValidationError, unmount } = renderCamera();

    await user.click(screen.getByRole("button", { name: "カメラ開始" }));
    const preview = screen.getByLabelText("総資産のカメラプレビュー") as HTMLVideoElement;
    expect(preview.srcObject).toBe(stream);
    await user.click(screen.getByRole("button", { name: "静止画を撮影" }));

    unmount();
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(preview.srcObject).toBeNull();

    await finishCapture("late");
    expect(onSelect).not.toHaveBeenCalled();
    expect(onValidationError).not.toHaveBeenCalled();
  });
});

function mediaDevice({ deviceId, label }: { deviceId: string; label: string }): MediaDeviceInfo {
  return {
    deviceId,
    groupId: "group-1",
    kind: "videoinput",
    label,
    toJSON: () => ({}),
  };
}
