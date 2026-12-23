import { QueryClient } from '@tanstack/react-query';

/**
 * One cache for the app (and a new one for every test). The defaults are deliberately quiet: a failed read is not
 * retried and a tab that gets focus does not refetch, so a page asks exactly when its code says so. A page that wants
 * a retry or polling says it on its own query, as the order page and the tracking page do.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}
