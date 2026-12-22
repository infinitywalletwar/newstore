import { describe, expect, it } from 'vitest';
import type { Order, PagedResult, ShipmentDetails, UploadState, VideoSummary } from '../src/api/models';
import { respond, type Flag, type MockResponse } from './api.ts';
import { createWorld } from './world.ts';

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
  return { world, call, wait: (ms: number) => (now += ms) };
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
      'GET /api/uploads/upload-s-uploading',
      'GET /api/delivery/warehouse',
      'GET /api/shipments/moving',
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

    expect(first.items).toHaveLength(20);
    expect(first.total).toBe(26);
    expect(second.items).toHaveLength(6);
    expect(found.items.map((v) => v.title)).toEqual(['Sourdough in Zero Gravity']);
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
});
