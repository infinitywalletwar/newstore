import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replaceBrowserLocation } from '../../api/browser-location';
import type { Comment, CommentsPage, Edition, Order, VideoDetails, VideoSummary } from '../../api/models';
import { queries } from '../../api/queries';
import { CARD_DEFAULTS, VIDEO_DEFAULTS } from '../../test/card-defaults';
import { session } from '../../auth/session';
import type { DeliveryFormProps } from '../../delivery/DeliveryForm';
import { fakeApi, json, noContent, problem, type FakeApi } from '../../test/fake-api';
import { renderApp, renderPage } from '../../test/render';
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
  ...VIDEO_DEFAULTS,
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
const card = (id: string, title: string): VideoSummary => ({
  id,
  title,
  durationSeconds: 60,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c2', name: 'Mill', slug: 'mill' },
  thumbnailUrl: null,
  ...CARD_DEFAULTS,
});

const ME = 'GET /api/videos/v1/me';
const RELATED = 'GET /api/videos/v1/related';
const REACTION = 'PUT /api/videos/v1/reaction';
const SUBSCRIPTION = 'PUT /api/channels/c1/subscription';
const VIEWS = 'POST /api/videos/v1/views';
const COMMENTS = 'GET /api/videos/v1/comments';
const noChannel = () => problem(404, { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' });
/** Community's only page of v1's comments: `items` and no next page. */
const comments = (items: Comment[] = [], over: Partial<CommentsPage> = {}): CommentsPage => ({
  commentsEnabled: true,
  total: items.length,
  items,
  nextCursor: null,
  ...over,
});
const remark: Comment = {
  id: 'cm1',
  videoId: 'v1',
  parentId: null,
  text: 'The crust at 3:10!',
  author: { id: 'u2', name: 'Mira', avatarPath: null, channelSlug: null },
  byCreator: false,
  likes: 2,
  replies: 0,
  pinned: false,
  edited: false,
  createdAt: '2026-01-02T00:00:00Z',
  likedByMe: false,
};
const tab = (name: string) => screen.getAllByTestId('video-tab').find((t) => t.dataset['tab'] === name)!;

async function signIn(api: FakeApi, signedIn: boolean) {
  api.on('GET /auth/user', json(signedIn ? ann : { isAuthenticated: false }));
  await session.load();
}

/**
 * Opens `/videos/v1` (or `route`) with the session already answered, unless `session` is 'loading'. Community's `/me`
 * answers "no reaction, not subscribed", "Up next" is empty, the viewer has no channel and the video no comments,
 * unless the test says otherwise.
 */
async function open({
  session: who = 'signed-in',
  route = '/videos/v1',
  editions = [edition()],
  details = video(),
  me = json({ reaction: null, subscribed: false }),
  related = json([]),
  myChannel = noChannel(),
  comments: commentsAnswer = json(comments()),
}: {
  session?: 'signed-in' | 'signed-out' | 'loading';
  route?: string;
  editions?: Edition[];
  details?: VideoDetails;
  me?: Response;
  related?: Response;
  myChannel?: Response;
  comments?: Response;
} = {}) {
  const api = fakeApi();
  if (who !== 'loading') {
    await signIn(api, who === 'signed-in');
  }
  api.on('GET /api/videos/v1', json(details));
  api.on('GET /api/videos/v1/editions', json(editions));
  api.on(ME, me);
  api.on(RELATED, related);
  api.on('GET /api/me/channel', myChannel);
  api.on(COMMENTS, commentsAnswer);
  return { api, ...renderPage(<VideoPage />, { path: '/videos/:id', route }) };
}

/** A social control, once it can be used: the session and Community's `/me` have answered. */
async function enabled(testId: string) {
  const control = await screen.findByTestId(testId);
  await waitFor(() => expect(control).toBeEnabled());
  return control;
}

/** What a browser reports after `seconds` of playback, then the event it fires (jsdom plays nothing). */
function play(seconds: number) {
  const player = screen.getByTestId('player');
  const ranges = { length: 1, start: () => 0, end: () => seconds };
  Object.defineProperty(player, 'played', { configurable: true, get: () => ranges });
  fireEvent.timeUpdate(player);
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
    api.on(COMMENTS, json(comments()));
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
    api.on(COMMENTS, json(comments()));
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

describe('watch page', () => {
  afterEach(() => vi.restoreAllMocks());

  it('Like_and_dislike_wait_for_the_session_and_me', async () => {
    const { api } = await open({ session: 'loading', details: video({ likes: 3 }) });

    // Until /auth/user answers, a click could be neither a like nor a sign-in.
    const like = await screen.findByTestId('like');
    expect(like).toBeDisabled();
    expect(screen.getByTestId('dislike')).toBeDisabled();

    // Signed in, but Community has not said yet what this viewer did with the video.
    const me = api.hold(ME);
    await signIn(api, true);
    await me.request;
    expect(like).toBeDisabled();
    expect(screen.getByTestId('dislike')).toBeDisabled();

    me.respond(json({ reaction: 'like', subscribed: false }));
    await waitFor(() => expect(like).toBeEnabled());
    expect(like).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('dislike')).toBeEnabled();
  });

  it('Like_changes_at_once_and_goes_back_on_a_failure', async () => {
    const { api, user } = await open({ details: video({ likes: 3 }) });
    const put = api.hold(REACTION);

    const like = await enabled('like');
    await user.click(like);

    expect(like).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('like-count')).toHaveTextContent('4');
    expect((await put.request).body).toEqual({ value: 'like' });
    put.respond(problem(503, { title: 'Likes are not available right now.' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Likes are not available right now.');
    expect(like).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('like-count')).toHaveTextContent('3');
  });

  it('Like_then_dislike_sends_one_call_each', async () => {
    const { api, user } = await open({ details: video({ likes: 3 }) });
    const first = api.hold(REACTION);
    api.on(REACTION, noContent());

    await user.click(await enabled('like'));
    await user.click(screen.getByTestId('dislike'));

    // On screen at once; on the wire one at a time, in the order of the clicks.
    expect(screen.getByTestId('dislike')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('like')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('like-count')).toHaveTextContent('3');
    expect(api.calls(REACTION)).toHaveLength(1);
    first.respond(noContent());
    await waitFor(() => expect(api.calls(REACTION)).toHaveLength(2));
    expect(api.calls(REACTION).map((r) => r.body)).toEqual([{ value: 'like' }, { value: 'dislike' }]);
    expect(api.calls('DELETE /api/videos/v1/reaction')).toHaveLength(0);
    // The writes went into the cache: none of the video's reads was asked again.
    await waitFor(() => expect(screen.getByTestId('dislike')).toBeEnabled());
    for (const read of ['GET /api/videos/v1', 'GET /api/videos/v1/editions', RELATED, ME]) {
      expect(api.calls(read)).toHaveLength(1);
    }
  });

  it('A_failed_dislike_goes_back_to_the_like_the_server_has', async () => {
    const { api, user } = await open({ details: video({ likes: 3 }) });
    const like = api.hold(REACTION);
    api.on(REACTION, problem(503, { title: 'Likes are not available right now.' }));

    // The dislike waits for the like; the like goes through, the dislike does not.
    await user.click(await enabled('like'));
    await user.click(screen.getByTestId('dislike'));
    like.respond(noContent());

    // Back to what the server confirmed last, the like, not to the page's first state.
    expect(await screen.findByRole('alert')).toHaveTextContent('Likes are not available right now.');
    expect(screen.getByTestId('like')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('dislike')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('like-count')).toHaveTextContent('4');
  });

  it('A_failed_like_shows_what_a_refetch_brought_meanwhile', async () => {
    const { api, user } = await open({ details: video({ likes: 3 }) });
    const put = api.hold(REACTION);
    await user.click(await enabled('like'));
    expect(screen.getByTestId('like-count')).toHaveTextContent('4');

    // The network comes back while the like is on its way: TanStack Query reads the stale entries again, and seven
    // other viewers have liked the video meanwhile.
    api.on('GET /api/videos/v1', json(video({ likes: 10 })));
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await waitFor(() => expect(screen.getByTestId('like-count')).toHaveTextContent('11'));

    put.respond(problem(503, { title: 'Likes are not available right now.' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('like')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('like-count')).toHaveTextContent('10');
  });

  it('Subscribe_changes_at_once_and_goes_back_on_own_channel', async () => {
    // The page cannot know: the read of the viewer's own channel failed.
    const { api, user } = await open({ myChannel: problem(503) });
    const put = api.hold(SUBSCRIPTION);

    const subscribe = await enabled('subscribe');
    expect(subscribe).toHaveTextContent(/^Subscribe$/);
    await user.click(subscribe);
    expect(subscribe).toHaveTextContent('Subscribed');

    await put.request;
    put.respond(
      problem(409, {
        type: 'urn:newstore:problem:own-channel',
        title: 'You cannot subscribe to your own channel.',
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('You cannot subscribe to your own channel.');
    expect(subscribe).toHaveTextContent(/^Subscribe$/);
  });

  it('Subscribe_is_not_offered_on_the_viewers_own_channel', async () => {
    const mine = { id: 'c1', name: 'Bakery', slug: 'bakery', description: '', createdAt: '2026-01-01T00:00:00Z' };
    const { queryClient } = await open({ myChannel: json(mine) });

    await enabled('like');
    await waitFor(() => expect(queryClient.getQueryState(queries.myChannel().queryKey)?.status).toBe('success'));
    expect(screen.queryByTestId('subscribe')).toBeNull();
  });

  it('Subscribe_waits_for_the_viewers_own_channel', async () => {
    const api = fakeApi();
    await signIn(api, true);
    api.on('GET /api/videos/v1', json(video()));
    api.on('GET /api/videos/v1/editions', json([edition()]));
    api.on(ME, json({ reaction: null, subscribed: false }));
    api.on(RELATED, json([]));
    const mine = api.hold('GET /api/me/channel');
    renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    await enabled('like');
    // Community has answered; Catalog has not said yet whether this is the viewer's own channel.
    expect(screen.getByTestId('subscribe')).toBeDisabled();
    mine.respond(noChannel());
    await waitFor(() => expect(screen.getByTestId('subscribe')).toBeEnabled());
  });

  it('Subscribing_lists_the_channel_in_the_left_menu', async () => {
    const api = fakeApi();
    api.on('GET /auth/user', json(ann));
    api.on('GET /api/videos/v1', json(video()));
    api.on('GET /api/videos/v1/editions', json([]));
    api.on(ME, json({ reaction: null, subscribed: false }));
    api.on('GET /api/me/channel', noChannel());
    api.on(SUBSCRIPTION, noContent());
    // Community's list follows the write, as the real one does.
    const bakery = { channelId: 'c1', slug: 'bakery', name: 'Bakery', avatarPath: null };
    api.on('GET /api/me/subscriptions', () => json({ items: api.calls(SUBSCRIPTION).length > 0 ? [bakery] : [] }));
    const { user } = renderApp('/videos/v1');

    await user.click(await enabled('subscribe'));

    // The menu reads the list once per page load; the write asks it again.
    expect(await screen.findByTestId('nav-channel')).toHaveTextContent('Bakery');
    expect(api.calls('GET /api/me/subscriptions')).toHaveLength(2);
  });

  it('Community_down_turns_the_social_controls_off_and_keeps_the_page', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    const { api } = await open({
      details: video({ likes: 3, playbackUrl: 'http://x/master.m3u8' }),
      me: problem(503),
      related: problem(503),
    });
    api.on(VIEWS, problem(503));

    expect(await screen.findByTestId('social-off')).toBeInTheDocument();
    for (const control of ['like', 'dislike', 'subscribe']) {
      expect(screen.getByTestId(control)).toBeDisabled();
    }
    // Catalog's count still shows, and the rest of the page works.
    expect(screen.getByTestId('like-count')).toHaveTextContent('3');
    expect(screen.getByRole('heading', { level: 1, name: 'Sourdough' })).toBeInTheDocument();
    expect(await screen.findByTestId('buy')).toBeEnabled();

    // The view call goes out and fails as quietly.
    play(10);
    await waitFor(() => expect(api.calls(VIEWS)).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('The_gateways_404_for_me_turns_the_controls_off_too', async () => {
    // Until the gateway routes Community, `/me` gets its catch-all 404, not a 503.
    await open({ me: problem(404, { type: 'urn:newstore:problem:not-found', title: 'No such resource.' }) });

    expect(await screen.findByTestId('social-off')).toBeInTheDocument();
    for (const control of ['like', 'dislike', 'subscribe']) {
      expect(screen.getByTestId(control)).toBeDisabled();
    }
  });

  it('A_signed_out_click_on_like_starts_the_sign_in', async () => {
    const location = replaceBrowserLocation({
      origin: 'http://localhost',
      pathname: '/videos/v1',
      search: '',
      href: '',
    });
    const { api, user } = await open({ session: 'signed-out' });

    for (const control of ['like', 'dislike', 'subscribe']) {
      location.href = '';
      await user.click(await enabled(control));
      expect(location.href).toBe('/auth/login?returnUrl=%2Fvideos%2Fv1');
    }
    // A signed-out viewer never asks Community for their own state: a 401 would end the page's session.
    expect(api.calls(ME)).toHaveLength(0);
    expect(api.calls(REACTION)).toHaveLength(0);
  });

  it('A_video_whose_tags_come_back_null_shows_none', async () => {
    // Required in the type, yet a details answer can carry `"tags": null` for a while (VideoPage.tsx, Description).
    await open({ details: { ...video({ description: 'Flour and time' }), tags: null } as unknown as VideoDetails });

    expect(await screen.findByText('Flour and time')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('#');
  });

  it('A_video_whose_category_comes_back_null_shows_none', async () => {
    // The same window as the tags' (VideoPage.tsx, Description): a details answer can carry `"category": null`.
    await open({ details: { ...video({ description: 'Flour and time' }), category: null } as unknown as VideoDetails });

    expect(await screen.findByText('Flour and time')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('null');
  });

  it('Up_next_is_absent_when_related_fails', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    // Today's Catalog has no such endpoint: the gateway's 404.
    const { queryClient } = await open({
      details: video({ playbackUrl: 'http://x/master.m3u8' }),
      related: problem(404),
    });

    await screen.findByTestId('player');
    await waitFor(() => expect(queryClient.getQueryState(queries.related('v1').queryKey)?.status).toBe('error'));
    expect(screen.queryByTestId('up-next')).toBeNull();
    fireEvent.ended(screen.getByTestId('player'));
    expect(screen.queryByTestId('next-countdown')).toBeNull();
  });

  it('Up_next_shows_nothing_while_it_loads', async () => {
    const api = fakeApi();
    await signIn(api, true);
    api.on('GET /api/videos/v1', json(video()));
    api.on('GET /api/videos/v1/editions', json([edition()]));
    api.on(ME, json({ reaction: null, subscribed: false }));
    api.on('GET /api/me/channel', noChannel());
    const related = api.hold(RELATED);
    renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    // A section that may turn out absent (ARCHITECTURE.md, "Optional"): no placeholder that would only collapse.
    await screen.findByTestId('edition');
    await related.request;
    expect(screen.queryByTestId('up-next')).toBeNull();
    expect(screen.queryByRole('status', { name: 'Loading up next' })).toBeNull();

    related.respond(json([card('v2', 'Rye')]));
    expect(await screen.findByTestId('up-next')).toHaveTextContent('Rye');
  });

  it('Up_next_lists_the_related_videos_and_the_first_plays_next', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    const { router } = await open({
      details: video({ playbackUrl: 'http://x/master.m3u8' }),
      related: json([card('v2', 'Rye'), card('v3', 'Spelt')]),
    });

    const upNext = await screen.findByTestId('up-next');
    expect(
      within(upNext)
        .getAllByTestId('video-card')
        .map((c) => c.textContent),
    ).toEqual([expect.stringContaining('Rye'), expect.stringContaining('Spelt')]);
    // Rows beside the player from `lg` up (`VideoCard`'s side layout), not the grid's cards.
    expect(within(upNext).getAllByTestId('video-card')[0]).toHaveClass('lg:flex-row');

    fireEvent.ended(screen.getByTestId('player'));
    expect(screen.getByTestId('next-countdown')).toHaveTextContent('Up next in 5');
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(router.state.location.pathname).toBe('/videos/v2');
  });

  it('The_countdown_does_not_open_the_next_video_while_the_delivery_form_is_open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    const { user, router } = await open({
      editions: [edition(), dvd()],
      details: video({ playbackUrl: 'http://x/master.m3u8' }),
      related: json([card('v2', 'Rye')]),
    });
    await screen.findByTestId('up-next');
    await user.click(within(await editionOf('Dvd')).getByTestId('buy'));
    await screen.findByTestId('delivery-form');

    // The video ends behind the form: the buyer stays where the address is being typed.
    fireEvent.ended(screen.getByTestId('player'));
    await act(() => vi.advanceTimersByTimeAsync(6_000));

    expect(screen.queryByTestId('next-countdown')).toBeNull();
    expect(router.state.location.pathname).toBe('/videos/v1');
    expect(screen.getByTestId('delivery-form')).toBeInTheDocument();
  });

  it('A_long_description_folds_and_unfolds', async () => {
    const { user } = await open({ details: video({ description: 'Flour, water, salt. '.repeat(20) }) });

    const toggle = await screen.findByTestId('description-toggle');
    const text = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(text).toHaveTextContent('Flour, water, salt.');
    expect(toggle).toHaveTextContent('Show more');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(text).toHaveClass('line-clamp-3');
    // A touch target of 40 px (ARCHITECTURE.md, "Responsive"); jsdom has no layout, so the class is what can be read.
    expect(toggle).toHaveClass('min-h-10');

    await user.click(toggle);
    expect(toggle).toHaveTextContent('Show less');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(text).not.toHaveClass('line-clamp-3');
  });

  it('Buying_still_works_with_Community_down', async () => {
    const { api, user, router } = await open({ me: problem(503), related: problem(503) });
    api.on('POST /api/orders', json(order(), 201));

    await screen.findByTestId('social-off');
    await user.click(await screen.findByTestId('buy'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/orders/o1'));
  });

  it('Tabs_switch_and_live_in_the_address', async () => {
    const { api, user, router } = await open({
      route: '/videos/v1?tab=reviews',
      comments: json(comments([remark], { total: 1234 })),
    });

    // A shared or reloaded address opens its tab. The tabs come after the description and, in the tree (a phone's
    // order, one column), after the editions with Buy too: jsdom has no layout, so the order is what can be read.
    expect(await screen.findByText('Reviews are coming soon.')).toBeInTheDocument();
    const tabs = screen.getAllByTestId('video-tab');
    expect(tabs.map((t) => t.dataset['tab'])).toEqual(['comments', 'reviews']);
    expect((await screen.findByText('Bread')).compareDocumentPosition(tabs[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const buy = await screen.findByTestId('buy');
    expect(buy.compareDocumentPosition(tabs[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(tab('reviews')).toHaveAttribute('aria-current', 'true');
    expect(tab('comments')).not.toHaveAttribute('aria-current');
    expect(screen.queryByTestId('comment')).toBeNull();
    // The Comments tab's label carries the list's total, under the other tab too.
    await waitFor(() => expect(within(tab('comments')).getByTestId('comments-count')).toHaveTextContent('1.2K'));

    await user.click(tab('comments'));
    expect(await screen.findByTestId('comment')).toHaveTextContent('The crust at 3:10!');
    expect(router.state.location.search).toBe('');
    expect(tab('comments')).toHaveAttribute('aria-current', 'true');
    expect(tab('reviews')).toHaveAttribute('href', '/videos/v1?tab=reviews');

    // Each tab is an entry in the history: Back returns to the reviews. An unknown tab is Comments.
    await router.navigate(-1);
    expect(await screen.findByText('Reviews are coming soon.')).toBeInTheDocument();
    await router.navigate('/videos/v1?tab=playlists');
    expect(await screen.findByTestId('comment')).toBeInTheDocument();
    expect(tab('comments')).toHaveAttribute('aria-current', 'true');
    // One read of the list served both tabs.
    expect(api.calls(COMMENTS)).toHaveLength(1);
  });

  it('Community_down_shows_a_notice_in_the_tab_and_keeps_the_page', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('maybe');
    const { api, user } = await open({
      details: video({ playbackUrl: 'http://x/master.m3u8' }),
      me: problem(503),
      related: problem(503),
      comments: problem(503),
    });

    const notice = await screen.findByTestId('comments-error');
    // The notice is the only alert: the player, the video and buying go on, and the tabs stay, without a count.
    expect(screen.getByRole('alert')).toBe(within(notice).getByRole('alert'));
    expect(screen.getByTestId('player')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Sourdough' })).toBeInTheDocument();
    expect(await screen.findByTestId('buy')).toBeEnabled();
    expect(screen.getAllByTestId('video-tab')).toHaveLength(2);
    expect(screen.queryByTestId('comments-count')).toBeNull();

    api.on(COMMENTS, json(comments([remark])));
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('comment')).toHaveTextContent('The crust at 3:10!');
    expect(screen.queryByTestId('comments-error')).toBeNull();
  });

  it('A_signed_out_reader_sees_the_comments', async () => {
    const { api } = await open({ session: 'signed-out', comments: json(comments([remark])) });

    expect(await screen.findByTestId('comment')).toHaveTextContent('The crust at 3:10!');
    expect(api.calls(COMMENTS)[0]?.search.get('sort')).toBe('top');
    // Reading needs no session, and a signed-out viewer's own state is never asked for.
    expect(api.calls(ME)).toHaveLength(0);
  });

  it('The_comments_are_read_side_by_side_with_the_video', async () => {
    const api = fakeApi();
    await signIn(api, false);
    const held = api.hold('GET /api/videos/v1');
    api.on('GET /api/videos/v1/editions', json([edition()]));
    api.on(RELATED, json([]));
    api.on(COMMENTS, json(comments([remark])));
    renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    // The list does not wait for Catalog: it is read, and shown, while the video's own read is still on its way.
    expect(await screen.findByTestId('comment')).toHaveTextContent('The crust at 3:10!');
    expect(screen.getByRole('status', { name: 'Loading video' })).toBeInTheDocument();

    held.respond(json(video()));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sourdough' })).toBeInTheDocument();
    // The video's answer keeps the tabs where they are: the list is not read again.
    expect(screen.getByTestId('comment')).toBeInTheDocument();
    expect(api.calls(COMMENTS)).toHaveLength(1);
  });

  it('The_comments_notice_waits_for_the_video', async () => {
    const api = fakeApi();
    await signIn(api, false);
    const held = api.hold('GET /api/videos/v1');
    api.on('GET /api/videos/v1/editions', json([edition()]));
    api.on(RELATED, json([]));
    api.on(COMMENTS, problem(503));
    const { queryClient } = renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });

    // The list failed while the video is still on its way, and the page may yet turn into "No such video.": no alert
    // is shown or announced before the video says which page this is. The tab keeps its skeletons meanwhile.
    await waitFor(() =>
      expect(queryClient.getQueryState(queries.comments('v1', 'top').queryKey)?.status).toBe('error'),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status', { name: 'Loading comments' })).toBeInTheDocument();

    held.respond(json(video()));
    expect(await screen.findByTestId('comments-error')).toHaveTextContent('Could not load the comments.');
  });
});
