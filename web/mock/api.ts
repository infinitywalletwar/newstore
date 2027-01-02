import {
  COMMENT_MAX_LENGTH,
  VIDEO_CATEGORIES,
  type DeliveryDetails,
  type Reaction,
  type SessionUser,
} from '../src/api/models.ts';
import { coverSvg } from './cover.ts';
import {
  MOCK_USER_ID,
  NO_STATS,
  WAREHOUSE,
  catalogEditions,
  catalogVideos,
  currentOrder,
  currentUpload,
  editionCopies,
  editionResponse,
  fewestCopiesLeft,
  isAnotherCreatorsEdition,
  myEditions,
  myVideoDetails,
  myVideoSummary,
  newUpload,
  reserveCopy,
  shipmentSummary,
  shipments,
  uploadSummary,
  videoDetails,
  videoSummary,
  type CatalogVideo,
  type MockComment,
  type MockEdition,
  type MockOrder,
  type World,
} from './world.ts';

/** What a visitor can switch with `?mock=` in the address (README.md, "The mock API"). */
export type Flag =
  | 'signed-out'
  | 'empty'
  | 'error'
  | 'slow'
  | 'no-channel'
  | 'reserved'
  | 'catalog-down'
  | 'community-down'
  | 'payment-refused'
  | 'hold-too-short';
export const FLAGS: readonly Flag[] = [
  'signed-out',
  'empty',
  'error',
  'slow',
  'no-channel',
  'reserved',
  'catalog-down',
  'community-down',
  'payment-refused',
  'hold-too-short',
];

export interface MockRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  flags: ReadonlySet<Flag>;
  /** The JSON body, parsed, when there was one. */
  body: unknown;
}

export interface MockResponse {
  status: number;
  headers?: Record<string, string>;
  /** An object is sent as JSON, a string as it is. */
  body?: unknown;
  /** Replaces the visitor's flags (the sign-in and the sign-out do this). */
  flags?: Flag[];
}

const USER: SessionUser = {
  isAuthenticated: true,
  sub: MOCK_USER_ID,
  name: 'Ada Buyer',
  logoutUrl: '/auth/logout?sid=mock',
};
const PAGE_SIZE = 20;

const json = (body: unknown, status = 200): MockResponse => ({ status, body });
const problem = (status: number, slug: string, title: string): MockResponse => ({
  status,
  headers: { 'Content-Type': 'application/problem+json' },
  body: { type: `urn:newstore:problem:${slug}`, title, status },
});
const notFound = (title = 'Not found.') => problem(404, 'not-found', title);
/** ASP.NET Core's `ValidationProblem` with Catalog's type (`Problems.Validation`): a 400 with messages by field. */
const validation = (errors: Record<string, string[]>): MockResponse => ({
  status: 400,
  headers: { 'Content-Type': 'application/problem+json' },
  body: {
    type: 'urn:newstore:problem:validation',
    title: 'One or more validation errors occurred.',
    status: 400,
    errors,
  },
});

/** Catalog's `ChannelEndpoints.Validate`. JavaScript's `$` is the end of the text, as .NET's `\z` is. */
function channelErrors(body: { name?: unknown; slug?: unknown }): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length === 0 || name.length > 80) {
    errors['name'] = ['name must be 1 to 80 characters.'];
  }
  if (typeof body.slug !== 'string' || !/^[a-z0-9-]{3,40}$/.test(body.slug)) {
    errors['slug'] = ['slug must be 3 to 40 characters: lower-case letters, digits and hyphens.'];
  }
  return errors;
}
/** Catalog's `VideoEndpoints.Validate` for a change: the rules of create for each field sent, and at least one field. */
function videoChangeErrors(body: { title?: unknown; description?: unknown }): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  if (body.title === undefined && body.description === undefined) {
    errors['request'] = ['title or description is required.'];
  }
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (body.title !== undefined && (title.length === 0 || title.length > 120)) {
    errors['title'] = ['title must be 1 to 120 characters.'];
  }
  if (typeof body.description === 'string' && body.description.length > 5000) {
    errors['description'] = ['description must be at most 5000 characters.'];
  }
  return errors;
}
/** Catalog's `ChannelEndpoints.Validate` for a change: the rules of open for each field sent, and at least one field. */
function channelChangeErrors(body: { name?: unknown; description?: unknown }): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  if (body.name === undefined && body.description === undefined) {
    errors['request'] = ['name or description is required.'];
  }
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (body.name !== undefined && (name.length === 0 || name.length > 80)) {
    errors['name'] = ['name must be 1 to 80 characters.'];
  }
  if (typeof body.description === 'string' && body.description.length > 1000) {
    errors['description'] = ['description must be at most 1000 characters.'];
  }
  return errors;
}
/** Catalog's `Paging.Validate`: `page` from 1, `pageSize` 1 to 100 (20 when it is not given). */
function paging(query: URLSearchParams): { page: number; pageSize: number } | { errors: Record<string, string[]> } {
  const page = query.has('page') ? Number(query.get('page')) : 1;
  const pageSize = query.has('pageSize') ? Number(query.get('pageSize')) : PAGE_SIZE;
  const errors: Record<string, string[]> = {};
  if (!(page >= 1)) {
    errors['page'] = ['page must be 1 or more.'];
  }
  if (!(pageSize >= 1 && pageSize <= 100)) {
    errors['pageSize'] = ['pageSize must be between 1 and 100.'];
  }
  return Object.keys(errors).length > 0 ? { errors } : { page: Math.floor(page), pageSize: Math.floor(pageSize) };
}

const MAX_COPIES = 10_000;
const FORMATS = ['Digital', 'Dvd'];

// Catalog's `VideoFilter`: `sort` takes `new`, `scarce` and `popular`.
const SORTS = ['new', 'popular', 'scarce'];
const MAX_IDS = 50;
const MAX_COPIES_LEFT_UNDER = 10_000;
/** Community refuses a 1,001st subscription (`subscription-limit`). */
const MAX_SUBSCRIPTIONS = 1_000;

/**
 * Catalog's `GET /videos` (Phase 8a): the videos that pass every filter given, in the order asked, or the validation
 * problem's messages. With `ids` the other filters still apply (`VideoQueries.ListAsync`), then the cards of the ids
 * that passed come in the order asked, each once, as one page, without `page` and `sort`.
 */
function listVideos(world: World, query: URLSearchParams): CatalogVideo[] | { errors: Record<string, string[]> } {
  const errors: Record<string, string[]> = {};
  const category = query.get('category');
  const format = query.get('format');
  const sort = query.get('sort');
  const ids = query.get('ids')?.split(',');
  // Digits only, as Catalog parses it (`NumberStyles.None`): no sign, no space, no decimal point.
  const copiesLeftUnder = query.get('copiesLeftUnder');
  const under = copiesLeftUnder !== null && /^[0-9]+$/.test(copiesLeftUnder) ? Number(copiesLeftUnder) : NaN;
  if (copiesLeftUnder !== null && !(under >= 1 && under <= MAX_COPIES_LEFT_UNDER)) {
    errors['copiesLeftUnder'] = [`copiesLeftUnder must be a whole number from 1 to ${MAX_COPIES_LEFT_UNDER}.`];
  }
  if (category !== null && !(VIDEO_CATEGORIES as readonly string[]).includes(category)) {
    errors['category'] = [`category must be one of: ${VIDEO_CATEGORIES.join(', ')}.`];
  }
  if (format !== null && !FORMATS.includes(format)) {
    errors['format'] = [`format must be one of: ${FORMATS.join(', ')}.`];
  }
  if (sort !== null && !SORTS.includes(sort)) {
    errors['sort'] = [`sort must be one of: ${SORTS.join(', ')}.`];
  }
  if (ids && ids.length > MAX_IDS) {
    errors['ids'] = [`ids takes at most ${MAX_IDS} ids.`];
  }
  if (Object.keys(errors).length > 0) {
    return { errors };
  }
  const q = (query.get('q') ?? '').trim().toLowerCase();
  // `scarce` lists only what is on sale; with `ids` the sort, and so this filter, does not apply.
  const onSale = query.get('onSale') === 'true' || (sort === 'scarce' && !ids);
  const found = catalogVideos(world).filter(
    (v) =>
      (v.title.toLowerCase().includes(q) || v.channel.name.toLowerCase().includes(q)) &&
      (category === null || v.category === category) &&
      (!onSale || v.cheapestEdition !== null) &&
      (format === null || catalogEditions(world, v.id)?.some((e) => e.onSale && e.format === format)) &&
      // An edition with fewer copies exists exactly when the scarcest one, which the card names, has fewer.
      (copiesLeftUnder === null || (v.scarcestEdition !== null && v.scarcestEdition.copiesLeft < under)),
  );
  if (ids) {
    return [...new Set(ids)].flatMap((id) => found.filter((v) => v.id === id));
  }
  // Catalog's list is newest first already (`sort=new` and no sort alike). `popular` keeps only the videos Community
  // has counts for, the most views of the last seven days first, then the higher id (Catalog's `VideoQueries`);
  // `scarce` reorders the list, newest first on a tie.
  if (sort === 'popular') {
    const lastWeek = (id: string) => world.stats.get(id)?.viewsLast7Days ?? 0;
    return found
      .filter((v) => world.stats.has(v.id))
      .sort((a, b) => lastWeek(b.id) - lastWeek(a.id) || b.id.localeCompare(a.id));
  }
  if (sort === 'scarce') {
    return found.sort((a, b) => fewestCopiesLeft(world, a.id) - fewestCopiesLeft(world, b.id));
  }
  return found;
}

/** Catalog's `GET /videos/{id}/related`: the same channel, newest first, then the same category by views; 12 at most. */
function relatedVideos(world: World, video: CatalogVideo): CatalogVideo[] {
  const others = catalogVideos(world).filter((v) => v.id !== video.id);
  const sameChannel = others.filter((v) => v.channel.id === video.channel.id);
  const sameCategory = others
    .filter((v) => v.channel.id !== video.channel.id && v.category === video.category)
    .sort((a, b) => b.views - a.views);
  return [...sameChannel, ...sameCategory].slice(0, 12);
}

/** The largest price the column `numeric(10,2)` holds: Inventory's `EditionEndpoints.MaxPrice`. */
const MAX_PRICE = 99_999_999.99;

/**
 * Inventory's two `Validate` methods share these rules: a price above 0, at most 99,999,999.99 and with at most two
 * decimals (`ValidatePrice`), and 1 to 10,000 copies.
 */
function priceAndCopiesErrors(body: { price?: unknown; copies?: unknown }): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  if (typeof body.price === 'number') {
    if (body.price <= 0) {
      errors['price'] = ['price must be greater than 0.'];
    } else if (body.price > MAX_PRICE) {
      errors['price'] = [`price must be at most ${MAX_PRICE}.`];
    } else if (Math.round(body.price * 100) / 100 !== body.price) {
      // A JavaScript number, where Inventory has a decimal: rounded to cents and back, a price with two decimals comes
      // back the same (19.99 included, mock/api.test.ts) and one with three does not.
      errors['price'] = ['price must have at most two decimal places.'];
    }
  }
  if (typeof body.copies === 'number' && (body.copies < 1 || body.copies > MAX_COPIES)) {
    errors['copies'] = [`copies must be between 1 and ${MAX_COPIES}.`];
  }
  return errors;
}

/**
 * Inventory's `AuthorizeCreatorAsync`: the edition, or the answer to send instead. 404 for an unknown edition, 403 for
 * another creator's, and both before the request's body is looked at.
 */
function ownEdition(world: World, id: string): MockEdition | MockResponse {
  const own = world.inventory.get(id);
  if (own) {
    return own;
  }
  return isAnotherCreatorsEdition(world, id)
    ? problem(403, 'not-your-edition', 'This edition belongs to another creator.')
    : notFound('Edition not found.');
}
const isRefusal = <T extends object>(result: T | MockResponse): result is MockResponse => 'status' in result;

/** Community's 404 for a video it holds no public copy of. */
const videoNotPublic = () => problem(404, 'video-not-public', 'This video is not public.');

/**
 * Community's reaction write: the visitor's like, dislike or none (`null`) on a public video, and the like count moved
 * by the difference, as its counter rule does. A repeat changes nothing. 204, or 404 `video-not-public`.
 */
function react(world: World, videoId: string, value: Reaction | null): MockResponse {
  if (!catalogVideos(world).some((v) => v.id === videoId)) {
    return videoNotPublic();
  }
  const before = world.reactions.get(videoId) ?? null;
  const stats = world.stats.get(videoId) ?? NO_STATS;
  const likes = stats.likes + (value === 'like' ? 1 : 0) - (before === 'like' ? 1 : 0);
  world.stats.set(videoId, { ...stats, likes });
  if (value) {
    world.reactions.set(videoId, value);
  } else {
    world.reactions.delete(videoId);
  }
  return { status: 204 };
}

const NOT_OUR_CURSOR = 'cursor is not one this service made.';
const newestFirst = (a: MockComment, b: MockComment) =>
  b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
/** Community's "top": the pinned comment, then the most liked, then the newest. */
const topFirst = (a: MockComment, b: MockComment) =>
  Number(b.pinned) - Number(a.pinned) || b.likes - a.likes || newestFirst(a, b);

/**
 * The offset in a cursor the mock made, `<kind>-<n>` (Community's cursors are opaque keysets; an offset is enough
 * here). 0 without one, null for one it did not make or made for another kind, as a `top` cursor sent with `newest`.
 */
function offsetOf(cursor: string | null, kind: string): number | null {
  if (cursor === null) {
    return 0;
  }
  const [, made, offset] = /^(\w+)-(\d+)$/.exec(cursor) ?? [];
  return made === kind ? Number(offset) : null;
}

/** A comment as Community answers it: with its count of replies and the visitor's like. */
const shown = (world: World, c: MockComment) => ({
  ...c,
  replies: world.comments.filter((r) => r.parentId === c.id).length,
  likedByMe: false,
});

/** Community's page of `comments` from `from`, each as it is shown, and the cursor of the next page. */
function commentPage(world: World, comments: MockComment[], from: number, kind: string) {
  const items = comments.slice(from, from + PAGE_SIZE).map((c) => shown(world, c));
  return { items, nextCursor: from + PAGE_SIZE < comments.length ? `${kind}-${from + PAGE_SIZE}` : null };
}

const commentsOff = () => problem(409, 'comments-off', 'Comments are turned off for this video.');
const notYours = () => problem(403, 'not-yours', 'This comment is not yours.');

/** Community's rule for a comment's text: 1 to 2,000 characters once trimmed. The trimmed text, or the 400. */
function commentText(body: unknown): string | MockResponse {
  const { text } = (body ?? {}) as { text?: unknown };
  const trimmed = typeof text === 'string' ? text.trim() : '';
  return trimmed.length > 0 && trimmed.length <= COMMENT_MAX_LENGTH
    ? trimmed
    : validation({ text: [`text must be 1 to ${COMMENT_MAX_LENGTH} characters.`] });
}

/**
 * A comment a call names by id, as Community finds it first: 404 when it is deleted or its video is not public, 409
 * when the video's comments are off.
 */
function commentOf(world: World, id: string): MockComment | MockResponse {
  const comment = world.comments.find((c) => c.id === id);
  if (!comment || !catalogVideos(world).some((v) => v.id === comment.videoId)) {
    return notFound('Comment not found.');
  }
  return world.commentsOff.has(comment.videoId) ? commentsOff() : comment;
}

const redirect = (location: string, flags?: Flag[]): MockResponse => ({
  status: 302,
  headers: { Location: location },
  flags,
});

type Handler = (request: MockRequest, params: string[], world: World) => MockResponse;

/** `signedIn(handler)`: the gateway's 401 for a call that needs a session. */
const signedIn =
  (handler: Handler): Handler =>
  (request, params, world) =>
    request.flags.has('signed-out')
      ? problem(401, 'unauthorized', 'Sign in to continue.')
      : handler(request, params, world);

/**
 * `community(handler)`: with `?mock=community-down` the gateway answers 503 for Community's calls, as when the service
 * is stopped. Catalog's own calls, the cards' counts included, still answer.
 */
const community =
  (handler: Handler): Handler =>
  (request, params, world) =>
    request.flags.has('community-down')
      ? problem(503, 'unavailable', 'The service is not available. Try again in a moment.')
      : handler(request, params, world);

/** `list(handler)`: with `?mock=empty` every list is empty. */
const list =
  (handler: Handler): Handler =>
  (request, params, world) =>
    request.flags.has('empty') ? json([]) : handler(request, params, world);

const COMMENTS_PER_MINUTE = 10;
/**
 * `limited(handler)`: the gateway's `comment` limit (the plan's decision 17), 10 a minute per user, then its 429. It
 * counts every call it lets through, whatever the service answers.
 */
const limited =
  (handler: Handler): Handler =>
  (request, params, world) => {
    world.commentTimes = world.commentTimes.filter((time) => world.now() - time < 60_000);
    if (world.commentTimes.length >= COMMENTS_PER_MINUTE) {
      return problem(429, 'too-many-requests', 'Too many requests. Try again in a moment.');
    }
    world.commentTimes.push(world.now());
    return handler(request, params, world);
  };

/**
 * Every endpoint the app calls, in the order src/api/endpoints.ts lists them. A route is `'METHOD /path/with/:params'`;
 * each `:param` matches one path segment and arrives in `params`.
 */
const ROUTES: [string, Handler][] = [
  // --- The gateway's own: the session (ADR 0015). Signed out is a normal 200. ---
  ['GET /auth/user', (request) => json(request.flags.has('signed-out') ? { isAuthenticated: false } : USER)],
  // The real sign-in goes through Keycloak; here it just flips the flag and comes back. `mock` is dropped from the
  // address it returns to: `/studio?mock=signed-out` would sign the visitor out again, and the guard would loop.
  [
    'GET /auth/login',
    (request) => {
      const back = new URL(request.query.get('returnUrl') ?? '/', 'http://localhost');
      back.searchParams.delete('mock');
      return redirect(
        back.pathname + back.search,
        [...request.flags].filter((f) => f !== 'signed-out'),
      );
    },
  ],
  ['GET /auth/logout', (request) => redirect('/', [...request.flags, 'signed-out'])],

  // --- Catalog ---
  [
    'GET /api/videos',
    (request, _params, world) => {
      const paged = paging(request.query);
      const found = listVideos(world, request.query);
      if ('errors' in paged || 'errors' in found) {
        return validation({ ...('errors' in paged ? paged.errors : {}), ...('errors' in found ? found.errors : {}) });
      }
      if (request.flags.has('empty')) {
        return json({ items: [], ...paged, total: 0 });
      }
      // `ids` is one page of exactly what was asked, with Catalog's page size for it (`ByIdsAsync`: `MaxIds`).
      if (request.query.has('ids')) {
        return json({ items: found.map(videoSummary), page: 1, pageSize: MAX_IDS, total: found.length });
      }
      const items = found.slice((paged.page - 1) * paged.pageSize, paged.page * paged.pageSize).map(videoSummary);
      return json({ items, ...paged, total: found.length });
    },
  ],
  // Catalog's (Phase 8a): up to 8 distinct titles that start with the text, whatever the case; none under 2 characters.
  [
    'GET /api/search/suggest',
    list((request, _params, world) => {
      const q = (request.query.get('q') ?? '').trim().toLowerCase();
      const titles = q.length < 2 ? [] : catalogVideos(world).map((v) => v.title);
      return json([...new Set(titles.filter((t) => t.toLowerCase().startsWith(q)))].slice(0, 8));
    }),
  ],
  // Public, as Catalog's: the channel and one page of its published videos, newest first. A channel with no videos is
  // still a channel (`quiet-room`, or any channel under `?mock=empty`); an unknown slug is a 404.
  [
    'GET /api/channels/:slug',
    (request, [slug], world) => {
      const paged = paging(request.query);
      if ('errors' in paged) {
        return validation(paged.errors);
      }
      const channel = world.channels.find((c) => c.slug === slug);
      if (!channel) {
        return notFound('Channel not found.');
      }
      const onSale = request.query.get('onSale') === 'true';
      const videos = request.flags.has('empty')
        ? []
        : catalogVideos(world).filter((v) => v.channel.slug === slug && (!onSale || v.cheapestEdition !== null));
      const items = videos.slice((paged.page - 1) * paged.pageSize, paged.page * paged.pageSize).map(videoSummary);
      const { id, name, description } = channel;
      const subscribers = world.subscribers.get(id) ?? 0;
      return json({ id, name, slug, description, subscribers, videos: { items, ...paged, total: videos.length } });
    },
  ],
  [
    'POST /api/channels',
    signedIn((request, _params, world) => {
      const body = (request.body ?? {}) as { name?: unknown; slug?: unknown; description?: unknown };
      const errors = channelErrors(body);
      if (Object.keys(errors).length > 0) {
        return validation(errors);
      }
      // Only the `no-channel` visitor has none; everybody else already opened theirs. Catalog's unique indexes decide.
      if (!request.flags.has('no-channel')) {
        return problem(409, 'channel-exists', 'You already have a channel.');
      }
      const slug = body.slug as string;
      if (world.channels.some((c) => c.slug === slug)) {
        return problem(409, 'slug-taken', 'This slug is taken.');
      }
      const channel = {
        id: `c-new-${world.nextId++}`,
        name: (body.name as string).trim(),
        slug,
        description: typeof body.description === 'string' ? body.description : '',
        createdAt: new Date(world.now()).toISOString(),
      };
      world.channels.push(channel);
      world.myChannelId = channel.id;
      // The visitor has a channel now: the flag goes, so the next video is created.
      const { createdAt: _createdAt, ...opened } = channel;
      return {
        ...json(opened, 201),
        headers: { Location: `/channels/${slug}` },
        flags: [...request.flags].filter((f) => f !== 'no-channel'),
      };
    }),
  ],
  [
    'POST /api/videos',
    signedIn((request, _params, world) => {
      if (request.flags.has('no-channel')) {
        return problem(409, 'no-channel', 'Open a channel before you add a video.');
      }
      const { title, description } = request.body as { title: string; description?: unknown };
      const video = {
        id: `s-new-${world.nextId++}`,
        title,
        description: typeof description === 'string' ? description : '',
        status: 'Draft',
        createdAt: new Date(world.now()).toISOString(),
        publishedAt: null,
        thumbnailUrl: null,
      };
      world.myVideos.unshift(video);
      return json(myVideoSummary(video), 201);
    }),
  ],
  // Catalog's: only the fields sent change. Another creator's video is a 403, an unknown id a 404.
  [
    'PATCH /api/videos/:id',
    signedIn((request, [id], world) => {
      const body = (request.body ?? {}) as { title?: unknown; description?: unknown };
      const errors = videoChangeErrors(body);
      if (Object.keys(errors).length > 0) {
        return validation(errors);
      }
      const video = world.myVideos.find((v) => v.id === id);
      if (!video) {
        return world.videos.some((v) => v.id === id)
          ? problem(403, 'not-your-video', 'This video belongs to another creator.')
          : notFound('Video not found.');
      }
      if (typeof body.title === 'string') {
        video.title = body.title.trim();
      }
      if (typeof body.description === 'string') {
        video.description = body.description;
      }
      return json(myVideoDetails(video));
    }),
  ],
  [
    'GET /api/videos/:id',
    (_request, [id], world) => {
      const video = catalogVideos(world).find((v) => v.id === id);
      return video ? json(videoDetails(video)) : notFound('Video not found.');
    },
  ],
  [
    'GET /api/videos/:id/related',
    list((_request, [id], world) => {
      const video = catalogVideos(world).find((v) => v.id === id);
      return video ? json(relatedVideos(world, video).map(videoSummary)) : notFound('Video not found.');
    }),
  ],
  // A draft is a 404 here as on the video itself, its creator's own included (Catalog's EditionEndpoints).
  [
    'GET /api/videos/:id/editions',
    (request, [id], world) => {
      const editions = catalogEditions(world, id ?? '');
      return editions ? json(request.flags.has('empty') ? [] : editions) : notFound('Video not found.');
    },
  ],

  // --- Inventory: an edition as its creator manages it. The gateway asks for a session on every one of these. ---
  [
    'POST /api/editions',
    signedIn((request, _params, world) => {
      const body = (request.body ?? {}) as { videoId?: unknown; format?: unknown; price?: unknown; copies?: unknown };
      const errors: Record<string, string[]> = {};
      if (typeof body.videoId !== 'string' || body.videoId === '') {
        errors['videoId'] = ['videoId is required.'];
      }
      const format = FORMATS.find(
        (f) => typeof body.format === 'string' && f.toLowerCase() === body.format.toLowerCase(),
      );
      if (!format) {
        errors['format'] = [`format must be one of: ${FORMATS.join(', ')}.`];
      }
      // `CreateEditionRequest` has a `decimal` price and an `int` copies: Inventory reads a missing one as 0 and refuses
      // it. A null price is refused too (Inventory refuses it while reading the body, with a 400 that names no field).
      Object.assign(errors, priceAndCopiesErrors({ price: body.price ?? 0, copies: body.copies ?? 0 }));
      if (Object.keys(errors).length > 0) {
        return validation(errors);
      }
      // `?mock=catalog-down`: Inventory cannot ask Catalog who owns the video.
      if (request.flags.has('catalog-down')) {
        return problem(503, 'dependency-unavailable', 'The catalog is not reachable. Try again shortly.');
      }
      const videoId = body.videoId as string;
      const mine = world.myVideos.find((v) => v.id === videoId);
      if (!mine) {
        return world.videos.some((v) => v.id === videoId)
          ? problem(403, 'not-your-video', 'This video belongs to another creator.')
          : validation({ videoId: ['videoId names no video.'] });
      }
      if (mine.status !== 'Published') {
        return problem(
          409,
          'video-not-published',
          'Publish the video before you create editions of it: a draft cannot be sold.',
        );
      }
      const copies = body.copies as number;
      const edition: MockEdition = {
        id: `${videoId}-e${world.nextId++}`,
        videoId,
        creatorId: MOCK_USER_ID,
        format: format!,
        price: typeof body.price === 'number' ? body.price : 0,
        copiesTotal: copies,
        copiesLeft: copies,
        copiesHeld: 0,
        copiesSold: 0,
        createdAt: new Date(world.now()).toISOString(),
        lockedAt: null,
        endedAt: null,
      };
      world.inventory.set(edition.id, edition);
      return { ...json(editionResponse(edition), 201), headers: { Location: `/editions/${edition.id}` } };
    }),
  ],
  [
    'GET /api/editions/:id/copies',
    signedIn((_request, [id], world) => {
      const edition = ownEdition(world, id ?? '');
      return isRefusal(edition) ? edition : json(editionCopies(world, edition));
    }),
  ],
  [
    'PATCH /api/editions/:id',
    signedIn((request, [id], world) => {
      const edition = ownEdition(world, id ?? '');
      if (isRefusal(edition)) {
        return edition;
      }
      const body = (request.body ?? {}) as { price?: unknown; copies?: unknown };
      const price = typeof body.price === 'number' ? body.price : undefined;
      const copies = typeof body.copies === 'number' ? body.copies : undefined;
      const errors = priceAndCopiesErrors({ price, copies });
      if (price === undefined && copies === undefined) {
        errors['request'] = ['price or copies is required.'];
      }
      if (Object.keys(errors).length > 0) {
        return validation(errors);
      }
      // `?mock=reserved`: a buyer reserves a copy between the page's read and this write, the race Inventory's
      // conditional UPDATE decides (ADR 0010). The change is refused, and the next read shows the edition locked.
      if (request.flags.has('reserved') && edition.endedAt === null && edition.copiesLeft > 0) {
        reserveCopy(world, edition);
      }
      if (edition.endedAt !== null) {
        return problem(409, 'sale-ended', "This edition's sale has ended.");
      }
      if (edition.lockedAt !== null) {
        return problem(409, 'edition-locked', 'The price and the number of copies are fixed once a copy is reserved.');
      }
      // Unlocked means nothing was ever reserved, so the copies left follow the total.
      edition.price = price ?? edition.price;
      edition.copiesTotal = copies ?? edition.copiesTotal;
      edition.copiesLeft = copies ?? edition.copiesLeft;
      return json(editionResponse(edition));
    }),
  ],
  [
    'POST /api/editions/:id/end-sale',
    signedIn((_request, [id], world) => {
      const edition = ownEdition(world, id ?? '');
      if (isRefusal(edition)) {
        return edition;
      }
      // Once: a second call changes nothing and still answers 200.
      if (edition.endedAt === null) {
        edition.endedAt = new Date(world.now()).toISOString();
        edition.copiesLeft = 0;
      }
      return json(editionResponse(edition));
    }),
  ],

  // --- Orders ---
  [
    'POST /api/orders',
    signedIn((request, _params, world) => {
      const { editionId, delivery } = request.body as { editionId: string; delivery?: DeliveryDetails };
      // The visitor may buy a copy of their own edition, as on the real stack: the reserve locks it.
      const own = world.inventory.get(editionId);
      const edition = [...world.editions.values()].flat().find((e) => e.id === editionId);
      const sold = own ?? edition;
      if (!sold) {
        return notFound();
      }
      if ((own ? own.endedAt !== null : !edition?.onSale) || sold.copiesLeft <= 0) {
        return problem(409, 'sold-out', 'Sold out.');
      }
      if (sold.format === 'Dvd' && !delivery) {
        return problem(400, 'delivery-required', 'A DVD needs a delivery address and a pin.');
      }
      if (own) {
        reserveCopy(world, own);
      } else if (edition) {
        edition.copiesLeft--;
        edition.onSale = edition.copiesLeft > 0;
      }
      const order: MockOrder = {
        id: `order-${world.nextId++}`,
        editionId,
        videoId: editionId.slice(0, editionId.lastIndexOf('-')),
        format: sold.format,
        price: sold.price,
        status: 'Reserved',
        reservedUntil: new Date(world.now() + 10 * 60 * 1000).toISOString(),
        checkoutUrl: null,
        copyNumber: null,
      };
      world.orders.set(order.id, order);
      return json(order, 201);
    }),
  ],
  [
    'GET /api/orders/:id',
    signedIn((_request, [id], world) => {
      const order = currentOrder(world, id ?? '');
      if (!order) {
        return notFound();
      }
      const { paidAt: _paidAt, frozen: _frozen, ...body } = order;
      return json(body);
    }),
  ],
  [
    'POST /api/orders/:id/pay',
    signedIn((request, [id], world) => {
      const order = world.orders.get(id ?? '');
      if (!order) {
        return notFound();
      }
      if (order.status !== 'Reserved') {
        return problem(409, 'not-payable', 'This order can no longer be paid.');
      }
      // `?mock=payment-refused` and `?mock=hold-too-short`: Payments refuses to open the checkout, and Orders closes the
      // order before it answers 409 (#322): Failed after a refusal, Expired with `too-late-to-pay` when the hold is too
      // short for a payment session. Orders also gives the copy back; the mock leaves the edition's count as it is.
      if (request.flags.has('payment-refused')) {
        order.status = 'Failed';
        return problem(409, 'payment-refused', 'The payment could not be started. The copy went back on sale.');
      }
      if (request.flags.has('hold-too-short')) {
        order.status = 'Expired';
        return problem(
          409,
          'too-late-to-pay',
          'Too little time was left on the hold to start a payment. The copy went back on sale; you can order again if copies remain.',
        );
      }
      // FakePay's part: a page of the mock with one button (below).
      return json({ checkoutUrl: `/mock-checkout?order=${order.id}` });
    }),
  ],

  // --- The buyer's and the creator's own lists ---
  ['GET /api/me/copies', signedIn(list((_request, _params, world) => json(world.copies)))],
  ['GET /api/me/shipments', signedIn(list((_request, _params, world) => json(shipments(world).map(shipmentSummary))))],
  // Catalog's: the visitor's own channel, or 404 `no-channel` for a visitor who has not opened one.
  [
    'GET /api/me/channel',
    signedIn((request, _params, world) => {
      const channel = world.channels.find((c) => c.id === world.myChannelId);
      return request.flags.has('no-channel') || !channel
        ? problem(404, 'no-channel', 'You have no channel.')
        : json(channel);
    }),
  ],
  // Catalog's: only the fields sent change; the slug never does. Validation comes before the channel is looked up.
  [
    'PATCH /api/me/channel',
    signedIn((request, _params, world) => {
      const body = (request.body ?? {}) as { name?: unknown; description?: unknown };
      const errors = channelChangeErrors(body);
      if (Object.keys(errors).length > 0) {
        return validation(errors);
      }
      const channel = world.channels.find((c) => c.id === world.myChannelId);
      if (request.flags.has('no-channel') || !channel) {
        return problem(404, 'no-channel', 'You have no channel.');
      }
      if (typeof body.name === 'string') {
        channel.name = body.name.trim();
      }
      if (typeof body.description === 'string') {
        channel.description = body.description;
      }
      return json(channel);
    }),
  ],
  ['GET /api/me/videos', signedIn(list((_request, _params, world) => json(world.myVideos.map(myVideoSummary))))],
  // Catalog's: one of the visitor's videos, a draft included. Another creator's video is a 404, as an unknown id is.
  [
    'GET /api/me/videos/:id',
    signedIn((_request, [id], world) => {
      const video = world.myVideos.find((v) => v.id === id);
      return video ? json(myVideoDetails(video)) : notFound('Video not found.');
    }),
  ],
  // Inventory's: the visitor's editions of one video with their figures and totals (ADR 0038).
  [
    'GET /api/me/editions',
    signedIn((request, _params, world) =>
      request.flags.has('empty')
        ? json({ editions: [], totals: { copiesSold: 0, revenue: 0 } })
        : json(myEditions(world, request.query.get('videoId') ?? undefined)),
    ),
  ],
  [
    'GET /api/me/uploads',
    signedIn(
      list((_request, _params, world) =>
        json([...world.uploads.values()].map((u) => uploadSummary(currentUpload(world, u)))),
      ),
    ),
  ],

  // --- Community (Phase 8a): reactions, subscriptions, the feed and views. The mock has no lag: a like or a view
  // shows on Catalog's card at once, where the real one follows within seconds. ---
  [
    'GET /api/videos/:id/me',
    signedIn(
      community((_request, [id], world) => {
        const video = catalogVideos(world).find((v) => v.id === id);
        return video
          ? json({ reaction: world.reactions.get(video.id) ?? null, subscribed: world.following.has(video.channel.id) })
          : videoNotPublic();
      }),
    ),
  ],
  [
    'PUT /api/videos/:id/reaction',
    signedIn(
      community((request, [id], world) => {
        const { value } = (request.body ?? {}) as { value?: unknown };
        if (value !== 'like' && value !== 'dislike') {
          return validation({ value: ['value must be like or dislike.'] });
        }
        return react(world, id ?? '', value);
      }),
    ),
  ],
  ['DELETE /api/videos/:id/reaction', signedIn(community((_request, [id], world) => react(world, id ?? '', null)))],
  [
    'PUT /api/channels/:id/subscription',
    signedIn(
      community((_request, [id], world) => {
        const channel = world.channels.find((c) => c.id === id);
        if (!channel) {
          return notFound('Channel not found.');
        }
        if (channel.id === world.myChannelId) {
          return problem(409, 'own-channel', 'You cannot subscribe to your own channel.');
        }
        if (!world.following.has(channel.id)) {
          if (world.following.size >= MAX_SUBSCRIPTIONS) {
            return problem(409, 'subscription-limit', `You can follow at most ${MAX_SUBSCRIPTIONS} channels.`);
          }
          world.following.add(channel.id);
          world.subscribers.set(channel.id, (world.subscribers.get(channel.id) ?? 0) + 1);
        }
        return { status: 204 };
      }),
    ),
  ],
  [
    'DELETE /api/channels/:id/subscription',
    signedIn(
      community((_request, [id], world) => {
        if (id && world.following.delete(id)) {
          world.subscribers.set(id, Math.max(0, (world.subscribers.get(id) ?? 0) - 1));
        }
        return { status: 204 };
      }),
    ),
  ],
  [
    'GET /api/me/subscriptions',
    signedIn(
      community((request, _params, world) => {
        const items = request.flags.has('empty')
          ? []
          : world.channels
              .filter((c) => world.following.has(c.id))
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((c) => ({ channelId: c.id, slug: c.slug, name: c.name, avatarPath: null }));
        return json({ items });
      }),
    ),
  ],
  // Newest first by keyset in Community; the mock's cursor is an offset, `next-<n>`, and any other is refused.
  [
    'GET /api/me/feed',
    signedIn(
      community((request, _params, world) => {
        const cursor = request.query.get('cursor');
        const limit = request.query.has('limit') ? Number(request.query.get('limit')) : 20;
        const errors: Record<string, string[]> = {};
        if (cursor && !/^next-\d+$/.test(cursor)) {
          errors['cursor'] = ['cursor is not one this service made.'];
        }
        if (!(Number.isInteger(limit) && limit >= 1 && limit <= 50)) {
          errors['limit'] = ['limit must be between 1 and 50.'];
        }
        if (Object.keys(errors).length > 0) {
          return validation(errors);
        }
        const ids = request.flags.has('empty')
          ? []
          : catalogVideos(world)
              .filter((v) => world.following.has(v.channel.id))
              .map((v) => v.id);
        const from = cursor ? Number(cursor.slice('next-'.length)) : 0;
        const items = ids.slice(from, from + limit);
        return json({ items, nextCursor: from + limit < ids.length ? `next-${from + limit}` : null });
      }),
    ),
  ],
  // --- Community (Phase 8b): comments. Anyone may read them, 20 a page: top comments by `sort` (`newest` when absent,
  // as Community's is), replies oldest first. Writing needs a session; a new comment passes the gateway's limit. ---
  [
    'GET /api/videos/:id/comments',
    community((request, [id = ''], world) => {
      if (!catalogVideos(world).some((v) => v.id === id)) {
        return videoNotPublic();
      }
      const sort = request.query.get('sort') ?? 'newest';
      if (sort !== 'top' && sort !== 'newest') {
        return validation({ sort: ['sort must be top or newest.'] });
      }
      const from = offsetOf(request.query.get('cursor'), sort);
      if (from === null) {
        return validation({ cursor: [NOT_OUR_CURSOR] });
      }
      if (world.commentsOff.has(id)) {
        return json({ commentsEnabled: false, total: 0, items: [], nextCursor: null });
      }
      const visible = request.flags.has('empty') ? [] : world.comments.filter((c) => c.videoId === id);
      const top = visible.filter((c) => c.parentId === null).sort(sort === 'top' ? topFirst : newestFirst);
      return json({ commentsEnabled: true, total: visible.length, ...commentPage(world, top, from, sort) });
    }),
  ],
  [
    'GET /api/comments/:id/replies',
    community((request, [id = ''], world) => {
      const from = offsetOf(request.query.get('cursor'), 'next');
      const parent = commentOf(world, id);
      if (isRefusal(parent)) {
        return parent;
      }
      if (from === null) {
        return validation({ cursor: [NOT_OUR_CURSOR] });
      }
      const replies = world.comments.filter((c) => c.parentId === id).sort((a, b) => newestFirst(b, a));
      return json(commentPage(world, replies, from, 'next'));
    }),
  ],
  // Validation first, then the video, then the parent. A reply to a reply goes under that reply's top comment.
  [
    'POST /api/videos/:id/comments',
    signedIn(
      limited(
        community((request, [id = ''], world) => {
          const text = commentText(request.body);
          if (typeof text !== 'string') {
            return text;
          }
          const video = catalogVideos(world).find((v) => v.id === id);
          if (!video) {
            return videoNotPublic();
          }
          if (world.commentsOff.has(id)) {
            return commentsOff();
          }
          const { parentId } = (request.body ?? {}) as { parentId?: unknown };
          const parent = world.comments.find((c) => c.id === parentId && c.videoId === id);
          if (parentId != null && !parent) {
            return notFound('Comment not found.');
          }
          // Community names the visitor by their channel, as Ada has one; a visitor without one by the profile's name.
          const channel = request.flags.has('no-channel')
            ? undefined
            : world.channels.find((c) => c.id === world.myChannelId);
          const comment: MockComment = {
            id: `cm-new-${world.nextId++}`,
            videoId: id,
            parentId: parent ? (parent.parentId ?? parent.id) : null,
            text,
            author: {
              id: MOCK_USER_ID,
              name: channel?.name ?? 'Ada Buyer',
              avatarPath: null,
              channelSlug: channel?.slug ?? null,
            },
            byCreator: video.channel.id === world.myChannelId,
            likes: 0,
            pinned: false,
            edited: false,
            createdAt: new Date(world.now()).toISOString(),
          };
          world.comments.push(comment);
          return json(shown(world, comment), 201);
        }),
      ),
    ),
  ],
  [
    'PATCH /api/comments/:id',
    signedIn(
      community((request, [id = ''], world) => {
        const text = commentText(request.body);
        if (typeof text !== 'string') {
          return text;
        }
        const comment = commentOf(world, id);
        if (isRefusal(comment)) {
          return comment;
        }
        if (comment.author.id !== MOCK_USER_ID) {
          return notYours();
        }
        Object.assign(comment, { text, edited: true });
        return json(shown(world, comment));
      }),
    ),
  ],
  // The author may delete their own whatever the video's state; anyone else gets the rule for an id first, then 403.
  // A top comment takes its replies with it, and a second delete is a 204 that changes nothing.
  [
    'DELETE /api/comments/:id',
    signedIn(
      community((_request, [id = ''], world) => {
        if (world.deletedComments.has(id)) {
          return { status: 204 };
        }
        const comment = world.comments.find((c) => c.id === id);
        if (!comment) {
          return notFound('Comment not found.');
        }
        if (comment.author.id !== MOCK_USER_ID) {
          const refused = commentOf(world, id);
          return isRefusal(refused) ? refused : notYours();
        }
        const gone = world.comments.filter((c) => c.id === id || c.parentId === id);
        world.comments = world.comments.filter((c) => !gone.includes(c));
        gone.forEach((c) => world.deletedComments.add(c.id));
        return { status: 204 };
      }),
    ),
  ],
  // Anonymous allowed, always 202 with no body; a view of a video that is not public is dropped.
  [
    'POST /api/videos/:id/views',
    community((_request, [id], world) => {
      if (catalogVideos(world).some((v) => v.id === id)) {
        const stats = world.stats.get(id ?? '') ?? NO_STATS;
        world.stats.set(id ?? '', { ...stats, views: stats.views + 1, viewsLast7Days: stats.viewsLast7Days + 1 });
      }
      return { status: 202 };
    }),
  ],

  // --- Media: downloads and uploads ---
  [
    'POST /api/downloads',
    signedIn((request, _params, world) => {
      const { videoId } = request.body as { videoId: string };
      return json({
        url: `/mock-media/originals/${videoId}.txt`,
        expiresAt: new Date(world.now() + 10 * 60 * 1000).toISOString(),
        fileName: `${videoId}.mp4`,
      });
    }),
  ],
  [
    'POST /api/uploads',
    signedIn((request, _params, world) => {
      const { videoId, fileName, sizeBytes } = request.body as { videoId: string; fileName: string; sizeBytes: number };
      return json(newUpload(world, videoId, fileName, sizeBytes), 201);
    }),
  ],
  [
    'GET /api/uploads/:id',
    signedIn((_request, [id], world) => {
      const upload = world.uploads.get(id ?? '');
      return upload ? json(currentUpload(world, upload)) : notFound();
    }),
  ],
  [
    'POST /api/uploads/:id/complete',
    signedIn((_request, [id], world) => {
      const upload = world.uploads.get(id ?? '');
      if (!upload) {
        return notFound();
      }
      upload.status = 'Processing';
      upload.completedAt = world.now();
      return json(currentUpload(world, upload));
    }),
  ],
  [
    'DELETE /api/uploads/:id',
    signedIn((_request, [id], world) => {
      const upload = world.uploads.get(id ?? '');
      if (!upload) {
        return notFound();
      }
      upload.status = 'Expired';
      return { status: 204 };
    }),
  ],
  // S3's part: a presigned part URL. It answers with the ETag the uploader must collect.
  [
    'PUT /mock-s3/:upload/:part',
    (_request, [uploadId, part], world) => {
      const upload = world.uploads.get(uploadId ?? '');
      const partNumber = Number(part);
      if (!upload) {
        return { status: 404 };
      }
      const eTag = `"mock-${partNumber}"`;
      if (!upload.uploadedParts.some((p) => p.partNumber === partNumber)) {
        const size = Math.min(upload.partSize, upload.sizeBytes - (partNumber - 1) * upload.partSize);
        upload.uploadedParts.push({ partNumber, eTag, size });
      }
      return { status: 200, headers: { ETag: eTag } };
    },
  ],

  // --- Delivery ---
  ['GET /api/delivery/warehouse', () => json(WAREHOUSE)],
  [
    'GET /api/shipments/:id',
    signedIn((_request, [id], world) => {
      const found = shipments(world).find((s) => s.id === id);
      return found ? json(found) : notFound();
    }),
  ],

  // --- What the services' answers point at: covers, a download, the checkout page. ---
  [
    'GET /mock-media/covers/:file',
    (_request, [file]) => ({
      status: 200,
      headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=3600' },
      body: coverSvg(file ?? ''),
    }),
  ],
  [
    'GET /mock-media/originals/:file',
    (_request, [file]) => ({
      status: 200,
      headers: { 'Content-Type': 'text/plain', 'Content-Disposition': `attachment; filename="${file}"` },
      body: 'The mock API has no video files. A real download is the original the creator uploaded.\n',
    }),
  ],
  // Headless Chrome's window is never narrower than 500 px, so a phone screenshot is taken of this page: the app in a
  // frame of the asked width. Same origin as the app, so the frame has the visitor's flags.
  [
    'GET /mock-frame',
    (request) => {
      const width = Number(request.query.get('width')) || 390;
      const height = Number(request.query.get('height')) || 844;
      const src = (request.query.get('src') ?? '/').replace(/"/g, '');
      return {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
        body: `<!doctype html><html lang="en"><meta charset="utf-8"><title>${width} px frame</title><body style="margin:0;background:#000"><iframe src="${src}" title="The app, ${width} px wide" style="display:block;margin:0 auto;border:0;width:${width}px;height:${height}px"></iframe></body></html>`,
      };
    },
  ],
  [
    'GET /mock-checkout',
    (request) => ({
      status: 200,
      headers: { 'Content-Type': 'text/html' },
      body: checkoutPage(request.query.get('order') ?? ''),
    }),
  ],
  [
    'GET /mock-checkout/pay',
    (request, _params, world) => {
      const order = world.orders.get(request.query.get('order') ?? '');
      if (order && order.status === 'Reserved') {
        order.status = 'Paying';
        order.paidAt = world.now();
      }
      return redirect(`/orders/${request.query.get('order')}`);
    },
  ],
];

/** FakePay's checkout, reduced to its one button (the real page's `data-testid` is the same). */
function checkoutPage(orderId: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>FakePay (mock)</title>
<body style="font:16px system-ui;background:#0a0b0e;color:#f3f4f6;display:grid;place-items:center;min-height:100vh;margin:0">
<main style="text-align:center"><h1>FakePay (mock)</h1><p>Order ${orderId.replace(/[^\w-]/g, '')}</p>
<a data-testid="fakepay-pay" href="/mock-checkout/pay?order=${encodeURIComponent(orderId)}" style="display:inline-block;padding:12px 24px;border-radius:10px;background:#c6f135;color:#11140a;font-weight:600;text-decoration:none">Pay</a>
</main></body></html>`;
}

function match(route: string, method: string, path: string): string[] | null {
  const [routeMethod, pattern] = route.split(' ') as [string, string];
  const want = pattern.split('/');
  const got = path.split('/');
  if (routeMethod !== method || want.length !== got.length) {
    return null;
  }
  const params: string[] = [];
  for (let i = 0; i < want.length; i++) {
    if (want[i]!.startsWith(':')) {
      params.push(decodeURIComponent(got[i]!));
    } else if (want[i] !== got[i]) {
      return null;
    }
  }
  return params;
}

const OURS = ['/api/', '/auth/', '/mock-'];

/**
 * The mock's answer to one request, or null when the request is not the mock's (a page, a script: Vite serves those).
 * A pure function of the world and the request, so mock/api.test.ts can call it without a server.
 */
export function respond(world: World, request: MockRequest): MockResponse | null {
  if (!OURS.some((prefix) => request.path.startsWith(prefix))) {
    return null;
  }
  // `?mock=error`: every read of the API fails as it does when the front door has no gateway behind it.
  if (request.flags.has('error') && request.method === 'GET' && request.path.startsWith('/api/')) {
    return problem(503, 'unavailable', 'The service is not available. Try again in a moment.');
  }
  // An id of `session-expired` (/orders/session-expired, /shipments/session-expired) is the gateway's answer for a
  // session that ended on its own: the way to see what a page and the shell do then.
  if (request.path.startsWith('/api/') && request.path.split('/').includes('session-expired')) {
    return problem(401, 'session-expired', 'Your session ended. Sign in again.');
  }
  for (const [route, handler] of ROUTES) {
    const params = match(route, request.method, request.path);
    if (params) {
      return handler(request, params, world);
    }
  }
  return request.path.startsWith('/mock-') ? { status: 404 } : notFound();
}
