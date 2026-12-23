import type { DeliveryDetails, SessionUser } from '../src/api/models';
import { coverSvg } from './cover.ts';
import {
  MOCK_USER_ID,
  WAREHOUSE,
  catalogEditions,
  catalogVideos,
  currentOrder,
  currentUpload,
  editionCopies,
  editionResponse,
  isAnotherCreatorsEdition,
  myEditions,
  myVideoDetails,
  myVideoSummary,
  newUpload,
  reserveCopy,
  shipmentSummary,
  shipments,
  uploadSummary,
  videoSummary,
  type MockEdition,
  type MockOrder,
  type World,
} from './world.ts';

/** What a visitor can switch with `?mock=` in the address (README.md, "The mock API"). */
export type Flag = 'signed-out' | 'empty' | 'error' | 'slow' | 'no-channel' | 'reserved' | 'catalog-down';
export const FLAGS: readonly Flag[] = [
  'signed-out',
  'empty',
  'error',
  'slow',
  'no-channel',
  'reserved',
  'catalog-down',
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

/** The largest price the column `numeric(10,2)` holds: Inventory's `EditionEndpoints.MaxPrice`. */
const MAX_PRICE = 99_999_999.99;

/**
 * Inventory's two `Validate` methods share these rules: a price that is not negative, at most 99,999,999.99 and with at
 * most two decimals (`ValidatePrice`), and 1 to 10,000 copies.
 */
function priceAndCopiesErrors(body: { price?: unknown; copies?: unknown }): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  if (typeof body.price === 'number') {
    if (body.price < 0) {
      errors['price'] = ['price must not be negative.'];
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
const isRefusal = (result: MockEdition | MockResponse): result is MockResponse => 'status' in result;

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

/** `list(handler)`: with `?mock=empty` every list is empty. */
const list =
  (handler: Handler): Handler =>
  (request, params, world) =>
    request.flags.has('empty') ? json([]) : handler(request, params, world);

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
      const q = (request.query.get('q') ?? '').trim().toLowerCase();
      const page = Math.max(1, Number(request.query.get('page')) || 1);
      const found = request.flags.has('empty')
        ? []
        : catalogVideos(world).filter(
            (v) => v.title.toLowerCase().includes(q) || v.channel.name.toLowerCase().includes(q),
          );
      const items = found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(videoSummary);
      return json({ items, page, pageSize: PAGE_SIZE, total: found.length });
    },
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
      const videos = request.flags.has('empty') ? [] : catalogVideos(world).filter((v) => v.channel.slug === slug);
      const items = videos.slice((paged.page - 1) * paged.pageSize, paged.page * paged.pageSize).map(videoSummary);
      const { id, name, description } = channel;
      return json({ id, name, slug, description, videos: { items, ...paged, total: videos.length } });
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
      return video ? json(video) : notFound('Video not found.');
    },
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
      Object.assign(errors, priceAndCopiesErrors({ price: body.price, copies: body.copies ?? 0 }));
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
    signedIn((_request, [id], world) => {
      const order = world.orders.get(id ?? '');
      if (!order) {
        return notFound();
      }
      if (order.status !== 'Reserved') {
        return problem(409, 'not-payable', 'This order can no longer be paid.');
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
