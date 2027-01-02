import { describe, expect, it } from 'vitest';
import type {
  ChannelPage,
  Comment,
  CommentsPage,
  CreatorEdition,
  Edition,
  EditionCopy,
  FeedPage,
  MyEditions,
  MySubscriptions,
  MyVideo,
  Order,
  PagedResult,
  RepliesPage,
  ShipmentDetails,
  UploadState,
  VideoSummary,
} from '../src/api/models';
import { VIDEO_CATEGORIES } from '../src/api/models.ts';
import { respond, type Flag, type MockResponse } from './api.ts';
import { createWorld, type MockCard } from './world.ts';

function setup() {
  let now = Date.parse('2026-12-22T12:00:00Z');
  const world = createWorld(() => now);
  const call = (route: string, { flags = [], body }: { flags?: Flag[]; body?: unknown } = {}): MockResponse => {
    const [method, target] = route.split(' ') as [string, string];
    const url = new URL(target, 'http://localhost');
    const answer = respond(world, { method, path: url.pathname, query: url.searchParams, flags: new Set(flags), body });
    if (!answer) {
      throw new Error(`The mock does not answer ${route}`);
    }
    return answer;
  };
  /** Inventory's `GET /api/me/editions` of one of the visitor's videos, and one edition of it by id. */
  const mine = (videoId = 's-published') => call(`GET /api/me/editions?videoId=${videoId}`).body as MyEditions;
  const read = (id: string) => mine().editions.find((e) => e.id === id);
  return { world, call, mine, read, wait: (ms: number) => (now += ms) };
}

describe('mock api', () => {
  it('Answers_every_read_the_app_makes', () => {
    const { call } = setup();
    // The GETs of src/api/endpoints.ts and src/auth/session.ts.
    for (const route of [
      'GET /auth/user',
      'GET /api/videos?q=&page=1',
      'GET /api/videos/v1',
      'GET /api/videos/v1/editions',
      'GET /api/orders/reserved',
      'GET /api/me/copies',
      'GET /api/me/shipments',
      'GET /api/me/videos',
      'GET /api/me/uploads',
      'GET /api/me/channel',
      'GET /api/me/videos/s-published',
      'GET /api/me/editions?videoId=s-published',
      'GET /api/uploads/upload-s-uploading',
      'GET /api/delivery/warehouse',
      'GET /api/shipments/moving',
      'GET /api/channels/orbital-kitchen?page=1',
      'GET /api/editions/s-published-dvd/copies',
    ]) {
      expect(call(route).status, route).toBe(200);
    }
  });

  it('Leaves_pages_and_scripts_to_vite', () => {
    const { world } = setup();
    const request = { method: 'GET', query: new URLSearchParams(), flags: new Set<Flag>(), body: undefined };

    expect(respond(world, { ...request, path: '/' })).toBeNull();
    expect(respond(world, { ...request, path: '/videos/v1' })).toBeNull();
    expect(respond(world, { ...request, path: '/src/main.tsx' })).toBeNull();
    expect(respond(world, { ...request, path: '/api/nothing' })?.status).toBe(404);
  });

  it('Signed_out_is_a_200_for_the_user_and_a_401_for_what_needs_a_session', () => {
    const { call } = setup();

    expect(call('GET /auth/user', { flags: ['signed-out'] }).body).toEqual({ isAuthenticated: false });
    expect(call('GET /api/me/copies', { flags: ['signed-out'] }).status).toBe(401);
    expect(call('GET /api/videos', { flags: ['signed-out'] }).status).toBe(200);
    // Signing in clears the flag and comes back; signing out sets it.
    expect(call('GET /auth/login?returnUrl=%2Fstudio', { flags: ['signed-out', 'slow'] })).toMatchObject({
      status: 302,
      headers: { Location: '/studio' },
      flags: ['slow'],
    });
    expect(call('GET /auth/logout').flags).toEqual(['signed-out']);
  });

  it('Signing_in_from_an_address_with_the_signed_out_flag_does_not_come_back_signed_out', () => {
    const { call } = setup();

    const answer = call(`GET /auth/login?returnUrl=${encodeURIComponent('/studio?mock=signed-out&tab=1')}`, {
      flags: ['signed-out'],
    });

    expect(answer.headers?.Location).toBe('/studio?tab=1');
    expect(answer.flags).toEqual([]);
  });

  it('An_id_of_session_expired_answers_as_an_ended_session', () => {
    const { call } = setup();

    for (const route of [
      'GET /api/orders/session-expired',
      'GET /api/shipments/session-expired',
      'POST /api/orders/session-expired/pay',
    ]) {
      expect(call(route), route).toMatchObject({ status: 401, body: { type: 'urn:newstore:problem:session-expired' } });
    }
  });

  it('Empty_and_error_flags_change_every_list', () => {
    const { call } = setup();

    expect((call('GET /api/videos', { flags: ['empty'] }).body as PagedResult<VideoSummary>).total).toBe(0);
    expect(call('GET /api/me/copies', { flags: ['empty'] }).body).toEqual([]);
    expect(call('GET /api/me/editions?videoId=s-published', { flags: ['empty'] }).body).toEqual({
      editions: [],
      totals: { copiesSold: 0, revenue: 0 },
    });
    expect(call('GET /api/videos', { flags: ['error'] })).toMatchObject({
      status: 503,
      body: { type: 'urn:newstore:problem:unavailable' },
    });
    // The session still answers, so the shell around the failed page is whole.
    expect(call('GET /auth/user', { flags: ['error'] }).status).toBe(200);
  });

  it('Searches_and_pages_the_videos', () => {
    const { call } = setup();
    const first = call('GET /api/videos?q=&page=1').body as PagedResult<VideoSummary>;
    const second = call('GET /api/videos?q=&page=2').body as PagedResult<VideoSummary>;
    const found = call('GET /api/videos?q=sourdough&page=1').body as PagedResult<VideoSummary>;

    // 26 videos of four channels, 24 of the archive channel, and the two the signed-in creator has published.
    expect(first.items).toHaveLength(20);
    expect(first.total).toBe(52);
    expect(second.items).toHaveLength(20);
    expect((call('GET /api/videos?q=&page=3').body as PagedResult<VideoSummary>).items).toHaveLength(12);
    expect(found.items.map((v) => v.title)).toEqual(['Sourdough in Zero Gravity']);
    // Newest first, as Catalog orders them.
    const dates = first.items.map((v) => Date.parse(v.publishedAt));
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
    expect(first.items.some((v) => v.thumbnailUrl === null)).toBe(true);
  });

  it('An_order_goes_from_reserved_to_completed_through_the_mock_checkout', () => {
    const { call, wait } = setup();
    const order = call('POST /api/orders', { body: { editionId: 'v2-digital' } }).body as Order;
    expect(order.status).toBe('Reserved');

    const { checkoutUrl } = call(`POST /api/orders/${order.id}/pay`).body as { checkoutUrl: string };
    expect(call(`GET ${checkoutUrl}`).body).toContain('data-testid="fakepay-pay"');
    expect(call(`GET /mock-checkout/pay?order=${order.id}`).headers?.Location).toBe(`/orders/${order.id}`);
    expect((call(`GET /api/orders/${order.id}`).body as Order).status).toBe('Paying');

    wait(3000);
    const completed = call(`GET /api/orders/${order.id}`).body as Order;
    expect(completed.status).toBe('Completed');
    expect(completed.copyNumber).toBeGreaterThan(0);
    expect(call('GET /api/me/copies').body).toContainEqual(expect.objectContaining({ orderId: order.id }));
  });

  it.each<[Flag, string, string, Order['status']]>([
    ['payment-refused', 'payment-refused', 'The payment could not be started. The copy went back on sale.', 'Failed'],
    [
      'hold-too-short',
      'too-late-to-pay',
      'Too little time was left on the hold to start a payment. The copy went back on sale; you can order again if copies remain.',
      'Expired',
    ],
  ])('With_the_%s_flag_pay_is_a_409_and_the_order_closes', (flag, slug, title, status) => {
    const { call } = setup();

    expect(call('POST /api/orders/reserved/pay', { flags: [flag] })).toMatchObject({
      status: 409,
      body: { type: `urn:newstore:problem:${slug}`, title },
    });
    expect((call('GET /api/orders/reserved').body as Order).status).toBe(status);
  });

  it('A_sold_out_edition_is_a_409_and_a_dvd_needs_its_delivery', () => {
    const { call } = setup();

    expect(call('POST /api/orders', { body: { editionId: 'v1-usb' } })).toMatchObject({
      status: 409,
      body: { title: 'Sold out.' },
    });
    expect(call('POST /api/orders', { body: { editionId: 'v1-dvd' } }).status).toBe(400);
    const delivery = { address: 'Alexanderplatz 1', latitude: 52.52, longitude: 13.41 };
    expect(call('POST /api/orders', { body: { editionId: 'v1-dvd', delivery } }).status).toBe(201);
  });

  it('Has_an_order_in_every_status', () => {
    const { call } = setup();
    const statuses = [
      'reserved',
      'paying',
      'completed-digital',
      'completed-dvd',
      'expired',
      'failed',
      'refunding',
      'refunded',
    ].map((id) => (call(`GET /api/orders/${id}`).body as Order).status);

    expect(new Set(statuses)).toEqual(
      new Set(['Reserved', 'Paying', 'Completed', 'Expired', 'Failed', 'Refunding', 'Refunded']),
    );
  });

  it('The_courier_moves_with_the_clock', () => {
    const { call, wait } = setup();
    const before = call('GET /api/shipments/moving').body as ShipmentDetails;
    wait(8000);
    const after = call('GET /api/shipments/moving').body as ShipmentDetails;

    expect(after.lastPosition?.seq).not.toBe(before.lastPosition?.seq);
    expect((call('GET /api/shipments/delivered').body as ShipmentDetails).status).toBe('Delivered');
    expect(call('GET /api/shipments/nope').status).toBe(404);
  });

  it('An_upload_takes_its_parts_then_is_processed', () => {
    const { call, wait } = setup();
    const created = call('POST /api/uploads', {
      body: { videoId: 's-draft', fileName: 'a.mp4', contentType: 'video/mp4', sizeBytes: 6 * 1024 * 1024 },
    }).body as UploadState;
    // Copied out: the answers of one test share the world's objects, which a later call changes.
    const urls = created.partUrls.map((p) => p.url);
    expect(urls).toEqual([`/mock-s3/${created.id}/1`, `/mock-s3/${created.id}/2`]);

    expect(call(`PUT ${urls[0]}`).headers?.ETag).toBe('"mock-1"');
    expect((call(`GET /api/uploads/${created.id}`).body as UploadState).partUrls.map((p) => p.partNumber)).toEqual([2]);
    call(`PUT ${urls[1]}`);
    expect((call(`POST /api/uploads/${created.id}/complete`).body as UploadState).status).toBe('Processing');

    wait(6000);
    expect((call(`GET /api/uploads/${created.id}`).body as UploadState).status).toBe('Published');
    expect(call(`DELETE /api/uploads/upload-s-uploading`).status).toBe(204);
    expect((call('GET /api/uploads/upload-s-uploading').body as UploadState).status).toBe('Expired');
  });

  it('A_visitor_with_no_channel_opens_one_then_creates_videos', () => {
    const { call, world } = setup();
    const video = { title: 'Pottery', description: '' };

    // Catalog's answer to a creator without a channel (VideoEndpoints.cs).
    expect(call('POST /api/videos', { flags: ['no-channel', 'slow'], body: video })).toMatchObject({
      status: 409,
      body: { type: 'urn:newstore:problem:no-channel', title: 'Open a channel before you add a video.' },
    });

    // Opening it drops the flag, so the next create goes through; the other flags stay.
    const opened = call('POST /api/channels', {
      flags: ['no-channel', 'slow'],
      body: { name: '  Pottery Hour ', slug: 'pottery-hour', description: null },
    });
    expect(opened).toMatchObject({
      status: 201,
      headers: { Location: '/channels/pottery-hour' },
      body: { name: 'Pottery Hour', slug: 'pottery-hour', description: '' },
      flags: ['slow'],
    });
    expect(call('POST /api/videos', { flags: ['slow'], body: video }).status).toBe(201);
    expect(world.myVideos[0]?.title).toBe('Pottery');

    // The slug is taken now, for the next visitor who tries it.
    expect(
      call('POST /api/channels', { flags: ['no-channel'], body: { name: 'Pots', slug: 'pottery-hour' } }),
    ).toMatchObject({
      status: 409,
      body: { type: 'urn:newstore:problem:slug-taken', title: 'This slug is taken.' },
    });
  });

  it('My_channel_is_the_visitors_and_a_visitor_without_one_gets_no_channel', () => {
    const { call } = setup();

    expect(call('GET /api/me/channel').body).toEqual({
      id: 'c-ada',
      name: 'Ada’s Workshop',
      slug: 'ada-workshop',
      description: 'Bread, benches and things that take all night.',
      createdAt: expect.any(String),
    });
    // Catalog's answer for a user who has not opened one (Problems.NoChannel).
    expect(call('GET /api/me/channel', { flags: ['no-channel'] })).toMatchObject({
      status: 404,
      body: { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' },
    });
    expect(call('GET /api/me/channel', { flags: ['signed-out'] }).status).toBe(401);

    // Once opened, it is the visitor's channel.
    const opened = call('POST /api/channels', { flags: ['no-channel'], body: { name: 'Pots', slug: 'pots-and-pans' } });
    expect(call('GET /api/me/channel', { flags: opened.flags }).body).toMatchObject({
      name: 'Pots',
      slug: 'pots-and-pans',
    });
    // The public page of a channel has no createdAt, as Catalog's ChannelPage has none.
    expect(call('GET /api/channels/ada-workshop').body).not.toHaveProperty('createdAt');
  });

  it('Editing_my_channel_follows_catalogs_rules_and_its_pages_show_it', () => {
    const { call } = setup();
    const patch = (body: unknown, flags: Flag[] = []) => call('PATCH /api/me/channel', { flags, body });

    // ChannelEndpoints.Validate: the name 1 to 80 characters once trimmed, the description at most 1000, one of them.
    expect(patch({})).toMatchObject({
      status: 400,
      body: { errors: { request: ['name or description is required.'] } },
    });
    expect(patch({ name: ' ', description: 'x'.repeat(1001) })).toMatchObject({
      status: 400,
      body: {
        type: 'urn:newstore:problem:validation',
        errors: {
          name: ['name must be 1 to 80 characters.'],
          description: ['description must be at most 1000 characters.'],
        },
      },
    });
    expect(patch({ name: 'Mine' }, ['no-channel'])).toMatchObject({
      status: 404,
      body: { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' },
    });
    expect(patch({ name: 'Mine' }, ['signed-out']).status).toBe(401);

    // Only the fields sent change, and the slug never does.
    expect(patch({ name: '  Ada at Night ' })).toMatchObject({
      status: 200,
      body: {
        name: 'Ada at Night',
        slug: 'ada-workshop',
        description: 'Bread, benches and things that take all night.',
      },
    });
    // The mock has no cache: the channel's page and its videos' cards show the new name at once.
    const page = call('GET /api/channels/ada-workshop').body as ChannelPage;
    expect(page.name).toBe('Ada at Night');
    expect(page.videos.items.map((v) => v.channel.name)).toEqual(['Ada at Night', 'Ada at Night']);
  });

  it('Opening_a_channel_follows_catalogs_rules', () => {
    const { call } = setup();
    const open = (body: unknown, flags: Flag[] = ['no-channel']) => call('POST /api/channels', { flags, body });

    // ChannelEndpoints.Validate: the name 1 to 80 characters once trimmed, the slug ^[a-z0-9-]{3,40}$.
    expect(open({ name: ' ', slug: 'Has Space' })).toMatchObject({
      status: 400,
      body: {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: {
          name: ['name must be 1 to 80 characters.'],
          slug: ['slug must be 3 to 40 characters: lower-case letters, digits and hyphens.'],
        },
      },
    });
    expect(open({ name: 'x'.repeat(81), slug: 'ok-slug' }).body).toMatchObject({ errors: { name: expect.any(Array) } });
    for (const slug of ['ab', 'Upper-Case', 'abc\n', 'a'.repeat(41), '']) {
      expect(open({ name: 'Pots', slug }).status, slug).toBe(400);
    }
    expect(open({ name: 'Pots', slug: 'a'.repeat(40) }).status).toBe(201);
    // A fixture channel's slug is taken.
    expect(open({ name: 'Kitchen', slug: 'orbital-kitchen' }).body).toMatchObject({
      type: 'urn:newstore:problem:slug-taken',
    });
    // The default visitor already has a channel.
    expect(open({ name: 'Second', slug: 'second-channel' }, []).body).toMatchObject({
      type: 'urn:newstore:problem:channel-exists',
      title: 'You already have a channel.',
    });
    expect(open({ name: 'Second', slug: 'second-channel' }, ['signed-out']).status).toBe(401);
  });

  // --- Catalog: a channel's page ---

  it('A_channel_page_is_the_channel_and_a_page_of_its_videos_newest_first', () => {
    const { call } = setup();
    const first = call('GET /api/channels/long-take?page=1').body as ChannelPage;
    const second = call('GET /api/channels/long-take?page=2').body as ChannelPage;

    expect(first).toMatchObject({ name: 'Long Take Archive', slug: 'long-take' });
    expect(first.description).not.toBe('');
    expect(first.videos).toMatchObject({ page: 1, pageSize: 20, total: 24 });
    expect(first.videos.items).toHaveLength(20);
    expect(second.videos.items).toHaveLength(4);
    expect(first.videos.items.every((v) => v.channel.slug === 'long-take')).toBe(true);
    // A summary, as Catalog's VideoSummary: no description and no playback URL.
    expect(first.videos.items[0]).not.toHaveProperty('playbackUrl');
    const dates = first.videos.items.map((v) => Date.parse(v.publishedAt));
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
  });

  it('A_channel_is_public_can_be_empty_and_an_unknown_slug_is_a_404', () => {
    const { call } = setup();

    expect(call('GET /api/channels/orbital-kitchen', { flags: ['signed-out'] }).status).toBe(200);
    expect((call('GET /api/channels/quiet-room').body as ChannelPage).videos).toMatchObject({ items: [], total: 0 });
    expect(call('GET /api/channels/nope')).toMatchObject({ status: 404, body: { title: 'Channel not found.' } });
    // Catalog's Paging.Validate.
    expect(call('GET /api/channels/orbital-kitchen?page=0')).toMatchObject({
      status: 400,
      body: { errors: { page: ['page must be 1 or more.'] } },
    });
  });

  it('The_signed_in_creators_channel_lists_only_what_they_published', () => {
    const { call } = setup();
    const channel = call('GET /api/channels/ada-workshop').body as ChannelPage;

    expect(channel.videos.items.map((v) => v.id).sort()).toEqual(['s-published', 's-unsold']);
    // A published video of the creator has a public page; a draft does not (Catalog answers 404 for it).
    expect(call('GET /api/videos/s-published').status).toBe(200);
    expect(call('GET /api/videos/s-draft').status).toBe(404);
    expect(call('GET /api/videos/s-draft/editions').status).toBe(404);
  });

  // --- Inventory: the creator's side of an edition ---

  it('My_video_is_read_by_its_id_a_draft_included_and_another_creators_is_a_404', () => {
    const { call } = setup();

    expect(call('GET /api/me/videos/s-published').body).toMatchObject({
      id: 's-published',
      title: 'Bread Proofing on the Night Shift',
      description: expect.stringContaining('night'),
      status: 'Published',
    });
    expect(call('GET /api/me/videos/s-draft').body).toMatchObject({ status: 'Draft', publishedAt: null });
    // Catalog's answer for someone else's video and for an unknown id alike.
    for (const id of ['v1', 'nope']) {
      expect(call(`GET /api/me/videos/${id}`)).toMatchObject({
        status: 404,
        body: { type: 'urn:newstore:problem:not-found', title: 'Video not found.' },
      });
    }
    expect(call('GET /api/me/videos/s-published', { flags: ['signed-out'] }).status).toBe(401);
    // The list has no description, as Catalog's `MyVideo` has none.
    const listed = (call('GET /api/me/videos').body as MyVideo[])[0];
    expect(listed).not.toHaveProperty('description');
  });

  it('Editing_my_video_follows_catalogs_rules_and_the_public_page_shows_it', () => {
    const { call } = setup();
    const patch = (id: string, body: unknown, flags: Flag[] = []) => call(`PATCH /api/videos/${id}`, { flags, body });

    // VideoEndpoints.Validate: the title 1 to 120 characters once trimmed, the description at most 5000, one of them.
    expect(patch('s-published', {})).toMatchObject({
      status: 400,
      body: { errors: { request: ['title or description is required.'] } },
    });
    expect(patch('s-published', { title: '  ', description: 'x'.repeat(5001) })).toMatchObject({
      status: 400,
      body: {
        type: 'urn:newstore:problem:validation',
        errors: {
          title: ['title must be 1 to 120 characters.'],
          description: ['description must be at most 5000 characters.'],
        },
      },
    });
    expect(patch('v1', { title: 'Mine' })).toMatchObject({
      status: 403,
      body: { type: 'urn:newstore:problem:not-your-video', title: 'This video belongs to another creator.' },
    });
    expect(patch('nope', { title: 'Mine' })).toMatchObject({ status: 404, body: { title: 'Video not found.' } });
    expect(patch('s-published', { title: 'New' }, ['signed-out']).status).toBe(401);

    // Only the fields sent change; the answer is the video as it is now.
    expect(patch('s-published', { title: '  Bread at Night ' })).toMatchObject({
      status: 200,
      body: { title: 'Bread at Night', description: expect.stringContaining('night shift') },
    });
    expect(patch('s-draft', { description: 'Soon.' }).body).toMatchObject({ title: 'A Draft Without a File' });
    // The mock has no cache: the public page and the studio's list show the edit at once.
    expect(call('GET /api/videos/s-published').body).toMatchObject({ title: 'Bread at Night' });
    expect((call('GET /api/me/videos').body as MyVideo[]).find((v) => v.id === 's-draft')).toMatchObject({
      title: 'A Draft Without a File',
    });
    expect(call('GET /api/me/videos/s-draft').body).toMatchObject({ description: 'Soon.' });
  });

  it('The_creators_video_has_an_edition_in_every_state_with_inventorys_figures', () => {
    const { call, mine } = setup();
    const { editions, totals } = mine();

    // Inventory's order: newest first.
    expect(editions.map((e) => [e.id, e.state, e.canChange])).toEqual([
      ['s-published-digital', 'OnSale', true],
      ['s-published-dvd', 'OnSale', false],
      ['s-published-box', 'SoldOut', false],
      ['s-published-early', 'SaleEnded', false],
    ]);
    const figures = editions.map((e) => [e.copiesTotal, e.copiesLeft, e.copiesHeld, e.copiesSold, e.revenue]);
    expect(figures).toEqual([
      [1000, 1000, 0, 0, 0],
      [100, 60, 3, 37, 739.63],
      [10, 0, 0, 10, 490],
      // Ended with one buyer still paying for a copy reserved before the end.
      [50, 0, 1, 12, 30],
    ]);
    expect(totals).toEqual({ copiesSold: 59, revenue: 1259.63 });
    expect(mine('s-unsold')).toEqual({ editions: [], totals: { copiesSold: 0, revenue: 0 } });
    // Another creator's video matches nothing, as Inventory's filter by the token's subject does.
    expect(mine('v1').editions).toEqual([]);
    expect(call('GET /api/me/editions?videoId=s-published', { flags: ['signed-out'] }).status).toBe(401);
    // Catalog's copy, which the video page reads, still lists the creator's editions by price.
    expect((call('GET /api/videos/s-published/editions').body as Edition[]).map((e) => e.id)).toEqual([
      's-published-early',
      's-published-digital',
      's-published-dvd',
      's-published-box',
    ]);
  });

  it('Creating_an_edition_follows_inventorys_rules', () => {
    const { call, mine } = setup();
    const create = (body: unknown, flags: Flag[] = []) => call('POST /api/editions', { flags, body });
    const dvd = { videoId: 's-unsold', format: 'Dvd', price: 12.5, copies: 50 };

    expect(create({ videoId: '', format: 'Vhs', price: -1, copies: 0 })).toMatchObject({
      status: 400,
      body: {
        type: 'urn:newstore:problem:validation',
        errors: {
          videoId: ['videoId is required.'],
          format: ['format must be one of: Digital, Dvd.'],
          price: ['price must be greater than 0.'],
          copies: ['copies must be between 1 and 10000.'],
        },
      },
    });
    expect(create({ ...dvd, copies: 10001 }).status).toBe(400);
    expect(create({ ...dvd, videoId: 'nope' })).toMatchObject({
      status: 400,
      body: { errors: { videoId: ['videoId names no video.'] } },
    });
    expect(create({ ...dvd, videoId: 'v1' })).toMatchObject({
      status: 403,
      body: { type: 'urn:newstore:problem:not-your-video', title: 'This video belongs to another creator.' },
    });
    expect(create({ ...dvd, videoId: 's-draft' })).toMatchObject({
      status: 409,
      body: { type: 'urn:newstore:problem:video-not-published' },
    });
    expect(create(dvd, ['catalog-down'])).toMatchObject({
      status: 503,
      body: { type: 'urn:newstore:problem:dependency-unavailable' },
    });
    expect(create(dvd, ['signed-out']).status).toBe(401);

    // The smallest price is accepted, and the format is read whatever its case.
    const created = create({ ...dvd, format: 'dvd', price: 0.01, copies: 1 });
    expect(created.status).toBe(201);
    const edition = created.body as CreatorEdition;
    expect(edition).toMatchObject({
      videoId: 's-unsold',
      creatorId: 'mock-user',
      format: 'Dvd',
      price: 0.01,
      copiesTotal: 1,
      copiesLeft: 1,
      copiesSold: 0,
      lockedAt: null,
      endedAt: null,
    });
    // A write answers Inventory's `EditionResponse`: no held copies, no revenue.
    expect(edition).not.toHaveProperty('copiesHeld');
    expect((call('GET /api/videos/s-unsold/editions').body as Edition[]).map((e) => e.id)).toEqual([edition.id]);
    expect(mine('s-unsold').editions).toEqual([
      expect.objectContaining({ id: edition.id, state: 'OnSale', canChange: true, copiesHeld: 0, revenue: 0 }),
    ]);
  });

  it('A_price_the_column_cannot_hold_is_refused_as_inventory_refuses_it', () => {
    const { call } = setup();
    const dvd = { videoId: 's-unsold', format: 'Dvd', copies: 50 };

    // EditionEndpoints.ValidatePrice: a 400 at `price` for a third decimal and for more than numeric(10,2) holds.
    expect(call('POST /api/editions', { body: { ...dvd, price: 4.999 } })).toMatchObject({
      status: 400,
      body: { errors: { price: ['price must have at most two decimal places.'] } },
    });
    expect(call('POST /api/editions', { body: { ...dvd, price: 100_000_000 } })).toMatchObject({
      status: 400,
      body: { errors: { price: ['price must be at most 99999999.99.'] } },
    });
    expect(call('PATCH /api/editions/s-published-digital', { body: { price: 1.234 } })).toMatchObject({
      status: 400,
      body: { errors: { price: ['price must have at most two decimal places.'] } },
    });
    // The largest price the column holds, and two decimals that floating point stores inexactly, are accepted.
    expect(call('POST /api/editions', { body: { ...dvd, price: 99_999_999.99 } }).status).toBe(201);
    expect(call('PATCH /api/editions/s-published-digital', { body: { price: 19.99 } }).status).toBe(200);
  });

  it('A_price_of_0_is_refused_as_inventory_refuses_it', () => {
    const { call } = setup();
    const dvd = { videoId: 's-unsold', format: 'Dvd', copies: 50 };
    const refused = { status: 400, body: { errors: { price: ['price must be greater than 0.'] } } };

    // EditionEndpoints.ValidatePrice: an edition is never free, because Payments refuses an amount of 0.
    expect(call('POST /api/editions', { body: { ...dvd, price: 0 } })).toMatchObject(refused);
    // A create without a price: `CreateEditionRequest.Price` is a `decimal`, so Inventory reads it as 0 and refuses it.
    expect(call('POST /api/editions', { body: dvd })).toMatchObject(refused);
    expect(call('PATCH /api/editions/s-published-digital', { body: { price: 0 } })).toMatchObject(refused);
    expect(call('PATCH /api/editions/s-published-digital', { body: { price: 0.01 } })).toMatchObject({
      status: 200,
      body: { price: 0.01 },
    });
    // A change without a price keeps the price (`UpdateEditionRequest.Price` is a `decimal?`, `request.Price ?? e.Price`).
    expect(call('PATCH /api/editions/s-published-digital', { body: { copies: 10 } })).toMatchObject({
      status: 200,
      body: { price: 0.01, copiesTotal: 10 },
    });
  });

  it('An_open_edition_changes_and_a_locked_or_ended_one_does_not', () => {
    const { call } = setup();
    const patch = (id: string, body: unknown, flags: Flag[] = []) => call(`PATCH /api/editions/${id}`, { flags, body });

    // Open: the price, the copies or both. Unlocked means nothing was ever reserved, so left follows total.
    expect(patch('s-published-digital', { price: 5.5 }).body).toMatchObject({ price: 5.5, copiesTotal: 1000 });
    expect(patch('s-published-digital', { copies: 200 }).body).toMatchObject({
      price: 5.5,
      copiesTotal: 200,
      copiesLeft: 200,
    });
    expect(patch('s-published-digital', {})).toMatchObject({
      status: 400,
      body: { errors: { request: ['price or copies is required.'] } },
    });
    expect(patch('s-published-digital', { price: -1, copies: 0 })).toMatchObject({
      status: 400,
      body: { errors: { price: ['price must be greater than 0.'], copies: ['copies must be between 1 and 10000.'] } },
    });

    expect(patch('s-published-dvd', { price: 1 })).toMatchObject({
      status: 409,
      body: {
        type: 'urn:newstore:problem:edition-locked',
        title: 'The price and the number of copies are fixed once a copy is reserved.',
      },
    });
    expect(patch('s-published-early', { price: 1 })).toMatchObject({
      status: 409,
      body: { type: 'urn:newstore:problem:sale-ended', title: "This edition's sale has ended." },
    });
    // The owner is checked before the body, as Inventory does.
    expect(patch('v1-dvd', {})).toMatchObject({ status: 403, body: { type: 'urn:newstore:problem:not-your-edition' } });
    expect(patch('nope', { price: 1 }).status).toBe(404);
  });

  it('With_the_reserved_flag_a_buyer_gets_in_first_and_the_change_is_refused', () => {
    const { call, read } = setup();

    const refused = call('PATCH /api/editions/s-published-digital', { flags: ['reserved'], body: { price: 9 } });

    expect(refused).toMatchObject({ status: 409, body: { type: 'urn:newstore:problem:edition-locked' } });
    const now = read('s-published-digital');
    expect(now).toMatchObject({ price: 4.99, copiesLeft: 999, copiesHeld: 1, state: 'OnSale', canChange: false });
    expect(now?.lockedAt).not.toBeNull();
  });

  it('Ending_a_sale_withdraws_the_unsold_copies_once', () => {
    const { call, read, wait } = setup();

    const ended = call('POST /api/editions/s-published-dvd/end-sale').body as CreatorEdition;
    expect(ended).toMatchObject({ copiesTotal: 100, copiesLeft: 0, copiesSold: 37 });
    expect(ended.endedAt).not.toBeNull();
    // The three buyers who were paying keep their reservations.
    expect(read('s-published-dvd')).toMatchObject({ state: 'SaleEnded', copiesLeft: 0, copiesHeld: 3 });

    // A second call changes nothing and still answers 200.
    wait(60_000);
    const again = call('POST /api/editions/s-published-dvd/end-sale');
    expect(again.status).toBe(200);
    expect((again.body as CreatorEdition).endedAt).toBe(ended.endedAt);
    expect(
      (call('GET /api/videos/s-published/editions').body as Edition[]).find((e) => e.id === 's-published-dvd'),
    ).toMatchObject({ copiesLeft: 0, onSale: false });
    expect(call('POST /api/editions/v1-dvd/end-sale').status).toBe(403);
    expect(call('POST /api/editions/nope/end-sale').status).toBe(404);
  });

  it('The_sold_copies_of_an_edition_are_listed_by_number_for_its_creator_only', () => {
    const { call } = setup();
    const copies = call('GET /api/editions/s-published-dvd/copies').body as EditionCopy[];

    expect(copies).toHaveLength(37);
    expect(copies.map((c) => c.number)).toEqual(Array.from({ length: 37 }, (_, i) => i + 1));
    expect(copies[0]).toEqual({ number: 1, ownerId: expect.any(String), assignedAt: expect.any(String) });
    expect(call('GET /api/editions/s-published-digital/copies').body).toEqual([]);
    expect(call('GET /api/editions/v1-dvd/copies').status).toBe(403);
  });

  it('Buying_a_copy_of_the_creators_open_edition_locks_it_and_paying_sells_it', () => {
    const { call, mine, read, wait } = setup();

    const order = call('POST /api/orders', { body: { editionId: 's-published-digital' } }).body as Order;
    expect(order.status).toBe('Reserved');

    expect(read('s-published-digital')).toMatchObject({
      copiesLeft: 999,
      copiesHeld: 1,
      copiesSold: 0,
      canChange: false,
    });
    expect(read('s-published-digital')?.lockedAt).not.toBeNull();
    expect(call('PATCH /api/editions/s-published-digital', { body: { price: 1 } }).status).toBe(409);

    // Paid: the held copy becomes a sold one, and its price is counted.
    call(`GET /mock-checkout/pay?order=${order.id}`);
    wait(3000);
    expect((call(`GET /api/orders/${order.id}`).body as Order).status).toBe('Completed');
    expect(read('s-published-digital')).toMatchObject({ copiesHeld: 0, copiesSold: 1, revenue: 4.99 });
    expect(mine().totals).toEqual({ copiesSold: 60, revenue: 1264.62 });
  });

  // --- Phase 8a: Catalog's richer card and lists, and Community's calls ---

  it('The_mock_answers_every_call_of_8a', () => {
    const { call } = setup();
    const list = (query: string) => (call(`GET /api/videos?${query}`).body as PagedResult<MockCard>).items;
    const card = (id: string) => list(`ids=${id}`)[0]!;

    // The card: v1 sells Digital at 4.99 (962 left), DVD at 19.99 and a sold-out USB run; v4 sells nothing.
    expect(card('v1')).toMatchObject({
      category: 'Food',
      cheapestEdition: { format: 'Digital', price: 4.99, copiesLeft: 962 },
      views: expect.any(Number),
      likes: expect.any(Number),
      rating: null,
      ratingCount: 0,
    });
    expect(card('v4').cheapestEdition).toBeNull();
    expect(card('v1')).not.toHaveProperty('tags');
    expect(call('GET /api/videos/v1').body).toMatchObject({
      tags: expect.any(Array),
      channel: { slug: 'orbital-kitchen', subscribers: expect.any(Number) },
    });

    // The list's filters: ids in the order asked without what is not public, a category, on sale, a format.
    expect(list('ids=v3,nope,v1,s-draft').map((v) => v.id)).toEqual(['v3', 'v1']);
    expect(list('category=Food&pageSize=100').every((v) => v.category === 'Food')).toBe(true);
    const onSale = list('onSale=true&pageSize=100');
    expect(onSale.every((v) => v.cheapestEdition !== null)).toBe(true);
    expect(onSale.map((v) => v.id)).not.toContain('v4');
    const dvds = list('format=Dvd&pageSize=100').map((v) => v.id);
    expect(dvds).toContain('v2');
    expect(dvds).not.toContain('v3');
    expect(list('pageSize=12')).toHaveLength(12);
    // Catalog's ten categories, from the one list the app has (src/api/models.ts): each is a filter, anything else a 400.
    for (const category of VIDEO_CATEGORIES) {
      expect(call(`GET /api/videos?category=${encodeURIComponent(category)}`).status, category).toBe(200);
    }
    for (const query of ['category=Nope', 'format=Usb', 'sort=cheap', 'pageSize=101']) {
      expect(call(`GET /api/videos?${query}`).status, query).toBe(400);
    }

    // The sorts: popular has a test of its own; scarce is on sale, the fewest copies left first (v2's last 2 DVDs); new
    // by date.
    const scarce = list('sort=scarce&pageSize=100');
    expect(scarce[0]?.id).toBe('v2');
    expect(scarce.every((v) => v.cheapestEdition !== null)).toBe(true);
    const dates = list('sort=new').map((v) => Date.parse(v.publishedAt));
    expect(dates).toEqual([...dates].sort((a, b) => b - a));

    // A channel's page: its subscribers, and the on-sale filter.
    const kitchen = call('GET /api/channels/orbital-kitchen?onSale=true').body as ChannelPage;
    expect(kitchen.subscribers).toBeGreaterThan(0);
    expect(kitchen.videos.items.length).toBeGreaterThan(0);
    expect(kitchen.videos.items.every((v) => v.cheapestEdition !== null)).toBe(true);

    // Related: the same channel first, never the video itself, at most 12; suggestions: titles that start with the text.
    const related = call('GET /api/videos/v1/related').body as MockCard[];
    expect(related.length).toBeGreaterThan(0);
    expect(related.length).toBeLessThanOrEqual(12);
    expect(related[0]?.channel.slug).toBe('orbital-kitchen');
    expect(related.map((v) => v.id)).not.toContain('v1');
    expect(call('GET /api/videos/nope/related').status).toBe(404);
    expect(call('GET /api/search/suggest?q=SO').body).toEqual([
      'Sourdough in Zero Gravity',
      'Soldering Under a Microscope',
    ]);
    expect(call('GET /api/search/suggest?q=lo').body).toHaveLength(8);
    expect(call('GET /api/search/suggest?q=s').body).toEqual([]);

    // Community: the visitor follows three channels, v1's among them, and has no reaction yet.
    expect(call('GET /api/videos/v1/me').body).toEqual({ reaction: null, subscribed: true });
    const likes = card('v1').likes;
    expect(call('PUT /api/videos/v1/reaction', { body: { value: 'like' } }).status).toBe(204);
    expect(call('GET /api/videos/v1/me').body).toMatchObject({ reaction: 'like' });
    expect(card('v1').likes).toBe(likes + 1);
    expect(call('PUT /api/videos/v1/reaction', { body: { value: 'dislike' } }).status).toBe(204);
    expect(card('v1').likes).toBe(likes);
    expect(call('DELETE /api/videos/v1/reaction').status).toBe(204);
    expect(call('GET /api/videos/v1/me').body).toMatchObject({ reaction: null });
    expect(call('PUT /api/videos/v1/reaction', { body: { value: 'love' } }).status).toBe(400);
    expect(call('PUT /api/videos/s-draft/reaction', { body: { value: 'like' } }).body).toMatchObject({
      status: 404,
      type: 'urn:newstore:problem:video-not-public',
    });

    // Subscriptions, by name; Tape Garden is followed and its count goes up; the own channel is refused.
    const following = () => (call('GET /api/me/subscriptions').body as MySubscriptions).items;
    expect(following().map((c) => c.name)).toEqual(['Long Take Archive', 'North Window', 'Orbital Kitchen']);
    expect(following()[0]).toEqual({
      channelId: 'c-long',
      slug: 'long-take',
      name: 'Long Take Archive',
      avatarPath: null,
    });
    const subscribers = () => (call('GET /api/channels/tape-garden').body as ChannelPage).subscribers;
    const before = subscribers();
    expect(call('PUT /api/channels/c-tape/subscription').status).toBe(204);
    expect(following().map((c) => c.slug)).toContain('tape-garden');
    expect(subscribers()).toBe(before + 1);
    expect(call('DELETE /api/channels/c-tape/subscription').status).toBe(204);
    expect(subscribers()).toBe(before);
    expect(call('PUT /api/channels/c-ada/subscription').body).toMatchObject({
      status: 409,
      type: 'urn:newstore:problem:own-channel',
    });
    expect(call('PUT /api/channels/nope/subscription').status).toBe(404);

    // The feed: ids of the followed channels' videos, newest first, page by page until the cursor is null.
    const ids: string[] = [];
    let cursor: string | null = '';
    do {
      const page = call(`GET /api/me/feed?limit=20${cursor ? `&cursor=${cursor}` : ''}`).body as FeedPage;
      expect(page.items.length).toBeLessThanOrEqual(20);
      ids.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    const followed = new Set(['orbital-kitchen', 'north-window', 'long-take']);
    expect(ids).toEqual(
      list('pageSize=100')
        .filter((v) => followed.has(v.channel.slug))
        .map((v) => v.id),
    );
    expect(call('GET /api/me/feed?cursor=made-up').status).toBe(400);

    // A view counts once per call here (the mock has no 30-minute window), signed out too.
    const viewsBefore = card('v1').views;
    expect(call('POST /api/videos/v1/views', { flags: ['signed-out'] }).status).toBe(202);
    expect(card('v1').views).toBe(viewsBefore + 1);

    // Everything but the view needs a session.
    for (const route of ['GET /api/videos/v1/me', 'GET /api/me/subscriptions', 'GET /api/me/feed']) {
      expect(call(route, { flags: ['signed-out'] }).status, route).toBe(401);
    }
  });

  it('Community_down_fails_only_the_social_calls', () => {
    const { call } = setup();
    const down = (route: string, body?: unknown) => call(route, { flags: ['community-down'], body });

    for (const route of [
      'GET /api/videos/v1/me',
      'PUT /api/videos/v1/reaction',
      'DELETE /api/videos/v1/reaction',
      'PUT /api/channels/c-tape/subscription',
      'DELETE /api/channels/c-tape/subscription',
      'GET /api/me/subscriptions',
      'GET /api/me/feed',
      'POST /api/videos/v1/views',
    ]) {
      expect(down(route, { value: 'like' }), route).toMatchObject({ status: 503, body: { status: 503 } });
    }
    // Catalog, the session and the rest of the visitor's own pages still answer.
    for (const route of [
      'GET /auth/user',
      'GET /api/videos?q=&page=1',
      'GET /api/videos/v1',
      'GET /api/videos/v1/editions',
      'GET /api/videos/v1/related',
      'GET /api/search/suggest?q=so',
      'GET /api/channels/orbital-kitchen?page=1',
      'GET /api/me/copies',
    ]) {
      expect(down(route).status, route).toBe(200);
    }
  });

  it('The_mock_lists_comments_in_both_orders_and_their_replies', () => {
    const { call } = setup();
    const read = (route: string, flags: Flag[] = []) => call(route, { flags }).body as CommentsPage;
    /** Every page of v1's top comments in `sort`, by the cursor. */
    const all = (sort: string) => {
      const items: Comment[] = [];
      let cursor: string | null = null;
      do {
        const page: CommentsPage = read(`GET /api/videos/v1/comments?sort=${sort}${cursor ? `&cursor=${cursor}` : ''}`);
        expect(page.items.length).toBeLessThanOrEqual(20);
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    };

    // v1: its creator's pinned comment first under top, with three replies, and a second page.
    const first = read('GET /api/videos/v1/comments?sort=top');
    expect(first.commentsEnabled).toBe(true);
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).toEqual(expect.any(String));
    const pinned = first.items[0]!;
    expect(pinned).toMatchObject({
      parentId: null,
      pinned: true,
      byCreator: true,
      replies: 3,
      likedByMe: false,
      author: { name: 'Orbital Kitchen', channelSlug: 'orbital-kitchen' },
    });
    // Top: the pin, then likes, then newest. Newest: by date. Both hold every top comment once.
    const top = all('top');
    const rest = top.slice(1);
    expect(rest.some((c) => c.pinned)).toBe(false);
    const byLikes = [...rest].sort((a, b) => b.likes - a.likes || b.createdAt.localeCompare(a.createdAt));
    expect(rest.map((c) => c.id)).toEqual(byLikes.map((c) => c.id));
    const newest = all('newest');
    const dates = newest.map((c) => c.createdAt);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(newest.map((c) => c.id).sort()).toEqual(top.map((c) => c.id).sort());
    expect(new Set(top.map((c) => c.id)).size).toBe(top.length);
    // The total is Community's count of the visible comments, replies included.
    expect(first.total).toBe(top.reduce((sum, c) => sum + c.replies, top.length));
    // Without a sort Community answers newest. An unknown sort, and a cursor of the other sort, are refused.
    expect(read('GET /api/videos/v1/comments').items).toEqual(newest.slice(0, 20));
    expect(call('GET /api/videos/v1/comments?sort=oldest').status).toBe(400);
    expect(call(`GET /api/videos/v1/comments?sort=newest&cursor=${first.nextCursor}`).status).toBe(400);

    // The pinned comment's replies, oldest first, on one page.
    const replies = call(`GET /api/comments/${pinned.id}/replies`).body as RepliesPage;
    expect(replies.items).toHaveLength(3);
    expect(replies.nextCursor).toBeNull();
    expect(replies.items.every((r) => r.parentId === pinned.id)).toBe(true);
    expect(replies.items.map((r) => r.createdAt)).toEqual(replies.items.map((r) => r.createdAt).sort());
    // Another comment has more answers than a page holds (20): the second page follows its cursor, oldest first.
    const asked = top.find((c) => c.replies > 20)!;
    const page1 = call(`GET /api/comments/${asked.id}/replies`).body as RepliesPage;
    expect(page1.items).toHaveLength(20);
    const page2 = call(`GET /api/comments/${asked.id}/replies?cursor=${page1.nextCursor}`).body as RepliesPage;
    expect(page2.nextCursor).toBeNull();
    const answers = [...page1.items, ...page2.items];
    expect(answers).toHaveLength(asked.replies);
    expect(answers.every((r) => r.parentId === asked.id && r.createdAt > asked.createdAt)).toBe(true);
    expect(answers.map((r) => r.createdAt)).toEqual(answers.map((r) => r.createdAt).sort());
    expect(call(`GET /api/comments/${asked.id}/replies?cursor=top-20`).status).toBe(400);

    // v2's comments are off; another public video has none yet; `?mock=empty` empties v1's.
    const none = { commentsEnabled: true, total: 0, items: [], nextCursor: null };
    expect(read('GET /api/videos/v2/comments?sort=top')).toEqual({ ...none, commentsEnabled: false });
    expect(read('GET /api/videos/v3/comments?sort=top')).toEqual(none);
    expect(read('GET /api/videos/v1/comments?sort=top', ['empty'])).toEqual(none);
    // Anyone may read; a video that is not public and an unknown comment are 404s; Community down is a 503.
    expect(call('GET /api/videos/v1/comments?sort=top', { flags: ['signed-out'] }).status).toBe(200);
    expect(call(`GET /api/comments/${pinned.id}/replies`, { flags: ['signed-out'] }).status).toBe(200);
    expect(call('GET /api/videos/s-draft/comments?sort=top').body).toMatchObject({
      status: 404,
      type: 'urn:newstore:problem:video-not-public',
    });
    expect(call('GET /api/comments/nope/replies').body).toMatchObject({
      status: 404,
      type: 'urn:newstore:problem:not-found',
    });
    for (const route of ['GET /api/videos/v1/comments?sort=top', `GET /api/comments/${pinned.id}/replies`]) {
      expect(call(route, { flags: ['community-down'] }).status, route).toBe(503);
    }
  });

  it('The_mock_writes_comments_as_Community_will', () => {
    const { call, wait } = setup();
    const newest = () => call('GET /api/videos/v1/comments?sort=newest').body as CommentsPage;
    const problemOf = (answer: MockResponse) => ({
      status: answer.status,
      type: (answer.body as { type?: string }).type?.replace('urn:newstore:problem:', ''),
    });
    const totalBefore = newest().total;

    // A comment: 201 with the comment as stored, trimmed, under the visitor's channel; first under newest, counted.
    const posted = call('POST /api/videos/v1/comments', { body: { text: '  Hello there  ' } });
    expect(posted.status).toBe(201);
    const mine = posted.body as Comment;
    expect(mine).toMatchObject({
      videoId: 'v1',
      parentId: null,
      text: 'Hello there',
      author: { id: 'mock-user', name: 'Ada’s Workshop', channelSlug: 'ada-workshop' },
      byCreator: false,
      likes: 0,
      replies: 0,
      edited: false,
      likedByMe: false,
    });
    expect(newest().items[0]?.id).toBe(mine.id);
    expect(newest().total).toBe(totalBefore + 1);

    // A reply goes under its top comment, and so does a reply to that reply.
    const reply = call('POST /api/videos/v1/comments', { body: { text: 'Me too', parentId: mine.id } }).body as Comment;
    expect(reply.parentId).toBe(mine.id);
    const deeper = call('POST /api/videos/v1/comments', { body: { text: 'And me', parentId: reply.id } })
      .body as Comment;
    expect(deeper.parentId).toBe(mine.id);
    expect(newest().items[0]).toMatchObject({ id: mine.id, replies: 2 });
    expect(newest().total).toBe(totalBefore + 3);

    // The text is 1 to 2,000 characters once trimmed.
    for (const text of ['   ', 'x'.repeat(2001), 42]) {
      const refused = call('POST /api/videos/v1/comments', { body: { text } });
      expect(refused.status, String(text)).toBe(400);
      expect((refused.body as { errors: Record<string, string[]> }).errors).toHaveProperty('text');
    }
    expect(call('POST /api/videos/v1/comments', { body: { text: 'x'.repeat(2000) } }).status).toBe(201);
    // Not public, a parent that is not there, comments off.
    expect(problemOf(call('POST /api/videos/s-draft/comments', { body: { text: 'Hi' } }))).toEqual({
      status: 404,
      type: 'video-not-public',
    });
    expect(problemOf(call('POST /api/videos/v1/comments', { body: { text: 'Hi', parentId: 'nope' } }))).toEqual({
      status: 404,
      type: 'not-found',
    });
    expect(problemOf(call('POST /api/videos/v2/comments', { body: { text: 'Hi' } }))).toEqual({
      status: 409,
      type: 'comments-off',
    });
    // Those were ten calls: a minute passes before the next, so the gateway's limit (below) refuses none of them.
    wait(60_000);

    // An edit: the author's own, 200 with `edited`; anyone else's is 403.
    const edited = call(`PATCH /api/comments/${mine.id}`, { body: { text: ' Hello again ' } });
    expect(edited).toMatchObject({ status: 200, body: { id: mine.id, text: 'Hello again', edited: true } });
    expect(newest().items.find((c) => c.id === mine.id)).toMatchObject({ text: 'Hello again', edited: true });
    expect(call(`PATCH /api/comments/${mine.id}`, { body: { text: '' } }).status).toBe(400);
    expect(problemOf(call('PATCH /api/comments/cm-1', { body: { text: 'Mine now' } }))).toEqual({
      status: 403,
      type: 'not-yours',
    });

    // v2's comments were turned off after Ada wrote one: a reply to it, its edit and a read of its replies are 409;
    // she can still delete it.
    const off = { status: 409, type: 'comments-off' };
    expect(problemOf(call('POST /api/videos/v2/comments', { body: { text: 'Hi', parentId: 'cm-v2' } }))).toEqual(off);
    expect(problemOf(call('PATCH /api/comments/cm-v2', { body: { text: 'Hi' } }))).toEqual(off);
    expect(problemOf(call('GET /api/comments/cm-v2/replies'))).toEqual(off);
    expect(call('DELETE /api/comments/cm-v2').status).toBe(204);

    // A delete: 204, and twice; the comment and its replies leave the list and the count. Someone else's is 403, an
    // id that never was is 404.
    const countBefore = newest().total;
    expect(problemOf(call('DELETE /api/comments/cm-1'))).toEqual({ status: 403, type: 'not-yours' });
    expect(call(`DELETE /api/comments/${mine.id}`).status).toBe(204);
    expect(call(`DELETE /api/comments/${mine.id}`).status).toBe(204);
    expect(call(`DELETE /api/comments/${reply.id}`).status).toBe(204);
    expect(newest().items.some((c) => c.id === mine.id)).toBe(false);
    expect(newest().total).toBe(countBefore - 3);
    expect(problemOf(call(`GET /api/comments/${mine.id}/replies`))).toEqual({ status: 404, type: 'not-found' });
    expect(problemOf(call(`PATCH /api/comments/${mine.id}`, { body: { text: 'Back' } }))).toEqual({
      status: 404,
      type: 'not-found',
    });
    expect(problemOf(call('DELETE /api/comments/nope'))).toEqual({ status: 404, type: 'not-found' });

    // The gateway's limit: 10 comments a minute per user, then 429 until the minute has passed. It counts every call it
    // lets through, whatever Community answers.
    wait(60_000);
    for (let i = 0; i < 10; i++) {
      expect(call('POST /api/videos/v1/comments', { body: { text: `No. ${i}` } }).status).toBe(201);
    }
    expect(problemOf(call('POST /api/videos/v1/comments', { body: { text: 'Eleventh' } }))).toEqual({
      status: 429,
      type: 'too-many-requests',
    });
    wait(60_000);
    expect(call('POST /api/videos/v1/comments', { body: { text: 'Later' } }).status).toBe(201);

    // Writing needs a session; Community down answers 503.
    for (const route of ['POST /api/videos/v1/comments', 'PATCH /api/comments/cm-1', 'DELETE /api/comments/cm-1']) {
      expect(call(route, { flags: ['signed-out'], body: { text: 'Hi' } }).status, route).toBe(401);
      expect(call(route, { flags: ['community-down'], body: { text: 'Hi' } }).status, route).toBe(503);
    }
  });

  // --- Catalog as A9 built it (src/Services/Catalog/Videos/) ---

  it('A_card_carries_its_cheapest_and_its_scarcest_edition_and_a_videos_details_neither', () => {
    const { call, world } = setup();
    const list = (query: string) => (call(`GET /api/videos?${query}`).body as PagedResult<MockCard>).items;
    const card = (id: string) => list(`ids=${id}`)[0]!;

    // Of the editions on sale, the lowest price and the fewest copies left. v1 sells Digital at 4.99 (962 left), DVD at
    // 19.99 (37 left) and a sold-out USB run; v2 sells Digital at 4.99 (1,000 left) and the last 2 DVDs at 29.
    expect(card('v1')).toMatchObject({
      cheapestEdition: { format: 'Digital', price: 4.99, copiesLeft: 962 },
      scarcestEdition: { format: 'Dvd', price: 19.99, copiesLeft: 37 },
    });
    expect(card('v2').scarcestEdition).toEqual({ format: 'Dvd', price: 29, copiesLeft: 2 });
    // Nothing on sale: both are null, on every card, never absent.
    expect(card('v4')).toMatchObject({ cheapestEdition: null, scarcestEdition: null });
    expect(list('pageSize=100').every((v) => v.scarcestEdition !== undefined)).toBe(true);
    // Among equally scarce editions, the cheaper (VideoQueries.WithEditionsAsync).
    const onSale = { copiesTotal: 10, copiesLeft: 5, onSale: true };
    world.editions.set('v3', [
      { id: 'v3-digital', format: 'Digital', price: 6.5, ...onSale },
      { id: 'v3-dvd', format: 'Dvd', price: 9, ...onSale },
    ]);
    expect(card('v3').scarcestEdition).toEqual({ format: 'Digital', price: 6.5, copiesLeft: 5 });

    // A video's details carry no edition (Catalog's `VideoDetails`): its page reads them from `/editions`.
    const details = call('GET /api/videos/v1').body;
    expect(details).toMatchObject({ category: 'Food', tags: ['cooking', 'space'] });
    expect(details).not.toHaveProperty('cheapestEdition');
    expect(details).not.toHaveProperty('scarcestEdition');
  });

  it('The_list_takes_and_refuses_what_Catalogs_takes_and_refuses', () => {
    const { call } = setup();
    const list = (query: string) => (call(`GET /api/videos?${query}`).body as PagedResult<MockCard>).items;
    const refusal = (query: string) => {
      const answer = call(`GET /api/videos?${query}`);
      return { status: answer.status, errors: (answer.body as { errors?: Record<string, string[]> }).errors };
    };

    // copiesLeftUnder: only videos with an edition on sale that has fewer copies left, so the card's scarcest edition
    // has fewer. "Almost sold out" asks for under 10: v2's last 2 DVDs are in, v1's 37 are not.
    const under10 = list('copiesLeftUnder=10&pageSize=100');
    expect(under10.map((v) => v.id)).toContain('v2');
    expect(under10.map((v) => v.id)).not.toContain('v1');
    expect(under10.every((v) => v.scarcestEdition !== null && v.scarcestEdition.copiesLeft < 10)).toBe(true);
    expect(list('onSale=true&sort=scarce&copiesLeftUnder=10&pageSize=12')[0]?.scarcestEdition).toEqual({
      format: 'Dvd',
      price: 29,
      copiesLeft: 2,
    });
    // A whole number in digits, from 1 to 10,000 (VideoFilter.cs parses it with NumberStyles.None); anything else is a
    // 400 at `copiesLeftUnder` with Catalog's message.
    for (const value of ['1', '10000']) {
      expect(call(`GET /api/videos?copiesLeftUnder=${value}`).status, value).toBe(200);
    }
    for (const value of ['0', '10001', 'ten', '2.5', '-1', '%2B5', '']) {
      expect(refusal(`copiesLeftUnder=${value}`), value).toEqual({
        status: 400,
        errors: { copiesLeftUnder: ['copiesLeftUnder must be a whole number from 1 to 10000.'] },
      });
    }

    // sort: `new`, `scarce` and `popular`, as Catalog has them, exactly.
    for (const value of ['new', 'scarce', 'popular']) {
      expect(call(`GET /api/videos?sort=${value}`).status, value).toBe(200);
    }
    for (const value of ['New', 'cheap', '']) {
      expect(refusal(`sort=${value}`).errors, value).toHaveProperty('sort');
    }

    // ids: at most 50, each card once, where it was first asked for (Catalog's `ByIdsAsync`).
    expect(list('ids=v3,v1,v3,v1').map((v) => v.id)).toEqual(['v3', 'v1']);
    expect(call('GET /api/videos?ids=v3,nope').body).toMatchObject({ page: 1, pageSize: 50, total: 1 });
    // The other filters apply first, then the order asked (`v4` sells nothing).
    expect(list('ids=v4,v2,v1&onSale=true').map((v) => v.id)).toEqual(['v2', 'v1']);
    const fifty = Array.from({ length: 50 }, (_, i) => `v${i + 1}`);
    expect(list(`ids=${fifty.join(',')}`)).toHaveLength(50);
    expect(refusal(`ids=${[...fifty, 'v1'].join(',')}`).errors).toEqual({ ids: ['ids takes at most 50 ids.'] });
  });

  it('Popular_is_Catalogs_order_by_the_last_seven_days_views_then_the_higher_id', () => {
    // Catalog's `VideoQueries`: only videos with Community's stats, the most views of the last seven days first, then
    // the higher id. A card's `views` counts every day, so v1, the most viewed, comes last.
    const { world, call } = setup();
    world.stats.clear();
    world.stats.set('v1', { views: 9_000, likes: 0, viewsLast7Days: 5 });
    world.stats.set('v2', { views: 10, likes: 0, viewsLast7Days: 50 });
    world.stats.set('v3', { views: 20, likes: 0, viewsLast7Days: 5 });

    const popular = call('GET /api/videos?sort=popular&pageSize=100').body as PagedResult<MockCard>;

    expect(popular.items.map((v) => v.id)).toEqual(['v2', 'v3', 'v1']);
    expect(popular.total).toBe(3);
  });
});
