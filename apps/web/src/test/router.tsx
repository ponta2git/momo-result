import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import { createMemoryRouter } from "react-router";
import type { RouteObject } from "react-router";
import { RouterProvider } from "react-router/dom";

export function renderWithRouter(
  client: QueryClient,
  history: string | string[],
  routes: RouteObject[],
) {
  const router = createMemoryRouter(routes, {
    initialEntries: typeof history === "string" ? [history] : history,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, router };
}

// Keep the router and the editor mounted when a test supplies updated props via rerender.
const Content = createContext<ReactNode>(null);
function TestPage() {
  return useContext(Content);
}

export function renderInRouter(element: ReactNode) {
  const router = createMemoryRouter([{ path: "/", Component: TestPage }]);
  return render(element, {
    wrapper: ({ children }) => (
      <Content value={children}>
        <RouterProvider router={router} />
      </Content>
    ),
  });
}
