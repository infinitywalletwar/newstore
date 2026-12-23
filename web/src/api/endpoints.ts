import { http } from './http';
import type {
  ChannelChange,
  ChannelPage,
  CreatorEdition,
  DeliveryDetails,
  DownloadLink,
  Edition,
  EditionChange,
  EditionCopy,
  MyCopy,
  MyChannel,
  MyEditions,
  MyVideo,
  MyVideoDetails,
  NewChannel,
  NewEdition,
  OpenedChannel,
  Order,
  PagedResult,
  ShipmentDetails,
  ShipmentSummary,
  UploadState,
  UploadSummary,
  VideoChange,
  VideoDetails,
  VideoSummary,
  Warehouse,
} from './models';

type Signal = AbortSignal | undefined;

/**
 * Every call the app makes to the gateway, one function each, so a URL is written in one place. Reads take the
 * `signal` TanStack Query hands a query function; src/api/queries.ts wraps them with their cache keys.
 * Not here: `GET /auth/user` (src/auth/session.ts), the part PUTs to S3's presigned URLs (they are not the gateway's)
 * and the hub at `/api/hubs/tracking` (a WebSocket).
 */
export const api = {
  videos: {
    /** Catalog's search. `q` may be empty; pages start at 1. */
    list: ({ q, page }: { q: string; page: number }, signal?: Signal) =>
      http.get<PagedResult<VideoSummary>>(`/api/videos?${new URLSearchParams({ q, page: String(page) })}`, { signal }),
    get: (id: string, signal?: Signal) => http.get<VideoDetails>(`/api/videos/${id}`, { signal }),
    editions: (videoId: string, signal?: Signal) => http.get<Edition[]>(`/api/videos/${videoId}/editions`, { signal }),
    create: (video: { title: string; description: string }) => http.post<unknown>('/api/videos', video),
    /** Changes my video's title, description or both; answers the video as it is now. 403 `not-your-video`, 404. */
    update: (id: string, change: VideoChange) => http.patch<MyVideoDetails>(`/api/videos/${id}`, change),
  },
  channels: {
    /** The channel and one page of its published videos, newest first. Pages start at 1; Catalog's page is 20 videos. */
    get: ({ slug, page }: { slug: string; page: number }, signal?: Signal) =>
      http.get<ChannelPage>(
        `/api/channels/${encodeURIComponent(slug)}?${new URLSearchParams({ page: String(page) })}`,
        {
          signal,
        },
      ),
    /** Opens the signed-in user's channel. Catalog allows one per user (409 `channel-exists`) and one per slug (409 `slug-taken`). */
    create: (channel: NewChannel) => http.post<OpenedChannel>('/api/channels', channel),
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
