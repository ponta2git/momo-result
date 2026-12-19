import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { useMatchListSelection } from "@/features/matches/list/useMatchListSelection";
import { createDeferred } from "@/test/deferred";
import { createTestQueryClient } from "@/test/queryClient";
import { renderWithRouter } from "@/test/router";

function LocationStateHarness() {
  const state = useMatchListSelection();
  return (
    <>
      <output aria-label="settling">{String(state.settling)}</output>
      <button type="button" onClick={() => state.change({ kind: "memo", q: "bonby" })}>
        memo bonby
      </button>
      <button type="button" onClick={() => state.change({ kind: "memo", q: "ginji" })}>
        memo ginji
      </button>
      <output aria-label="current memo">{state.current.q}</output>
      <button
        type="button"
        onClick={() => {
          state.change({ kind: "gameTitle", gameTitleId: "game-2" });
          state.change({ kind: "season", seasonMasterId: "season-2" });
          // Reselecting the same title must preserve its newly applied season.
          state.change({ kind: "gameTitle", gameTitleId: "game-2" });
          state.change({ kind: "sort", sort: "held_asc" });
        }}
      >
        change consecutive conditions
      </button>
    </>
  );
}

describe("useMatchListSelection", () => {
  it("applies consecutive field intents to the latest selection and resets incompatible paging", async () => {
    const user = userEvent.setup();
    const { router } = renderWithRouter(
      createTestQueryClient(),
      "/matches?gameTitleId=game-1&seasonMasterId=season-1&mapMasterId=map-1&cursor=old&q=bonby",
      [{ path: "/matches", element: <LocationStateHarness /> }],
    );
    await user.click(screen.getByRole("button", { name: "change consecutive conditions" }));
    await waitFor(() => expect(screen.getByLabelText("settling")).toHaveTextContent("false"));
    expect(router.state.location.search).toBe(
      "?gameTitleId=game-2&seasonMasterId=season-2&q=bonby&sort=held_asc",
    );
  });

  it.each(["commit", "supersede"] as const)(
    "keeps the selected filter consistent when a pending navigation must %s",
    async (completion) => {
      const gate = createDeferred();
      const user = userEvent.setup();
      const { router } = renderWithRouter(createTestQueryClient(), "/matches", [
        {
          path: "/matches",
          hydrateFallbackElement: <p>経路を準備中</p>,
          loader: ({ request }) =>
            new URL(request.url).searchParams.get("q") === "bonby" ? gate.promise : null,
          element: <LocationStateHarness />,
        },
      ]);
      await user.click(await screen.findByRole("button", { name: "memo bonby" }));
      expect(screen.getByLabelText("current memo")).toHaveTextContent("bonby");
      expect(screen.getByLabelText("settling")).toHaveTextContent("true");
      expect(router.state.location.search).toBe("");

      if (completion === "supersede") {
        await user.click(screen.getByRole("button", { name: "memo ginji" }));
        await waitFor(() => expect(screen.getByLabelText("settling")).toHaveTextContent("false"));
        expect(router.state.location.search).toBe("?q=ginji");
      }
      await act(async () => gate.resolve());
      await waitFor(() => expect(screen.getByLabelText("settling")).toHaveTextContent("false"));
      const finalQuery = completion === "commit" ? "bonby" : "ginji";
      expect(screen.getByLabelText("current memo")).toHaveTextContent(finalQuery);
      expect(router.state.location.search).toBe(`?q=${finalQuery}`);
    },
  );
});
