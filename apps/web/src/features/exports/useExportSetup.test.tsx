import { screen, waitFor } from "@testing-library/react";
import { http } from "msw/http";
import { useLayoutEffect, useRef } from "react";
import { describe, expect, it } from "vitest";

import { useExportDownload } from "@/features/exports/useExportDownload";
import { useExportSetup } from "@/features/exports/useExportSetup";
import { setDevUser } from "@/test/auth";
import { installAnchorClickMock } from "@/test/doubles/dom";
import { mswState, now } from "@/test/msw/fixtures";
import { setupMsw } from "@/test/msw/lifecycle";
import { server } from "@/test/msw/server";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";

setupMsw();

function DownloadAtFirstReadyCommit() {
  const setup = useExportSetup({});
  const download = useExportDownload(setup.download);
  const started = useRef(false);
  useLayoutEffect(() => {
    if (started.current || !setup.view.action.canDownload) return;
    started.current = true;
    download.start();
  }, [setup, download]);
  return <p>{setup.view.action.summaryText}</p>;
}

describe("export page action contract", () => {
  it("uses the displayed default candidate even before URL normalization commits", async () => {
    setDevUser();
    const anchor = installAnchorClickMock();
    mswState.matchList = [
      {
        kind: "match",
        status: "confirmed",
        matchId: "match-default",
        id: "match-default",
        matchNoInEvent: 7,
        playedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ];
    const requests: Array<Record<string, string>> = [];
    server.use(
      http.get("/api/exports/matches", ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams));
      }),
    );
    renderWithRouter(createTestQueryClient(), "/exports?matchId=", [
      { path: "/exports", element: <DownloadAtFirstReadyCommit /> },
    ]);

    expect(await screen.findByText(/第7試合.*CSVで書き出します。/u)).toBeInTheDocument();
    await waitFor(() => expect(anchor.click).toHaveBeenCalledOnce());
    expect(requests).toEqual([{ format: "csv", matchId: "match-default" }]);
  });
});
