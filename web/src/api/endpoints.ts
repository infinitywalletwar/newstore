import { http } from './http';
import type {
  DeliveryDetails,
  DownloadLink,
  Edition,
  MyCopy,
  MyVideo,
  NewChannel,
  OpenedChannel,
  Order,
  PagedResult,
  ShipmentDetails,
  ShipmentSummary,
  UploadState,
  UploadSummary,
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
  },
  channels: {
    /** Opens the signed-in user's channel. Catalog allows one per user (409 `channel-exists`) and one per slug (409 `slug-taken`). */
    create: (channel: NewChannel) => http.post<OpenedChannel>('/api/channels', channel),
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
