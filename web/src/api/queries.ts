import { infiniteQueryOptions, queryOptions, type QueryKey } from '@tanstack/react-query';
import { api } from './endpoints';
import { VIDEO_IDS_MAX, type CommentSort, type VideoListParams } from './models';
import { isProblem } from './problem';

/** What the key of every order of a video's comments starts with: a write of a comment changes them all. */
export const commentsKey = (videoId: string) => ['videos', 'detail', videoId, 'comments'] as const;

/**
 * The cache key and the read of every GET, in one place. A page spreads one into `useQuery` and adds what is its own
 * (polling, `enabled`): `useQuery({ ...queries.order(id), refetchInterval: ... })`. To refresh after a write,
 * invalidate by the same key: `queryClient.invalidateQueries({ queryKey: queries.myUploads().queryKey })`.
 *
 * Keys go from general to specific, so `['videos']` invalidates every video read and `['me']` everything of the user.
 */
export const queries = {
  /** One page of Catalog's list: a search, a shelf. */
  videos: (params: VideoListParams) =>
    queryOptions({ queryKey: ['videos', 'list', params], queryFn: ({ signal }) => api.videos.list(params, signal) }),
  /**
   * The home grid: Catalog's list in today's order, page by page from 1. There is a next page while fewer cards are
   * loaded than Catalog's `total`, and none after a page came back empty, so a list that shrank meanwhile cannot ask
   * for ever.
   */
  videosGrid: (filters: { q: string; category?: string }) =>
    infiniteQueryOptions({
      queryKey: ['videos', 'grid', filters],
      queryFn: ({ pageParam, signal }) => api.videos.list({ ...filters, page: pageParam }, signal),
      initialPageParam: 1,
      getNextPageParam: (last, pages) => {
        const loaded = pages.reduce((sum, page) => sum + page.items.length, 0);
        return last.items.length > 0 && loaded < last.total ? last.page + 1 : undefined;
      },
    }),
  video: (id: string) =>
    queryOptions({ queryKey: ['videos', 'detail', id], queryFn: ({ signal }) => api.videos.get(id, signal) }),
  /** The signed-in viewer's reaction and subscription for one video (Community): a page asks only when signed in. */
  videoMe: (id: string) =>
    queryOptions({ queryKey: ['videos', 'detail', id, 'me'], queryFn: ({ signal }) => api.videos.me(id, signal) }),
  /** "Up next". Any failure (a 404 until Catalog has the endpoint) means the page shows none. */
  related: (id: string) =>
    queryOptions({
      queryKey: ['videos', 'detail', id, 'related'],
      queryFn: ({ signal }) => api.videos.related(id, signal),
    }),
  /** The search box's titles for `q`. Any failure (a 404 until Catalog has the endpoint) means the box shows none. */
  suggestions: (q: string) =>
    queryOptions({ queryKey: ['search', 'suggest', q], queryFn: ({ signal }) => api.search.suggest(q, signal) }),
  editions: (videoId: string) =>
    queryOptions({
      queryKey: ['videos', 'detail', videoId, 'editions'],
      queryFn: ({ signal }) => api.videos.editions(videoId, signal),
    }),
  /**
   * A video's top comments in `sort`'s order (Community): pages from no cursor, following `nextCursor` until it is
   * null. Each order is an entry of its own, under `commentsKey(videoId)`, and every call names its order: Community's
   * default is not the page's.
   */
  comments: (videoId: string, sort: CommentSort) =>
    infiniteQueryOptions({
      queryKey: [...commentsKey(videoId), sort],
      queryFn: ({ pageParam, signal }) => api.comments.list(videoId, { sort, cursor: pageParam }, signal),
      initialPageParam: null as string | null,
      getNextPageParam: (last) => last.nextCursor,
    }),
  /** A top comment's replies, oldest first, page by page as `comments`. */
  replies: (commentId: string) =>
    infiniteQueryOptions({
      queryKey: ['comments', commentId, 'replies'],
      queryFn: ({ pageParam, signal }) => api.comments.replies(commentId, { cursor: pageParam }, signal),
      initialPageParam: null as string | null,
      getNextPageParam: (last) => last.nextCursor,
    }),
  editionCopies: (id: string) =>
    queryOptions({ queryKey: ['editions', id, 'copies'], queryFn: ({ signal }) => api.editions.copies(id, signal) }),
  channel: (params: { slug: string; page: number; onSale?: boolean }) =>
    queryOptions({
      queryKey: ['channels', params.slug, { page: params.page, onSale: params.onSale }],
      queryFn: ({ signal }) => api.channels.get(params, signal),
    }),
  order: (id: string) =>
    queryOptions({ queryKey: ['orders', id], queryFn: ({ signal }) => api.orders.get(id, signal) }),
  myCopies: () => queryOptions({ queryKey: ['me', 'copies'], queryFn: ({ signal }) => api.me.copies(signal) }),
  myShipments: () => queryOptions({ queryKey: ['me', 'shipments'], queryFn: ({ signal }) => api.me.shipments(signal) }),
  /** The channels I follow (Community): the shell's menu lists them. A subscribe or an unsubscribe invalidates it. */
  mySubscriptions: () =>
    queryOptions({ queryKey: ['me', 'subscriptions'], queryFn: ({ signal }) => api.me.subscriptions(signal) }),
  /**
   * My subscriptions feed: pages of Community's video ids, from no cursor, following `nextCursor` until it is null,
   * each joined here with Catalog's cards for them. A page is both calls, so it reaches the cache with its cards or
   * fails whole, and an infinite query fetches one page at a time: a later page cannot overtake an earlier one.
   */
  feed: () =>
    infiniteQueryOptions({
      queryKey: ['me', 'feed'],
      queryFn: async ({ pageParam, signal }) => {
        const page = await api.me.feed({ cursor: pageParam }, signal);
        return { items: await cardsInOrder(page.items, signal), nextCursor: page.nextCursor };
      },
      initialPageParam: null as string | null,
      getNextPageParam: (last) => last.nextCursor,
    }),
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
 * Catalog's cards for `ids`, in the order of `ids`, without those Catalog left out (it leaves out what is not public,
 * `VideoQueries.ByIdsAsync`). Catalog keeps the order asked, but the order is taken from `ids` all the same, so the
 * list's owner decides it. At most `VIDEO_IDS_MAX` ids go in one call; none, no call.
 */
async function cardsInOrder(ids: string[], signal: AbortSignal) {
  const calls = [];
  for (let from = 0; from < ids.length; from += VIDEO_IDS_MAX) {
    calls.push(api.videos.list({ ids: ids.slice(from, from + VIDEO_IDS_MAX) }, signal));
  }
  const found = new Map((await Promise.all(calls)).flatMap((answer) => answer.items.map((v) => [v.id, v] as const)));
  return ids.flatMap((id) => found.get(id) ?? []);
}

/**
 * When a query last got an answer, good or bad: what a page's polling measures its limits from, so a failed poll moves
 * the clock as a good one does. TanStack Query stamps a success with `dataUpdatedAt` and a failure with
 * `errorUpdatedAt` (both `Date.now()` when the answer arrived), so the larger one is the latest answer. A query that
 * has never been answered has both at 0.
 */
export function answeredAt(state: { dataUpdatedAt: number; errorUpdatedAt: number }): number {
  return Math.max(state.dataUpdatedAt, state.errorUpdatedAt);
}

/**
 * The search text of a grid's read: `q` of `videos` and of `videosGrid`, undefined for any other query. The search
 * box (src/app/SearchBox.tsx) closes its suggestions once a grid on screen has its answer for the text typed.
 */
export function searchTextOf(queryKey: QueryKey): string | undefined {
  const [root, kind, params] = queryKey;
  if (root !== 'videos' || (kind !== 'list' && kind !== 'grid') || typeof params !== 'object' || params === null) {
    return undefined;
  }
  return (params as { q?: string }).q;
}
