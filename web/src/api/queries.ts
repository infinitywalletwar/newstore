import { queryOptions } from '@tanstack/react-query';
import { api } from './endpoints';
import { isProblem } from './problem';

/**
 * The cache key and the read of every GET, in one place. A page spreads one into `useQuery` and adds what is its own
 * (polling, `enabled`): `useQuery({ ...queries.order(id), refetchInterval: ... })`. To refresh after a write,
 * invalidate by the same key: `queryClient.invalidateQueries({ queryKey: queries.myUploads().queryKey })`.
 *
 * Keys go from general to specific, so `['videos']` invalidates every video read and `['me']` everything of the user.
 */
export const queries = {
  videos: (params: { q: string; page: number }) =>
    queryOptions({ queryKey: ['videos', 'list', params], queryFn: ({ signal }) => api.videos.list(params, signal) }),
  video: (id: string) =>
    queryOptions({ queryKey: ['videos', 'detail', id], queryFn: ({ signal }) => api.videos.get(id, signal) }),
  editions: (videoId: string) =>
    queryOptions({
      queryKey: ['videos', 'detail', videoId, 'editions'],
      queryFn: ({ signal }) => api.videos.editions(videoId, signal),
    }),
  editionCopies: (id: string) =>
    queryOptions({ queryKey: ['editions', id, 'copies'], queryFn: ({ signal }) => api.editions.copies(id, signal) }),
  channel: (params: { slug: string; page: number }) =>
    queryOptions({
      queryKey: ['channels', params.slug, { page: params.page }],
      queryFn: ({ signal }) => api.channels.get(params, signal),
    }),
  order: (id: string) =>
    queryOptions({ queryKey: ['orders', id], queryFn: ({ signal }) => api.orders.get(id, signal) }),
  myCopies: () => queryOptions({ queryKey: ['me', 'copies'], queryFn: ({ signal }) => api.me.copies(signal) }),
  myShipments: () => queryOptions({ queryKey: ['me', 'shipments'], queryFn: ({ signal }) => api.me.shipments(signal) }),
  /**
   * The signed-in user's channel, or null for a user who has none: Catalog's 404 `no-channel` is an answer here, not an
   * error. The studio, the account menu and a channel's page share this one read, asked once per visit: it never goes
   * stale by time, and the writes that change it (opening a channel, editing it) invalidate it or set it. As data,
   * `null` keeps the "none" answer fresh; an error has no data, and TanStack Query counts "a query with no data" as
   * always stale, so a 404 would be asked again on every page.
   */
  myChannel: () =>
    queryOptions({
      queryKey: ['me', 'channel'],
      queryFn: async ({ signal }) => {
        try {
          return await api.me.channel(signal);
        } catch (error) {
          if (isProblem(error, 'no-channel')) {
            return null;
          }
          throw error;
        }
      },
      staleTime: Infinity,
    }),
  myVideos: () => queryOptions({ queryKey: ['me', 'videos'], queryFn: ({ signal }) => api.me.videos(signal) }),
  /** Under `['me', 'videos']`, so invalidating my videos reads this one again too. */
  myVideo: (id: string) =>
    queryOptions({ queryKey: ['me', 'videos', id], queryFn: ({ signal }) => api.me.video(id, signal) }),
  /** Inventory's list, not under `['videos']`: invalidating the catalogue does not refetch Inventory. */
  myEditions: (videoId: string) =>
    queryOptions({
      queryKey: ['me', 'editions', { videoId }],
      queryFn: ({ signal }) => api.me.editions({ videoId }, signal),
    }),
  myUploads: () => queryOptions({ queryKey: ['me', 'uploads'], queryFn: ({ signal }) => api.me.uploads(signal) }),
  shipment: (id: string) =>
    queryOptions({ queryKey: ['shipments', id], queryFn: ({ signal }) => api.shipments.get(id, signal) }),
  warehouse: () =>
    queryOptions({
      queryKey: ['delivery', 'warehouse'],
      queryFn: ({ signal }) => api.delivery.warehouse(signal),
      // The warehouse does not move: one read serves every delivery form of the visit.
      staleTime: Infinity,
    }),
};

/**
 * When a query last got an answer, good or bad: what a page's polling measures its limits from, so a failed poll moves
 * the clock as a good one does. TanStack Query stamps a success with `dataUpdatedAt` and a failure with
 * `errorUpdatedAt` (both `Date.now()` when the answer arrived), so the larger one is the latest answer. A query that
 * has never been answered has both at 0.
 */
export function answeredAt(state: { dataUpdatedAt: number; errorUpdatedAt: number }): number {
  return Math.max(state.dataUpdatedAt, state.errorUpdatedAt);
}
