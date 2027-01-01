import { act, render, renderHook } from "@testing-library/react";
import { Activity, startTransition, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { useAnalysisArtifactRecovery } from "@/shared/api/useAnalysisArtifactRecovery";
import { createDeferred } from "@/test/deferred";
import { makeSeriesAnalysisStatus } from "@/test/msw/seriesAnalysisFixtures";

const expired = {
  kind: "api",
  code: "ANALYSIS_ARTIFACT_EXPIRED",
  status: 410,
  title: "expired",
  detail: "expired",
};

it.each(["publication", "resource"])(
  "reports recovery only until the automatic %s retry fails",
  async (failure) => {
    const publication = createDeferred<string>();
    const resource = createDeferred();
    const refreshPublication = vi.fn(() => publication.promise);
    const refreshResource = vi.fn(() => resource.promise);
    const { result, rerender } = renderHook(() =>
      useAnalysisArtifactRecovery({
        artifactId: "publication-1",
        resourceId: "review-1",
        error: expired,
        refreshResource,
        refreshPublication,
      }),
    );
    expect(result.current).toBe(true);
    if (failure === "publication") {
      await act(async () => publication.reject(new Error("unavailable")));
      expect(refreshResource).not.toHaveBeenCalled();
    } else {
      await act(async () => publication.resolve("publication-1"));
      expect(result.current).toBe(true);
      expect(refreshResource).toHaveBeenCalledTimes(1);
      await act(async () => resource.reject(new Error("unavailable")));
    }
    expect(result.current).toBe(false);
    rerender();
    expect(refreshPublication).toHaveBeenCalledTimes(1);
  },
);

it("does not retry a different selection when an old publication check completes", async () => {
  const started = createDeferred();
  const publication = createDeferred<string | undefined>();
  const refreshResource = vi.fn(async () => undefined);
  const refreshPublication = () => {
    started.resolve();
    return publication.promise;
  };
  const initialProps: { resourceId: string; failure: unknown } = {
    resourceId: "member-a",
    failure: expired,
  };
  const { rerender, result } = renderHook(
    ({ resourceId, failure }: { resourceId: string; failure: unknown }) =>
      useAnalysisArtifactRecovery({
        artifactId: "publication-1",
        resourceId,
        error: failure,
        refreshResource,
        refreshPublication,
      }),
    { initialProps },
  );

  await started.promise;
  rerender({ resourceId: "member-b", failure: undefined });
  expect(result.current).toBe(false);
  await act(async () => publication.resolve("publication-1"));

  expect(refreshResource).not.toHaveBeenCalled();
});

it("settles a publication check completed while the owner is hidden without retrying it offscreen", async () => {
  const publication = createDeferred<string>();
  const refreshPublication = vi.fn(() => publication.promise);
  const refreshResource = vi.fn(async () => undefined);
  function Resource() {
    const recovering = useAnalysisArtifactRecovery({
      artifactId: "publication-1",
      resourceId: "review-1",
      error: expired,
      refreshPublication,
      refreshResource,
    });
    return <p>{recovering ? "確認中" : "再試行可能"}</p>;
  }
  const resource = <Resource />;
  const { container, rerender } = render(<Activity mode="visible">{resource}</Activity>);
  expect(container).toHaveTextContent("確認中");
  rerender(<Activity mode="hidden">{resource}</Activity>);
  await act(async () => publication.resolve("publication-1"));
  rerender(<Activity mode="visible">{resource}</Activity>);
  expect(container).toHaveTextContent("再試行可能");
  expect(refreshResource).not.toHaveBeenCalled();
  expect(refreshPublication).toHaveBeenCalledTimes(1);
});

it("does not restart an expired artifact read when status settles after its owner unmounts", async () => {
  const started = createDeferred();
  const committed = createDeferred();
  const status = makeSeriesAnalysisStatus();
  const response = createDeferred<string | undefined>();
  const refreshResource = vi.fn(async () => undefined);
  const refreshPublication = () => {
    started.resolve();
    return response.promise;
  };
  function Resource() {
    useAnalysisArtifactRecovery({
      artifactId: status.currentArtifact?.artifactId,
      error: expired,
      resourceId: "artifact",
      refreshResource,
      refreshPublication,
    });
    return null;
  }
  function Replacement() {
    useLayoutEffect(() => {
      response.resolve(status.currentArtifact?.artifactId);
      committed.resolve();
    }, []);
    return <p>別の画面</p>;
  }

  // act flushes passive cleanup before promise continuations, concealing this race.
  // Use React's actual transition commit and resolve the response in that commit.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    root.render(<Resource />);
    await started.promise;
    startTransition(() => root.render(<Replacement />));
    await committed.promise;
    expect(container).toHaveTextContent("別の画面");
    expect(refreshResource).not.toHaveBeenCalled();
  } finally {
    root.unmount();
    container.remove();
  }
});
