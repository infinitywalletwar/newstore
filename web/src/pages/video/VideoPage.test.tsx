import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { replaceBrowserLocation } from '../../api/browser-location';
import type { Edition, Order, VideoDetails } from '../../api/models';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { session } from '../../auth/session';
import type { DeliveryFormProps } from '../../delivery/DeliveryForm';
import { fakeApi, json, problem, type FakeApi } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { VideoPage } from './VideoPage';

const { delivery } = vi.hoisted(() => ({
  delivery: { address: 'Alexanderplatz 1, 10178 Berlin', latitude: 52.5219, longitude: 13.4132 },
}));

// The real form brings Leaflet and has tests of its own (src/delivery/). Here it only has to confirm or cancel.
vi.mock('../../delivery/DeliveryForm', () => ({
  DeliveryForm: ({ busy, onConfirm, onCancel }: DeliveryFormProps) => (
    <div data-testid="delivery-form">
      <button type="button" data-testid="confirm-buy" disabled={busy} onClick={() => onConfirm(delivery)}>
        Confirm
      </button>
      <button type="button" data-testid="cancel-buy" onClick={onCancel}>
        Cancel
      </button>
    </div>
  ),
}));

// The player has tests of its own (VideoPlayer.test.tsx). Here hls.js only has to load.
vi.mock('hls.js', () => ({ default: { isSupported: () => false } }));

const video = (over: Partial<VideoDetails> = {}): VideoDetails => ({
  id: 'v1',
  title: 'Sourdough',
  description: 'Bread',
  durationSeconds: 60,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Bakery', slug: 'bakery', subscribers: 0 },
  thumbnailUrl: null,
  playbackUrl: null,
  tags: [],
  ...CARD_DEFAULTS,
  ...over,
});
const edition = (over: Partial<Edition> = {}): Edition => ({
  id: 'e1',
  format: 'Digital',
  price: 9.5,
  copiesTotal: 10,
  copiesLeft: 4,
  onSale: true,
  ...over,
});
const dvd = () => edition({ id: 'e2', format: 'Dvd' });
const order = (over: Partial<Order> = {}): Order => ({
  id: 'o1',
  editionId: 'e1',
  videoId: 'v1',
  format: 'Digital',
  price: 9.5,
  status: 'Reserved',
  reservedUntil: '2026-01-01T01:00:00Z',
  checkoutUrl: null,
  copyNumber: null,
  ...over,
});
const ann = { isAuthenticated: true, sub: 's', name: 'Ann', logoutUrl: '/auth/logout?sid=1' };

async function signIn(api: FakeApi, signedIn: boolean) {
  api.on('GET /auth/user', json(signedIn ? ann : { isAuthenticated: false }));
  await session.load();
}

/** Opens `/videos/v1` with the session already answered, unless `session` is 'loading'. */
async function open({
  session: who = 'signed-in',
  editions = [edition()],
  details = video(),
}: { session?: 'signed-in' | 'signed-out' | 'loading'; editions?: Edition[]; details?: VideoDetails } = {}) {
  const api = fakeApi();
  if (who !== 'loading') {
    await signIn(api, who === 'signed-in');
  }
  api.on('GET /api/videos/v1', json(details));
  api.on('GET /api/videos/v1/editions', json(editions));
  return { api, ...renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' }) };
}

/** The edition of one format, once the editions have arrived. */
const editionOf = async (format: string) =>
  (await screen.findAllByTestId('edition')).find((e) => e.dataset['format'] === format)!;

describe('video page', () => {
  it('Video_page_shows_sign_in_to_buy_when_signed_out', async () => {
    await open({ session: 'signed-out' });

    const card = await screen.findByTestId('edition');
    expect(card.dataset['format']).toBe('Digital');
    expect(card).toHaveTextContent('4 left');
    expect(within(card).getByTestId('sign-in-to-buy')).toBeInTheDocument();
    expect(screen.queryByTestId('buy')).toBeNull();
  });

  it('Sign_in_to_buy_comes_back_to_this_page', async () => {
    const location = replaceBrowserLocation({
      origin: 'http://localhost',
      pathname: '/videos/v1',
      search: '',
      href: '',
    });
    const { user } = await open({ session: 'signed-out' });

    await user.click(await screen.findByTestId('sign-in-to-buy'));

    expect(location.href).toBe('/auth/login?returnUrl=%2Fvideos%2Fv1');
  });

  it('No_buy_control_until_the_session_is_ready', async () => {
    const { api } = await open({ session: 'loading' });

    await screen.findByTestId('edition');
    expect(screen.queryByTestId('buy')).toBeNull();
    expect(screen.queryByTestId('sign-in-to-buy')).toBeNull();

    await signIn(api, true);
    expect(await screen.findByTestId('buy')).toBeEnabled();
  });

  it('Buy_disables_the_button_and_opens_the_order', async () => {
    const { api, user, router } = await open();
    const post = api.hold('POST /api/orders');

    await user.click(await screen.findByTestId('buy'));
    expect(screen.getByTestId('buy')).toBeDisabled();

    expect((await post.request).body).toEqual({ editionId: 'e1' });
    post.respond(json(order(), 201));
    await waitFor(() => expect(router.state.location.pathname).toBe('/orders/o1'));
  });

  it('Buy_shows_the_problem_title_on_a_409', async () => {
    const { api, user } = await open();
    api.on('POST /api/orders', problem(409, { title: 'Sold out.' }));

    await user.click(await screen.findByTestId('buy'));

    expect(await screen.findByTestId('buy-error')).toHaveTextContent('Sold out.');
    expect(screen.getByTestId('buy')).toBeEnabled();
  });

  it('An_edition_that_is_not_on_sale_cannot_be_bought', async () => {
    await open({ editions: [edition(), edition({ id: 'e3', format: 'Usb', copiesLeft: 0, onSale: false })] });

    const usb = await editionOf('Usb');
    expect(usb).toHaveTextContent('Sold out');
    expect(within(usb).getByTestId('buy')).toBeDisabled();
    expect(within(await editionOf('Digital')).getByTestId('buy')).toBeEnabled();
  });

  it('A_401_on_buy_signs_out_and_shows_no_error', async () => {
    const { api, user } = await open({ editions: [edition(), dvd()] });
    api.on('POST /api/orders', problem(401));
    await user.click(within(await editionOf('Dvd')).getByTestId('buy'));

    await user.click(await screen.findByTestId('confirm-buy'));

    // The session store signed the user out, so the editions offer the sign-in instead, and the form is gone.
    expect(await screen.findAllByTestId('sign-in-to-buy')).toHaveLength(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByTestId('buy-error')).toBeNull();
  });

  it('Dvd_buy_asks_for_an_address_and_a_pin_before_posting', async () => {
    const { api, user } = await open({ editions: [edition(), dvd()] });

    await user.click(within(await editionOf('Dvd')).getByTestId('buy'));

    const dialog = await screen.findByRole('dialog', { name: 'Where should we send it?' });
    expect(within(dialog).getByTestId('delivery-form')).toBeInTheDocument();
    expect(api.calls('POST /api/orders')).toHaveLength(0);

    await user.click(screen.getByTestId('cancel-buy'));
    await waitFor(() => expect(screen.queryByTestId('delivery-form')).toBeNull());
    expect(api.calls('POST /api/orders')).toHaveLength(0);
  });

  it('Confirm_posts_the_order_with_the_delivery', async () => {
    const { api, user, router } = await open({ editions: [edition(), dvd()] });
    const post = api.hold('POST /api/orders');
    await user.click(within(await editionOf('Dvd')).getByTestId('buy'));

    await user.click(await screen.findByTestId('confirm-buy'));

    expect((await post.request).body).toEqual({ editionId: 'e2', delivery });
    // The form gets `busy`, so it cannot post twice.
    expect(screen.getByTestId('confirm-buy')).toBeDisabled();
    post.respond(json(order({ id: 'o9' }), 201));
    await waitFor(() => expect(router.state.location.pathname).toBe('/orders/o9'));
  });

  it('Digital_buy_posts_without_delivery', async () => {
    const { api, user } = await open({ editions: [edition(), dvd()] });
    const post = api.hold('POST /api/orders');

    await user.click(within(await editionOf('Digital')).getByTestId('buy'));

    expect((await post.request).body).toEqual({ editionId: 'e1' });
    expect(screen.queryByTestId('delivery-form')).toBeNull();
  });

  it('Delivery_problem_shows_its_title', async () => {
    const { api, user } = await open({ editions: [edition(), dvd()] });
    api.on(
      'POST /api/orders',
      problem(400, {
        type: 'urn:newstore:problem:delivery-required',
        title: 'A DVD needs a delivery address and a pin.',
      }),
    );
    await user.click(within(await editionOf('Dvd')).getByTestId('buy'));

    await user.click(await screen.findByTestId('confirm-buy'));

    // Inside the dialog, where the buyer is looking, and only there.
    const error = await within(screen.getByRole('dialog')).findByTestId('buy-error');
    expect(error).toHaveTextContent('A DVD needs a delivery address and a pin.');
    expect(screen.getAllByTestId('buy-error')).toHaveLength(1);
    expect(screen.getByTestId('confirm-buy')).toBeEnabled();
  });

  it('Closing_the_dialog_cancels_the_dvd_buy_and_clears_its_error', async () => {
    const { api, user } = await open({ editions: [edition(), dvd()] });
    api.on('POST /api/orders', problem(409, { title: 'Sold out.' }));
    await user.click(within(await editionOf('Dvd')).getByTestId('buy'));
    await user.click(await screen.findByTestId('confirm-buy'));
    await screen.findByTestId('buy-error');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByTestId('buy-error')).toBeNull();
    expect(within(await editionOf('Dvd')).getByTestId('buy')).toBeEnabled();
  });

  it('Closing_the_delivery_dialog_returns_the_focus_to_buy', async () => {
    const { api, user } = await open({ editions: [edition(), dvd()] });
    api.on('POST /api/orders', problem(409, { title: 'Sold out.' }));
    const buy = within(await editionOf('Dvd')).getByTestId('buy');
    await user.click(buy);
    await screen.findByTestId('delivery-form');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The dialog has no Radix trigger (the page opens it from state), so the shared Dialog gives the focus back itself.
    await waitFor(() => expect(buy).toHaveFocus());
  });

  it('Shows_skeletons_while_the_video_loads', async () => {
    const api = fakeApi();
    await signIn(api, true);
    const held = api.hold('GET /api/videos/v1');
    api.on('GET /api/videos/v1/editions', json([edition()]));
    renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    expect(await screen.findByRole('status', { name: 'Loading video' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();

    held.respond(json(video()));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sourdough' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading video' })).toBeNull();
    // Both reads start at once: the editions do not wait for the video.
    expect(api.calls('GET /api/videos/v1/editions')).toHaveLength(1);
  });

  it('Unknown_video_says_no_such_video', async () => {
    const api = fakeApi();
    await signIn(api, true);
    api.on('GET /api/videos/v1', problem(404, { title: 'Not Found' }));
    api.on('GET /api/videos/v1/editions', json([]));
    renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    expect(await screen.findByRole('heading', { level: 1, name: 'No such video.' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See all videos' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('edition')).toBeNull();
  });

  it('A_video_that_did_not_load_offers_a_retry', async () => {
    const api = fakeApi();
    await signIn(api, true);
    api.on('GET /api/videos/v1', problem(503));
    api.on('GET /api/videos/v1/editions', json([edition()]));
    const { user } = renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this video.');
    expect(screen.getByRole('heading', { level: 1, name: 'Could not load this video.' })).toBeInTheDocument();

    api.on('GET /api/videos/v1', json(video()));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sourdough' })).toBeInTheDocument();
  });

  it('Editions_that_did_not_load_leave_the_video_and_offer_a_retry', async () => {
    const api = fakeApi();
    await signIn(api, true);
    api.on('GET /api/videos/v1', json(video()));
    api.on('GET /api/videos/v1/editions', problem(503));
    const { user } = renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the editions.');
    expect(screen.getByRole('heading', { level: 1, name: 'Sourdough' })).toBeInTheDocument();
    expect(screen.queryByTestId('edition')).toBeNull();

    api.on('GET /api/videos/v1/editions', json([edition()]));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('edition')).toBeInTheDocument();
  });

  it('A_video_without_editions_says_nothing_is_for_sale', async () => {
    await open({ editions: [] });

    expect(await screen.findByText('Not for sale yet.')).toBeInTheDocument();
    expect(screen.queryByTestId('edition')).toBeNull();
  });

  it('Shows_the_player_only_when_the_video_has_a_playback_url', async () => {
    const playable = await open({ details: video({ playbackUrl: 'http://localhost:4566/hls/v1/master.m3u8' }) });
    expect(await screen.findByTestId('player')).toBeInstanceOf(HTMLVideoElement);
    playable.unmount();

    await open({ details: video({ playbackUrl: null }) });
    expect(await screen.findByText('Still being processed.')).toBeInTheDocument();
    expect(screen.queryByTestId('player')).toBeNull();
  });

  it('The_player_is_named_by_the_video_title', async () => {
    await open({ details: video({ title: 'Sourdough in Zero Gravity', playbackUrl: 'http://x/master.m3u8' }) });

    // A screen reader that reaches the video hears which one it is, not just "video".
    expect(await screen.findByTestId('player')).toHaveAccessibleName('Sourdough in Zero Gravity');
  });

  it('The_channels_name_links_to_its_page', async () => {
    const { user, router } = await open();

    const channel = await screen.findByTestId('channel-link');
    expect(channel).toHaveAccessibleName('Bakery');
    expect(channel).toHaveAttribute('href', '/channels/bakery');

    await user.click(channel);
    expect(router.state.location.pathname).toBe('/channels/bakery');
  });
});
