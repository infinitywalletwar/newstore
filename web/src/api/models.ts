// The JSON the gateway and the services send, in camelCase. The names match Catalog's and Orders' records.

/** `GET /auth/user`: signed out is a normal 200, never a 401. */
export type SessionUser =
  { isAuthenticated: false } | { isAuthenticated: true; sub: string; name: string; logoutUrl: string };

/** An RFC 9457 problem as the services send it. `type` is `urn:newstore:problem:<slug>` and can be missing. */
export interface Problem {
  type?: string;
  title?: string;
  status?: number;
  /** A validation problem's messages, by field (ASP.NET Core's `HttpValidationProblemDetails.Errors`). */
  errors?: Record<string, string[]>;
}

export interface Channel {
  id: string;
  name: string;
  slug: string;
}

/** `POST /api/channels` (Catalog's `CreateChannelRequest`): any signed-in user may open one channel. */
export interface NewChannel {
  name: string;
  slug: string;
  description: string | null;
}

/** Catalog's `ChannelResponse`: the channel just opened. */
export interface OpenedChannel extends Channel {
  description: string;
}

/**
 * `GET /api/me/channel` and the answer of `PATCH /api/me/channel` (Catalog's `MyChannel`): the signed-in user's own
 * channel, read straight from Catalog's database. A user without one gets 404 `no-channel`.
 */
export interface MyChannel extends Channel {
  description: string;
  createdAt: string;
}

/** `PATCH /api/me/channel` (Catalog's `UpdateChannelRequest`): a field left out stays. No slug: an address never changes. */
export interface ChannelChange {
  name?: string;
  description?: string;
}

/** Catalog's limits for a channel's text, on open and on change (`Channel.NameMaxLength`, `Channel.DescriptionMaxLength`). */
export const CHANNEL_NAME_MAX = 80;
export const CHANNEL_DESCRIPTION_MAX = 1000;

/** `GET /api/channels/{slug}` (Catalog's `ChannelPage`): the channel and one page of its published videos, newest first. */
export interface ChannelPage extends Channel {
  description: string;
  /** Community's count, as Catalog last heard it; 0 without stats. A Phase 8a count: see `VideoBase`. */
  subscribers: number;
  videos: PagedResult<VideoSummary>;
}

/** An edition on sale as a card names it (Catalog's `EditionOnSale`): a card's cheapest or its scarcest. */
export interface EditionOnSale {
  format: EditionFormat;
  price: number;
  copiesLeft: number;
}

/**
 * What a video's card and its page both carry.
 *
 * `views`, `likes`, `rating`, `ratingCount` and the channel's `subscribers` (on `VideoDetails` and `ChannelPage`) are
 * Phase 8a's counts, which Catalog fills from what Community publishes (ADR 0040). Catalog sends every one of them on
 * every card and page (`VideoSummary`, `VideoDetails`, `VideoPageChannel`, `ChannelPage`): zeros and a null `rating`
 * for a video without stats.
 */
interface VideoBase {
  id: string;
  title: string;
  durationSeconds: number;
  publishedAt: string;
  channel: Channel;
  /** The thumbnail's public URL, or null until the video has been processed. */
  thumbnailUrl: string | null;
  /** One of Catalog's fixed list (`VIDEO_CATEGORIES`). */
  category: string;
  views: number;
  likes: number;
  /** The average of the reviews, or null while there are none. */
  rating: number | null;
  ratingCount: number;
}

/** A video's card (Catalog's `VideoSummary`): in a list, on a shelf, on a channel's page, in "Up next". */
export interface VideoSummary extends VideoBase {
  /** Of the editions on sale, the one with the lowest price. Null when nothing is on sale. */
  cheapestEdition: EditionOnSale | null;
  /** Of the editions on sale, the one with the fewest copies left, the cheaper among equals. Null when nothing is on sale. */
  scarcestEdition: EditionOnSale | null;
}

/** `GET /api/videos/{id}` (Catalog's `VideoDetails`). No edition: the page reads them from `/editions`. */
export interface VideoDetails extends VideoBase {
  description: string;
  /** The HLS master playlist's public URL, or null until the video has been processed. */
  playbackUrl: string | null;
  tags: string[];
  channel: Channel & { subscribers: number };
}

/**
 * Catalog's fixed list of categories (Phase 8a, A9), in its order: a video has one, `Other` by default, and
 * `GET /api/videos?category=` takes one of them. No API lists them.
 */
export const VIDEO_CATEGORIES = [
  'Music',
  'Film and animation',
  'Gaming',
  'Education',
  'Technology',
  'Sports',
  'Travel',
  'Food',
  'Comedy',
  'Other',
] as const;
export type VideoCategory = (typeof VIDEO_CATEGORIES)[number];

/**
 * How `GET /api/videos` can be asked to order: newest; most viewed in the last 7 days, then the higher id, of the
 * videos Community has counts for; fewest copies left (Catalog's `VideoSort`).
 */
export type VideoSort = 'new' | 'popular' | 'scarce';

/** How many ids `GET /api/videos?ids=` takes at once (Catalog's `VideoFilter.MaxIds`); more is a 400 at `ids`. */
export const VIDEO_IDS_MAX = 50;

/**
 * What `GET /api/videos` takes. Every field may be left out. `ids` asks for up to 50 cards by id: the answer keeps
 * that order and leaves out what is not public, and Catalog then ignores `page` and `sort`.
 */
export type VideoListParams = {
  q?: string;
  page?: number;
  pageSize?: number;
  category?: string;
  onSale?: boolean;
  format?: EditionFormat;
  /** Only videos with an edition on sale that has fewer copies left than this, 1 to 10,000: so the scarcest has fewer. */
  copiesLeftUnder?: number;
  ids?: string[];
  sort?: VideoSort;
};

// --- Community (Phase 8a): reactions, subscriptions, the feed. Its problems are `video-not-public` (404),
// `own-channel` (409) and `subscription-limit` (409). ---

export type Reaction = 'like' | 'dislike';

/** `GET /api/videos/{id}/me`: what the signed-in viewer did with this video and its channel. */
export interface VideoMe {
  reaction: Reaction | null;
  subscribed: boolean;
}

/** One channel the viewer follows. `avatarPath` stays null until channels get images. */
export interface SubscribedChannel {
  channelId: string;
  slug: string;
  name: string;
  avatarPath: string | null;
}

/** `GET /api/me/subscriptions`: every channel the viewer follows, by name. */
export interface MySubscriptions {
  items: SubscribedChannel[];
}

/** `GET /api/me/feed`: video ids, newest first; `nextCursor` asks for the next page, null after the last. */
export interface FeedPage {
  items: string[];
  nextCursor: string | null;
}

// --- Community (Phase 8b): comments. Anyone may read them; writing needs a session. Problems: `video-not-public` and
// `not-found` (404), `not-yours` (403), `comments-off` (409), a 400 with `errors.text`, the gateway's 429. ---

/** `POST /api/videos/{id}/comments`: a top comment, or with `parentId` a reply (one to a reply joins its top comment). */
export interface NewComment {
  /** 1 to 2,000 characters once trimmed: `COMMENT_MAX_LENGTH`. Community stores it trimmed. */
  text: string;
  parentId?: string;
}

/** Community's longest comment, counted in UTF-16 units: .NET's `string.Length`, and what `maxLength` counts. */
export const COMMENT_MAX_LENGTH = 2000;

/** Who wrote a comment: a channel's name when they have one (`channelSlug` leads to it), else their profile's name. */
export interface Author {
  id: string;
  name: string;
  /** Null until profiles get images (8c). */
  avatarPath: string | null;
  channelSlug: string | null;
}

/** "top": the pinned comment, then the most liked, then the newest. Community's default is "newest". */
export type CommentSort = 'top' | 'newest';

/** A top comment (`parentId` null) or a reply. `text` is plain text, as the author wrote it. */
export interface Comment {
  id: string;
  videoId: string;
  parentId: string | null;
  text: string;
  author: Author;
  /** Written by the video's creator. */
  byCreator: boolean;
  likes: number;
  /** A top comment's visible replies; 0 for a reply. */
  replies: number;
  pinned: boolean;
  edited: boolean;
  createdAt: string;
  likedByMe: boolean;
}

/**
 * `GET /api/videos/{id}/comments`: one page of top comments, 20 at most. `total` is the video's visible comments,
 * replies included. With comments off: `commentsEnabled` false, no items and `total` 0.
 */
export interface CommentsPage {
  commentsEnabled: boolean;
  total: number;
  items: Comment[];
  nextCursor: string | null;
}

/** `GET /api/comments/{id}/replies`: one page of a top comment's replies, oldest first. */
export interface RepliesPage {
  items: Comment[];
  nextCursor: string | null;
}

export interface PagedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

/** `id` is Inventory's edition id: it is what `POST /api/orders` takes. */
export interface Edition {
  id: string;
  format: string;
  price: number;
  copiesTotal: number;
  copiesLeft: number;
  onSale: boolean;
}

/** The formats Inventory sells (`EditionFormat` in src/Services/Inventory/Editions/Edition.cs). No API lists them. */
export const EDITION_FORMATS = ['Digital', 'Dvd'] as const;
export type EditionFormat = (typeof EDITION_FORMATS)[number];

/** `copies` of an edition: 1 to this (Inventory's `EditionEndpoints.MaxCopies`, and the table's check constraint). */
export const MAX_EDITION_COPIES = 10_000;

/**
 * The largest price Inventory accepts: `EditionEndpoints.MaxPrice`, the most the column `numeric(10,2)` holds. Inventory
 * refuses a larger price, one of 0 or less and one with more than two decimals with a 400 at `price` (`ValidatePrice`);
 * the form checks the same rules first.
 */
export const MAX_EDITION_PRICE = 99_999_999.99;

/**
 * An edition as Inventory holds it (`EditionResponse`): the answer of every write to an edition. Catalog's `Edition`
 * above is a copy of part of this that follows about two seconds later.
 */
export interface CreatorEdition {
  id: string;
  videoId: string;
  creatorId: string;
  format: string;
  price: number;
  copiesTotal: number;
  /** Copies nobody holds: down on a reserve, up when a reservation is released or expires, 0 once the sale ended. */
  copiesLeft: number;
  /** Copies paid for: the last copy number handed out. */
  copiesSold: number;
  /** When the first copy was reserved. From then on the price and the number of copies are fixed. Never cleared. */
  lockedAt: string | null;
  /** When the creator ended the sale. Final. */
  endedAt: string | null;
}

/** Where an edition's sale is, as Inventory names it in `GET /api/me/editions` (`MyEditionResponse.State`). */
export type MyEditionState = 'OnSale' | 'SoldOut' | 'SaleEnded';

/**
 * One of my editions with the figures only its creator sees (`GET /api/me/editions`, Inventory's `MyEditionResponse`).
 * Every figure is Inventory's own, read when the list is asked for.
 */
export interface MyEdition {
  id: string;
  videoId: string;
  format: string;
  price: number;
  copiesTotal: number;
  /** Copies nobody holds: a buyer can reserve one now. 0 once the sale has ended. */
  copiesLeft: number;
  /** Copies reserved and not paid for yet. Still counted after the sale ended: those buyers keep their copy. */
  copiesHeld: number;
  /** Copies sold: reservations confirmed after the buyer's payment succeeded, each with its copy number. */
  copiesSold: number;
  /** `copiesSold × price`, worked out by Inventory: "test revenue" in E-4, docs/requirements.md (ADR 0038). */
  revenue: number;
  state: MyEditionState;
  /** Inventory's PATCH would change the price and the copies: no copy was ever reserved and the sale runs (E-2). */
  canChange: boolean;
  createdAt: string;
  /** When the first copy was reserved. From then on the price and the number of copies are fixed. */
  lockedAt: string | null;
  /** When the creator ended the sale. Final. */
  endedAt: string | null;
}

/** `GET /api/me/editions?videoId=`: my editions, newest first, and Inventory's sums over them. */
export interface MyEditions {
  editions: MyEdition[];
  totals: { copiesSold: number; revenue: number };
}

/** `POST /api/editions` (Inventory's `CreateEditionRequest`). The creator is the token's subject. */
export interface NewEdition {
  videoId: string;
  format: EditionFormat;
  price: number;
  copies: number;
}

/** `PATCH /api/editions/{id}` (Inventory's `UpdateEditionRequest`): at least one of the two. */
export interface EditionChange {
  price?: number;
  copies?: number;
}

/** `GET /api/editions/{id}/copies` (Inventory's `CopyResponse`): one sold copy. `ownerId` is the buyer's user id. */
export interface EditionCopy {
  number: number;
  ownerId: string;
  assignedAt: string;
}

export type OrderStatus = 'Reserved' | 'Paying' | 'Completed' | 'Expired' | 'Failed' | 'Refunding' | 'Refunded';

/** The statuses an order never leaves, so the order page stops polling. `Refunding` is not one: `Refunded` follows. */
export const FINAL_STATUSES: readonly OrderStatus[] = ['Completed', 'Expired', 'Failed', 'Refunded'];

export interface Order {
  id: string;
  editionId: string;
  videoId: string;
  format: string;
  price: number;
  status: OrderStatus;
  reservedUntil: string;
  checkoutUrl: string | null;
  copyNumber: number | null;
}

export interface MyCopy {
  orderId: string;
  editionId: string;
  videoId: string;
  format: string;
  copyNumber: number;
  price: number;
  completedAt: string;
}

/** `GET /api/me/videos`: the creator's own videos, in every status. */
export interface MyVideo {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  publishedAt: string | null;
  thumbnailUrl: string | null;
}

/**
 * `GET /api/me/videos/{id}` (Catalog's `MyVideoDetails`): one of my videos in any status, a draft included, read
 * straight from Catalog's database. Someone else's video is a 404, as an unknown id is.
 */
export interface MyVideoDetails extends MyVideo {
  description: string;
  durationSeconds: number;
  playbackUrl: string | null;
}

/** `PATCH /api/videos/{id}` (Catalog's `UpdateVideoRequest`): a field left out stays as it is. */
export interface VideoChange {
  title?: string;
  description?: string;
}

/** Catalog's limits for a video's text, on create and on change (`Video.TitleMaxLength`, `Video.DescriptionMaxLength`). */
export const VIDEO_TITLE_MAX = 120;
export const VIDEO_DESCRIPTION_MAX = 5000;

export type UploadStatus = 'Uploading' | 'Processing' | 'Published' | 'Failed' | 'Expired';

/** The statuses an upload never leaves, so the studio stops polling. */
export const TERMINAL_UPLOAD_STATUSES: readonly UploadStatus[] = ['Published', 'Failed', 'Expired'];

/** `GET /api/me/uploads`: the latest upload of each video. */
export interface UploadSummary {
  id: string;
  videoId: string;
  fileName: string;
  sizeBytes: number;
  status: UploadStatus;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A part S3 already has. `eTag` is quoted, as S3 sends it. */
export interface UploadedPart {
  partNumber: number;
  eTag: string;
  size: number;
}

/** A presigned PUT URL for one part. `size` is the exact slice it accepts: smaller for the last part. */
export interface PartUrl {
  partNumber: number;
  url: string;
  size: number;
}

/** `GET /api/uploads/{id}` (Media's `UploadResponse`): what S3 has, and URLs for what it lacks. */
export interface UploadState {
  id: string;
  videoId: string;
  fileName: string;
  sizeBytes: number;
  status: UploadStatus;
  failureReason: string | null;
  partSize: number;
  partCount: number;
  uploadedParts: UploadedPart[];
  partUrls: PartUrl[];
  partUrlsExpireAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `POST /api/downloads`: a presigned link to the original file. */
export interface DownloadLink {
  url: string;
  expiresAt: string;
  fileName: string;
}

/** What `POST /api/orders` takes for a DVD: where to send it, and the pin the buyer dropped. */
export interface DeliveryDetails {
  address: string;
  latitude: number;
  longitude: number;
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface Warehouse {
  name: string;
  latitude: number;
  longitude: number;
}

export type ShipmentStatus = 'Preparing' | 'PickedUp' | 'InTransit' | 'Delivered';

/** One point of the courier's path. `seq` grows by one per tick and is what a client orders and de-duplicates by. */
export interface Position {
  seq: number;
  status: ShipmentStatus;
  latitude: number;
  longitude: number;
  recordedAt: string;
}

/** The hub's `position` message: a `Position` and the shipment it belongs to. */
export interface PositionMessage extends Position {
  shipmentId: string;
}

/** `GET /api/me/shipments` (Delivery's `ShipmentSummary`), newest first. */
export interface ShipmentSummary {
  id: string;
  orderId: string;
  copyNumber: number;
  videoId: string;
  status: ShipmentStatus;
  createdAt: string;
  deliveredAt: string | null;
}

/** `GET /api/shipments/{id}` and the hub's `Track` answer. `path` is every stored position, oldest first. */
export interface ShipmentDetails {
  id: string;
  orderId: string;
  copyNumber: number;
  videoId: string;
  status: ShipmentStatus;
  address: string;
  destination: GeoPoint;
  warehouse: Warehouse;
  lastPosition: Position | null;
  path: Position[];
  createdAt: string;
  pickedUpAt: string | null;
  deliveredAt: string | null;
}
