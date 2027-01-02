import { http } from './http';
import type {
  ChannelChange,
  ChannelPage,
  Comment,
  CommentSort,
  CommentsPage,
  CreatorEdition,
  DeliveryDetails,
  DownloadLink,
  Edition,
  EditionChange,
  EditionCopy,
  FeedPage,
  MyCopy,
  MyChannel,
  MyEditions,
  MySubscriptions,
  MyVideo,
  MyVideoDetails,
  NewChannel,
  NewComment,
  NewEdition,
  OpenedChannel,
  Order,
  PagedResult,
  Reaction,
  RepliesPage,
  ShipmentDetails,
  ShipmentSummary,
  UploadState,
  UploadSummary,
  VideoChange,
  VideoDetails,
  VideoListParams,
  VideoMe,
  VideoSummary,
  Warehouse,
} from './models';

type Signal = AbortSignal | undefined;

/**
 * `?a=1&b=x,y` from the values that are set; an empty string when none is. A list is sent comma-separated. `undefined`
 * and `false` are left out, so a filter that is off is not sent: Catalog reads `onSale=true` as the filter and its
 * absence as none.
 */
function queryString(params: Record<string, string | number | boolean | string[] | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== false) {
      search.set(name, Array.isArray(value) ? value.join(',') : String(value));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/**
 * Every call the app makes to the gateway, one function each, so a URL is written in one place. Reads take the
 * `signal` TanStack Query hands a query function; src/api/queries.ts wraps them with their cache keys.
 * Not here: `GET /auth/user` (src/auth/session.ts), the part PUTs to S3's presigned URLs (they are not the gateway's)
 * and the hub at `/api/hubs/tracking` (a WebSocket).
 */
export const api = {
  videos: {
    /** Catalog's search and lists. `q` may be empty; pages start at 1, 20 cards each unless `pageSize` says otherwise. */
    list: (params: VideoListParams, signal?: Signal) =>
      http.get<PagedResult<VideoSummary>>(`/api/videos${queryString(params)}`, { signal }),
    get: (id: string, signal?: Signal) => http.get<VideoDetails>(`/api/videos/${id}`, { signal }),
    /** Up to 12 cards to watch next (Catalog). Until Catalog has the endpoint it answers 404: a page shows none. */
    related: (id: string, signal?: Signal) => http.get<VideoSummary[]>(`/api/videos/${id}/related`, { signal }),
    /** My reaction to the video and whether I follow its channel (Community). Signed in; 404 `video-not-public`. */
    me: (id: string, signal?: Signal) => http.get<VideoMe>(`/api/videos/${id}/me`, { signal }),
    /** Likes or dislikes the video; a second call with the same value changes nothing (Community, 204). */
    setReaction: (id: string, value: Reaction) => http.put(`/api/videos/${id}/reaction`, { value }),
    /** Takes my like or dislike back; 204 also when there was none (Community). */
    removeReaction: (id: string) => http.delete(`/api/videos/${id}/reaction`),
    /** Counts a view (Community, 202, no body). Signed out too: the gateway names the anonymous viewer. */
    reportView: (id: string) => http.post<void>(`/api/videos/${id}/views`),
    editions: (videoId: string, signal?: Signal) => http.get<Edition[]>(`/api/videos/${videoId}/editions`, { signal }),
    create: (video: { title: string; description: string }) => http.post<unknown>('/api/videos', video),
    /** Changes my video's title, description or both; answers the video as it is now. 403 `not-your-video`, 404. */
    update: (id: string, change: VideoChange) => http.patch<MyVideoDetails>(`/api/videos/${id}`, change),
  },
  channels: {
    /**
     * The channel and one page of its published videos, newest first; with `onSale`, only those with an edition on sale.
     * Pages start at 1; Catalog's page is 20 videos.
     */
    get: ({ slug, page, onSale }: { slug: string; page: number; onSale?: boolean }, signal?: Signal) =>
      http.get<ChannelPage>(`/api/channels/${encodeURIComponent(slug)}${queryString({ page, onSale })}`, { signal }),
    /** Opens the signed-in user's channel. Catalog allows one per user (409 `channel-exists`) and one per slug (409 `slug-taken`). */
    create: (channel: NewChannel) => http.post<OpenedChannel>('/api/channels', channel),
    /** Follows the channel (Community, 204). 409 `own-channel` for my own, 409 `subscription-limit` at 1,000. */
    subscribe: (channelId: string) => http.put(`/api/channels/${channelId}/subscription`),
    /** Stops following it; 204 also when I did not (Community). */
    unsubscribe: (channelId: string) => http.delete(`/api/channels/${channelId}/subscription`),
  },
  /** Community's comments. The reads are anonymous; start without a cursor and pass each `nextCursor` until null. */
  comments: {
    /** One page of a video's top comments. `sort` is always sent: without it Community answers `newest`. 404 `video-not-public`. */
    list: (videoId: string, { sort, cursor }: { sort: CommentSort; cursor: string | null }, signal?: Signal) =>
      http.get<CommentsPage>(`/api/videos/${videoId}/comments${queryString({ sort, cursor: cursor ?? undefined })}`, {
        signal,
      }),
    /** One page of a top comment's replies, oldest first. 404 `not-found`; 409 `comments-off` when the video's comments are off (the plan's B2). */
    replies: (commentId: string, { cursor }: { cursor: string | null }, signal?: Signal) =>
      http.get<RepliesPage>(`/api/comments/${commentId}/replies${queryString({ cursor: cursor ?? undefined })}`, {
        signal,
      }),
    /** 201 with the comment as stored. 404 `video-not-public`, or `not-found` for a parent that is gone; 409 `comments-off`. */
    create: (videoId: string, comment: NewComment) => http.post<Comment>(`/api/videos/${videoId}/comments`, comment),
    /** The author's own only (403 `not-yours`); 200 with the comment, `edited` true. 404 `not-found`; 409 `comments-off`. */
    update: (commentId: string, text: string) => http.patch<Comment>(`/api/comments/${commentId}`, { text }),
    /** 204, also for one already deleted. 403 `not-yours`; 404 `not-found` for an id that never was. */
    delete: (commentId: string) => http.delete(`/api/comments/${commentId}`),
  },
  /** Inventory's writes to an edition. Its creator reads them in `me.editions`; a buyer in `videos.editions`, Catalog's copy. */
  editions: {
    /** Refused with 403 `not-your-video`, 409 `video-not-published`, 503 `dependency-unavailable`, or a validation problem. */
    create: (edition: NewEdition) => http.post<CreatorEdition>('/api/editions', edition),
    /** Changes the price, the number of copies or both. Refused with 409 `edition-locked` or `sale-ended`. */
    update: (id: string, change: EditionChange) => http.patch<CreatorEdition>(`/api/editions/${id}`, change),
    /** Ends the sale for good and withdraws the unsold copies. A second call changes nothing and still answers 200. */
    endSale: (id: string) => http.post<CreatorEdition>(`/api/editions/${id}/end-sale`),
    /** The copies sold so far, by number. Only the edition's creator may read them. */
    copies: (id: string, signal?: Signal) => http.get<EditionCopy[]>(`/api/editions/${id}/copies`, { signal }),
  },
  orders: {
    get: (id: string, signal?: Signal) => http.get<Order>(`/api/orders/${id}`, { signal }),
    /** A DVD needs `delivery`; any other format is posted without it. */
    create: (editionId: string, delivery?: DeliveryDetails) =>
      http.post<Order>('/api/orders', delivery ? { editionId, delivery } : { editionId }),
    pay: (id: string) => http.post<{ checkoutUrl: string }>(`/api/orders/${id}/pay`),
  },
  me: {
    copies: (signal?: Signal) => http.get<MyCopy[]>('/api/me/copies', { signal }),
    shipments: (signal?: Signal) => http.get<ShipmentSummary[]>('/api/me/shipments', { signal }),
    videos: (signal?: Signal) => http.get<MyVideo[]>('/api/me/videos', { signal }),
    /** My channel (Catalog), or 404 `no-channel` for a user who has not opened one. */
    channel: (signal?: Signal) => http.get<MyChannel>('/api/me/channel', { signal }),
    /** Changes my channel's name, description or both; answers the channel as it is now. 404 `no-channel`. */
    updateChannel: (change: ChannelChange) => http.patch<MyChannel>('/api/me/channel', change),
    /** One of my videos, a draft included (Catalog). 404 for someone else's video and for an unknown id. */
    video: (id: string, signal?: Signal) => http.get<MyVideoDetails>(`/api/me/videos/${id}`, { signal }),
    /** My editions of one video with their sales figures and totals (Inventory, ADR 0038). Newest first. */
    editions: ({ videoId }: { videoId: string }, signal?: Signal) =>
      http.get<MyEditions>(`/api/me/editions?${new URLSearchParams({ videoId })}`, { signal }),
    uploads: (signal?: Signal) => http.get<UploadSummary[]>('/api/me/uploads', { signal }),
    /** Every channel I follow, by name (Community). */
    subscriptions: (signal?: Signal) => http.get<MySubscriptions>('/api/me/subscriptions', { signal }),
    /**
     * One page of my channels' new videos, as ids, newest first (Community). Start without a cursor and pass each
     * page's `nextCursor` until it is null. `limit` is 1 to 50; Community's default is 20.
     */
    feed: ({ cursor, limit }: { cursor: string | null; limit?: number }, signal?: Signal) =>
      http.get<FeedPage>(`/api/me/feed${queryString({ cursor: cursor ?? undefined, limit })}`, { signal }),
  },
  search: {
    /** Up to 8 titles that start with `q` (Catalog). Until Catalog has the endpoint it answers 404: the box shows none. */
    suggest: (q: string, signal?: Signal) => http.get<string[]>(`/api/search/suggest${queryString({ q })}`, { signal }),
  },
  downloads: {
    create: (videoId: string) => http.post<DownloadLink>('/api/downloads', { videoId }),
  },
  delivery: {
    warehouse: (signal?: Signal) => http.get<Warehouse>('/api/delivery/warehouse', { signal }),
  },
  shipments: {
    get: (id: string, signal?: Signal) => http.get<ShipmentDetails>(`/api/shipments/${id}`, { signal }),
  },
  uploads: {
    create: (upload: { videoId: string; fileName: string; contentType: string; sizeBytes: number }, signal?: Signal) =>
      http.post<UploadState>('/api/uploads', upload, { signal }),
    get: (id: string, signal?: Signal) => http.get<UploadState>(`/api/uploads/${id}`, { signal }),
    complete: (id: string, parts: { partNumber: number; eTag: string }[], signal?: Signal) =>
      http.post<UploadState>(`/api/uploads/${id}/complete`, { parts }, { signal }),
    /** Ends an upload the creator no longer wants; it is left `Expired`. */
    cancel: (id: string) => http.delete(`/api/uploads/${id}`),
  },
};
