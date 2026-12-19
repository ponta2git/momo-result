import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, matchRoutes } from "react-router";
import { RouterProvider } from "react-router/dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppGlobalNav } from "@/app/AppGlobalNav";
import { appRoutes } from "@/app/router";

const session = vi.hoisted(() => ({
  logout: vi.fn(),
  logoutError: undefined as { status: number } | undefined,
}));

vi.mock("@/shared/auth/useAuthSession", () => ({
  useAuthSession: () => ({
    auth: { displayName: "ぽんた", role: "user" },
    isAuthenticated: true,
    isLogoutPending: false,
    ...session,
  }),
}));

function renderNav(entry = "/matches") {
  const handle: unknown = matchRoutes(appRoutes, entry)?.at(-1)?.route.handle;
  const router = createMemoryRouter([{ path: "*", element: <AppGlobalNav />, handle }], {
    initialEntries: [entry],
  });
  render(<RouterProvider router={router} />);
}

describe("AppGlobalNav", () => {
  beforeEach(() => {
    session.logout.mockClear();
    session.logoutError = undefined;
  });

  it.each([
    ["/ocr/new?heldEventId=held-1", "記録する"],
    ["/review/session-1", "記録する"],
    ["/matches/new", "記録する"],
    ["/drafts", "記録する"],
    ["/matches/match-1/edit", "試合"],
    ["/m/12", "試合"],
    ["/exports?heldEventId=held-1", "試合"],
    ["/e/3", "開催"],
    ["/held-events/held-1", "開催"],
  ])("marks only the active area for %s", (entry, area) => {
    renderNav(entry);
    expect(screen.getByRole("link", { current: "page" })).toHaveAccessibleName(area);
  });

  it("links to daily tasks without exposing management or standalone recording forms", () => {
    renderNav();
    for (const [name, href] of [
      ["記録する", "/"],
      ["開催", "/held-events"],
      ["試合", "/matches"],
      ["戦績比較", "/analytics/series"],
      ["実績", "/achievements"],
    ] as const) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    }
    expect(screen.queryByRole("group", { name: "管理" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /手入力|OCR|出力/u })).not.toBeInTheDocument();
  });

  it("keeps logout failure feedback and its retry action at the account control", async () => {
    const user = userEvent.setup();
    session.logoutError = { status: 503 };
    renderNav("/matches");

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("ログアウトできませんでした。");
    expect(alert).toHaveTextContent("ログイン状態と表示中の内容は保持しています。");
    const retry = screen.getByRole("button", { name: "ログアウトを再試行" });
    expect(retry).toHaveAttribute("aria-describedby", alert.id);
    await user.click(retry);
    expect(session.logout).toHaveBeenCalledOnce();
  });

  it("keeps logout out of the commercial navigation", () => {
    vi.stubEnv("DEV", false);
    renderNav();
    expect(screen.queryByRole("button", { name: "ログアウト" })).not.toBeInTheDocument();
    expect(screen.queryByText("DEV")).not.toBeInTheDocument();
  });
});
