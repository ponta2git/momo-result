import { QueryClient } from "@tanstack/react-query";

import { queryClient as appQueryClient } from "@/app/queryClient";

const clients = new Set<QueryClient>();

export function createTestQueryClient(retry: "production" | false = false): QueryClient {
  const defaults = appQueryClient.getDefaultOptions();
  const client = new QueryClient({
    defaultOptions: {
      ...defaults,
      queries: {
        ...defaults.queries,
        // Exercise the application's retry policy only where retries are part of the contract.
        ...(retry === "production" ? { retryDelay: 0 } : { retry: false }),
        staleTime: 0,
        gcTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  clients.add(client);
  return client;
}

/** Close cache owners after their consumers unmount, including queries started outside React. */
export function resetTestQueryClients(): void {
  for (const client of clients) client.clear();
  clients.clear();
}
