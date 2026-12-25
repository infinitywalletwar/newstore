import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { replaceBrowserLocation } from '../../api/browser-location';
import type { MyCopy, ShipmentSummary, VideoDetails } from '../../api/models';
import { VIDEO_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { formatDateTime } from '../../ui/format';
import { CopiesPage } from './CopiesPage';

const COPIES = 'GET /api/me/copies';
const SHIPMENTS = 'GET /api/me/shipments';
const DOWNLOADS = 'POST /api/downloads';

const copy = (n: number, format = 'Digital', over: Partial<MyCopy> = {}): MyCopy => ({
  orderId: `o${n}`,
  editionId: 'e1',
  videoId: 'v1',
  format,
  copyNumber: n,
  price: 9.5,
  completedAt: '2026-01-01T00:00:00Z',
  ...over,
});
const summary = (over: Partial<ShipmentSummary> = {}): ShipmentSummary => ({
  id: 'sh1',
  orderId: 'o1',
  copyNumber: 7,
  videoId: 'v1',
  status: 'InTransit',
  createdAt: '2026-01-01T00:00:00Z',
  deliveredAt: null,
  ...over,
});

const video = (over: Partial<VideoDetails> = {}): VideoDetails => ({
  id: 'v1',
  title: 'Sourdough in Zero Gravity',
  description: 'Bread',
  durationSeconds: 60,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Bakery', slug: 'bakery', subscribers: 0 },
  thumbnailUrl: null,
  playbackUrl: null,
  tags: [],
  ...VIDEO_DEFAULTS,
  ...over,
});
const VIDEO = (id: string) => `GET /api/videos/${id}`;

/** The fake API with the catalog answering v1 and v2, because each row reads its copy's video. A test can override. */
function fakeStore() {
  const api = fakeApi();
  api.on(VIDEO('v1'), json(video()));
  api.on(VIDEO('v2'), json(video({ id: 'v2', title: 'Night Market' })));
  return api;
}

const renderCopies = () => renderPage(<CopiesPage />, { path: '/me/copies' });
/** The row of the copy at `index`, in the order the API sent them. */
const row = (index: number) => screen.getAllByTestId('copy-row')[index]!;

describe('my copies', () => {
  it('My_copies_lists_each_copy', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(3), copy(2)]));
    // Never answered, as in the Angular spec: the copies do not wait for the shipments.
    api.hold(SHIPMENTS);
    renderCopies();

    expect(await screen.findAllByTestId('copy-row')).toHaveLength(2);
    expect(row(0)).toHaveTextContent('#3');
    expect(row(0)).toHaveTextContent('—');
    // What the React page writes: the format's badge, the price with two decimals, the date by formatDateTime.
    expect(within(row(0)).getByText('Digital')).toBeInTheDocument();
    expect(row(0)).toHaveTextContent('9.50');
    expect(within(row(0)).getByText(formatDateTime('2026-01-01T00:00:00Z'))).toHaveAttribute(
      'dateTime',
      '2026-01-01T00:00:00Z',
    );
  });

  it('My_copies_show_each_videos_title_and_cover', async () => {
    const api = fakeStore();
    api.on(VIDEO('v1'), json(video({ thumbnailUrl: 'http://localhost:4566/newstore-media/hls/v1/thumbnail.jpg' })));
    const night = api.hold(VIDEO('v2'));
    api.on(COPIES, json([copy(1), copy(2, 'Dvd', { videoId: 'v2' })]));
    api.on(SHIPMENTS, json([]));
    renderCopies();

    await screen.findAllByTestId('copy-row');
    const title = await within(row(0)).findByRole('link', { name: 'Sourdough in Zero Gravity' });
    expect(title).toHaveAttribute('href', '/videos/v1');
    expect(row(0).querySelector('img')).toHaveAttribute(
      'src',
      'http://localhost:4566/newstore-media/hls/v1/thumbnail.jpg',
    );
    // While its video loads, a row has a placeholder where the title goes: no link yet, and no "unavailable".
    expect(within(row(1)).queryByRole('link')).toBeNull();
    expect(row(1)).not.toHaveTextContent('Video unavailable');
    expect(row(1)).toHaveTextContent('#2');

    night.respond(json(video({ id: 'v2', title: 'Night Market' })));
    expect(await within(row(1)).findByRole('link', { name: 'Night Market' })).toHaveAttribute('href', '/videos/v2');
  });

  it('My_copies_name_each_videos_channel_with_a_link_to_it', async () => {
    const api = fakeStore();
    const north = { id: 'c2', name: 'North Window', slug: 'north-window', subscribers: 0 };
    api.on(VIDEO('v2'), json(video({ id: 'v2', title: 'Night Market', channel: north })));
    api.on(VIDEO('v3'), problem(503));
    api.on(COPIES, json([copy(1), copy(2, 'Digital', { videoId: 'v2' }), copy(3, 'Digital', { videoId: 'v3' })]));
    api.on(SHIPMENTS, json([]));
    renderCopies();

    await screen.findAllByTestId('copy-row');
    const bakery = await within(row(0)).findByTestId('channel-link');
    expect(bakery).toHaveAccessibleName('Bakery');
    expect(bakery).toHaveAttribute('href', '/channels/bakery');
    expect(await within(row(1)).findByTestId('channel-link')).toHaveAttribute('href', '/channels/north-window');
    // A video that could not be read names no channel.
    expect(await within(row(2)).findByText('Video unavailable')).toBeInTheDocument();
    expect(within(row(2)).queryByTestId('channel-link')).toBeNull();
    // The channel comes with the video's own read: no call of its own.
    expect(api.requests.filter((r) => r.path.startsWith('/api/channels'))).toHaveLength(0);
    expect(api.calls(VIDEO('v1'))).toHaveLength(1);
  });

  it('My_copies_stay_usable_when_a_video_does_not_load', async () => {
    const location = replaceBrowserLocation({
      origin: window.location.origin,
      pathname: '/me/copies',
      search: '',
      href: '',
    });
    const api = fakeStore();
    api.on(VIDEO('v2'), problem(503));
    api.on(VIDEO('v3'), problem(404, { title: 'Not Found' }));
    api.on(
      COPIES,
      json([copy(1), copy(2, 'Digital', { videoId: 'v2' }), copy(3, 'Dvd', { videoId: 'v3', price: 19 })]),
    );
    api.on(SHIPMENTS, json([summary({ id: 'sh3', orderId: 'o3', status: 'Delivered' })]));
    api.on(
      DOWNLOADS,
      json({ url: 'http://x/originals/v2?sig=1', expiresAt: '2026-01-01T00:10:00Z', fileName: 'b.mp4' }),
    );
    const { user } = renderCopies();

    await screen.findAllByTestId('copy-row');
    expect(await within(row(0)).findByRole('link', { name: 'Sourdough in Zero Gravity' })).toBeInTheDocument();
    // A video that failed (503) or is gone (404) leaves its row in place, quietly, with nothing to open.
    expect(await within(row(1)).findByText('Video unavailable')).toBeInTheDocument();
    expect(await within(row(2)).findByText('Video unavailable')).toBeInTheDocument();
    expect(within(row(1)).queryByRole('link')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    // The copy itself is all there: its number, format, price, delivery and download.
    expect(row(1)).toHaveTextContent('#2');
    expect(row(1)).toHaveTextContent('Digital');
    expect(row(1)).toHaveTextContent('9.50');
    expect(row(2)).toHaveTextContent('#3');
    expect(row(2)).toHaveTextContent('DVD');
    expect(row(2)).toHaveTextContent('19.00');
    expect(await within(row(2)).findByTestId('track-link')).toHaveAttribute('href', '/shipments/sh3');
    expect(within(row(2)).getByTestId('delivery-status')).toHaveTextContent('Delivered');

    await user.click(within(row(1)).getByTestId('download'));
    await waitFor(() => expect(location.href).toBe('http://x/originals/v2?sig=1'));
    expect(api.calls(DOWNLOADS)[0]?.body).toEqual({ videoId: 'v2' });
  });

  it('Copies_of_the_same_video_make_one_read', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(1, 'Dvd'), copy(2, 'Digital'), copy(3, 'Usb', { videoId: 'v2' })]));
    api.on(SHIPMENTS, json([]));
    renderCopies();

    expect(await screen.findAllByRole('link', { name: 'Sourdough in Zero Gravity' })).toHaveLength(2);
    expect(await screen.findByRole('link', { name: 'Night Market' })).toBeInTheDocument();
    expect(api.calls(VIDEO('v1'))).toHaveLength(1);
    expect(api.calls(VIDEO('v2'))).toHaveLength(1);
  });

  it('My_copies_shows_each_physical_copys_status_and_a_track_link', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(2, 'Dvd'), copy(1, 'Digital')]));
    api.on(SHIPMENTS, json([summary({ id: 'sh2', orderId: 'o2', status: 'PickedUp' })]));
    renderCopies();

    await screen.findAllByTestId('copy-row');
    const track = await within(row(0)).findByTestId('track-link');
    expect(within(row(0)).getByTestId('delivery-status')).toHaveTextContent('Picked up');
    expect(track).toHaveAttribute('href', '/shipments/sh2');
    expect(within(row(1)).getByTestId('delivery-status').textContent?.trim()).toBe('—');
    expect(within(row(1)).queryByTestId('track-link')).toBeNull();
  });

  it('My_copies_stay_listed_when_the_shipments_call_fails', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(2, 'Dvd')]));
    api.on(SHIPMENTS, problem(503));
    renderCopies();

    await waitFor(() => expect(screen.getByTestId('delivery-status').textContent?.trim()).toBe('—'));
    expect(screen.getAllByTestId('copy-row')).toHaveLength(1);
    // A failed shipments call is not an error: nothing says so.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Download_opens_the_link', async () => {
    const location = replaceBrowserLocation({
      origin: window.location.origin,
      pathname: '/me/copies',
      search: '',
      href: '',
    });
    const api = fakeStore();
    api.on(COPIES, json([copy(1, 'Digital'), copy(2, 'Physical')]));
    api.on(SHIPMENTS, json([]));
    const post = api.hold(DOWNLOADS);
    const { user } = renderCopies();
    expect(await screen.findAllByTestId('download')).toHaveLength(1);

    await user.click(screen.getByTestId('download'));
    expect((await post.request).body).toEqual({ videoId: 'v1' });
    // On its way: a second click cannot ask for a second link.
    await waitFor(() => expect(screen.getByTestId('download')).toBeDisabled());
    post.respond(
      json({
        url: 'http://localhost:4566/newstore-media/originals/x?sig=1',
        expiresAt: '2026-01-01T00:10:00Z',
        fileName: 'a.mp4',
      }),
    );

    await waitFor(() => expect(location.href).toBe('http://localhost:4566/newstore-media/originals/x?sig=1'));
    // A download does not replace the page, so the button is ready for another one.
    await waitFor(() => expect(screen.getByTestId('download')).toBeEnabled());
    expect(api.calls(DOWNLOADS)).toHaveLength(1);
  });

  it('One_download_at_a_time_on_the_page', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(1, 'Digital'), copy(2, 'Digital', { videoId: 'v2' })]));
    api.on(SHIPMENTS, json([]));
    const post = api.hold(DOWNLOADS);
    const { user } = renderCopies();
    const [first, second] = await screen.findAllByTestId('download');

    await user.click(first!);
    await post.request;

    // The first link is on its way: its button is busy, and no other row can ask for a second one meanwhile.
    await waitFor(() => expect(first).toHaveAttribute('aria-busy', 'true'));
    expect(second).toBeDisabled();
    expect(second).not.toHaveAttribute('aria-busy');
    await user.click(second!);
    expect(api.calls(DOWNLOADS)).toHaveLength(1);

    post.respond(json({ url: 'http://localhost:4566/x?sig=1', expiresAt: '2026-01-01T00:10:00Z', fileName: 'a.mp4' }));
    await waitFor(() => expect(second).toBeEnabled());
    expect(first).toBeEnabled();
  });

  it('Download_shows_the_problem_title_and_a_new_attempt_clears_it', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(1), copy(2, 'Digital', { videoId: 'v2' })]));
    api.on(SHIPMENTS, json([]));
    api.on(
      DOWNLOADS,
      problem(404, { type: 'urn:newstore:problem:no-original', title: 'This video has no original to download.' }),
    );
    const { user } = renderCopies();
    await screen.findAllByTestId('copy-row');

    await user.click(within(row(0)).getByTestId('download'));

    // Next to the Download that failed, and only there.
    const error = await within(row(0)).findByTestId('download-error');
    expect(error).toHaveTextContent('This video has no original to download.');
    expect(error).toHaveAttribute('role', 'alert');
    expect(screen.getAllByTestId('download-error')).toHaveLength(1);
    expect(within(row(0)).getByTestId('download')).toBeEnabled();

    // Any new attempt clears it, in this row or another, while the new call is on its way.
    const again = api.hold(DOWNLOADS);
    await user.click(within(row(1)).getByTestId('download'));
    expect((await again.request).body).toEqual({ videoId: 'v2' });
    await waitFor(() => expect(screen.queryByTestId('download-error')).toBeNull());
  });

  it('Download_shows_nothing_on_a_401', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(1)]));
    api.on(SHIPMENTS, json([]));
    const post = api.hold(DOWNLOADS);
    const { user } = renderCopies();

    await user.click(await screen.findByTestId('download'));
    await post.request;
    await waitFor(() => expect(screen.getByTestId('download')).toBeDisabled());
    post.respond(
      problem(401, { type: 'urn:newstore:problem:session-expired', title: 'Your session ended. Sign in again.' }),
    );

    // The shell says that the session ended; the page adds nothing.
    await waitFor(() => expect(screen.getByTestId('download')).toBeEnabled());
    expect(screen.queryByTestId('download-error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('My_copies_say_when_there_are_none', async () => {
    const api = fakeStore();
    api.on(COPIES, json([]));
    api.on(SHIPMENTS, json([]));
    renderCopies();

    expect(await screen.findByText('You have no copies yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse videos' })).toHaveAttribute('href', '/');
    expect(screen.queryByTestId('copy-row')).toBeNull();
  });

  it('My_copies_offer_a_retry_when_they_do_not_load', async () => {
    const api = fakeStore();
    api.on(COPIES, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    api.on(SHIPMENTS, json([]));
    const { user } = renderCopies();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load your copies.');
    expect(alert).toHaveTextContent('The service is not available. Try again in a moment.');
    expect(screen.queryByTestId('copy-row')).toBeNull();

    api.on(COPIES, json([copy(1)]));
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByTestId('copy-row')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('My_copies_show_skeletons_while_they_load', async () => {
    const api = fakeStore();
    const held = api.hold(COPIES);
    api.on(SHIPMENTS, json([]));
    renderCopies();

    expect(await screen.findByRole('status', { name: 'Loading your copies' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'My copies' })).toBeInTheDocument();
    expect(screen.queryByTestId('copy-row')).toBeNull();
    // Both reads start at once: the shipments do not wait for the copies.
    expect(api.calls(SHIPMENTS)).toHaveLength(1);

    held.respond(json([copy(1)]));
    expect(await screen.findByTestId('copy-row')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading your copies' })).toBeNull();
  });

  it('My_copies_show_a_dvds_delivery_once_the_shipments_arrive', async () => {
    const api = fakeStore();
    api.on(COPIES, json([copy(2, 'Dvd')]));
    const held = api.hold(SHIPMENTS);
    renderCopies();

    // While the shipments load, a DVD's cell says neither a status nor "no shipment".
    expect(within(await screen.findByTestId('copy-row')).getByTestId('delivery-status').textContent).toBe('');

    held.respond(json([summary({ id: 'sh2', orderId: 'o2', status: 'Delivered' })]));
    await waitFor(() => expect(screen.getByTestId('delivery-status')).toHaveTextContent('Delivered'));
    expect(screen.getByTestId('track-link')).toHaveAttribute('href', '/shipments/sh2');
  });

  it('My_copies_offer_the_sign_in_after_a_401', async () => {
    const api = fakeStore();
    api.on(COPIES, problem(401));
    api.on(SHIPMENTS, problem(401));
    renderCopies();

    expect(await screen.findByText('Sign in to see your copies.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('My_copies_leave_an_ended_session_to_the_shell', async () => {
    const api = fakeStore();
    const ended = problem(401, {
      type: 'urn:newstore:problem:session-expired',
      title: 'Your session ended. Sign in again.',
    });
    api.on(COPIES, ended);
    api.on(SHIPMENTS, ended);
    renderCopies();

    expect(await screen.findByText('Sign in to see your copies.')).toBeInTheDocument();
    // The shell shows "Your session ended. Sign in again." with its own Sign in; the page says neither a second time.
    expect(screen.queryByText(/Your session ended/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
