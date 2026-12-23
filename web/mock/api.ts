import type { DeliveryDetails, SessionUser } from '../src/api/models';
import { coverSvg } from './cover.ts';
import {
  WAREHOUSE,
  currentOrder,
  currentUpload,
  newUpload,
  shipmentSummary,
  shipments,
  uploadSummary,
  type MockOrder,
  type World,
} from './world.ts';

/** What a visitor can switch with `?mock=` in the address (README.md, "The mock API"). */
export type Flag = 'signed-out' | 'empty' | 'error' | 'slow' | 'no-channel';
export const FLAGS: readonly Flag[] = ['signed-out', 'empty', 'error', 'slow', 'no-channel'];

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
  sub: 'mock-user',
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
const notFound = () => problem(404, 'not-found', 'Not found.');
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
        : world.videos.filter((v) => v.title.toLowerCase().includes(q) || v.channel.name.toLowerCase().includes(q));
      const items = found
        .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
        .map(({ description: _description, playbackUrl: _playbackUrl, ...summary }) => summary);
      return json({ items, page, pageSize: PAGE_SIZE, total: found.length });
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
      };
      world.channels.push(channel);
      // The visitor has a channel now: the flag goes, so the next video is created.
      return {
        ...json(channel, 201),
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
      const { title } = request.body as { title: string };
      const video = {
        id: `s-new-${world.nextId++}`,
        title,
        status: 'Draft',
        createdAt: new Date(world.now()).toISOString(),
        publishedAt: null,
        thumbnailUrl: null,
      };
      world.myVideos.unshift(video);
      return json(video, 201);
    }),
  ],
  [
    'GET /api/videos/:id',
    (_request, [id], world) => {
      const video = world.videos.find((v) => v.id === id);
      return video ? json(video) : notFound();
    },
  ],
  ['GET /api/videos/:id/editions', list((_request, [id], world) => json(world.editions.get(id ?? '') ?? []))],

  // --- Orders ---
  [
    'POST /api/orders',
    signedIn((request, _params, world) => {
      const { editionId, delivery } = request.body as { editionId: string; delivery?: DeliveryDetails };
      const edition = [...world.editions.values()].flat().find((e) => e.id === editionId);
      if (!edition) {
        return notFound();
      }
      if (!edition.onSale || edition.copiesLeft <= 0) {
        return problem(409, 'sold-out', 'Sold out.');
      }
      if (edition.format === 'Dvd' && !delivery) {
        return problem(400, 'delivery-required', 'A DVD needs a delivery address and a pin.');
      }
      edition.copiesLeft--;
      edition.onSale = edition.copiesLeft > 0;
      const order: MockOrder = {
        id: `order-${world.nextId++}`,
        editionId,
        videoId: editionId.slice(0, editionId.lastIndexOf('-')),
        format: edition.format,
        price: edition.price,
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
  ['GET /api/me/videos', signedIn(list((_request, _params, world) => json(world.myVideos)))],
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
