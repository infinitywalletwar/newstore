import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { replaceBrowserLocation } from '../../api/browser-location';
import type { ChannelPage as ChannelAnswer, PagedResult, VideoSummary } from '../../api/models';
import { queries } from '../../api/queries';
import { session } from '../../auth/session';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json, noContent, problem, type FakeApi } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { ChannelPage } from './ChannelPage';

const BAKERY = 'GET /api/channels/bakery';
const SUBSCRIPTIONS = 'GET /api/me/subscriptions';
const SUBSCRIBE = 'PUT /api/channels/c1/subscription';
const UNSUBSCRIBE = 'DELETE /api/channels/c1/subscription';
const ann = { isAuthenticated: true, sub: 'u1', name: 'Ann Lee', logoutUrl: '/auth/logout?sid=1' };
const followed = { channelId: 'c1', slug: 'bakery', name: 'Bakery', avatarPath: null };

const video = (id: string, over: Partial<VideoSummary> = {}): VideoSummary => ({
  id,
  title: `Video ${id}`,
  durationSeconds: 65,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Bakery', slug: 'bakery' },
  thumbnailUrl: null,
  ...CARD_DEFAULTS,
  ...over,
});
/** Catalog's answer: the channel and one page of its videos. `videos` overrides the paging (`total`, `page`). */
const channel = (
  items: VideoSummary[],
  { videos, ...over }: Partial<Omit<ChannelAnswer, 'videos'>> & { videos?: Partial<PagedResult<VideoSummary>> } = {},
): ChannelAnswer => ({
  id: 'c1',
  name: 'Bakery',
  slug: 'bakery',
  description: 'Bread that takes all night.',
  subscribers: 0,
  videos: { items, page: 1, pageSize: 20, total: items.length, ...videos },
  ...over,
});
/** Twenty videos of one page, named `p<page>-<n>`. */
const pageOf = (page: number) => Array.from({ length: 20 }, (_, i) => video(`p${page}-${i + 1}`));

const open = (route = '/channels/bakery') => renderPage(<ChannelPage />, { path: '/channels/:slug', route });

/** Ann is signed in and has no channel of her own, unless `myChannel` says otherwise. */
async function signIn(api: FakeApi, myChannel = problem(404, { type: 'urn:newstore:problem:no-channel' })) {
  api.on('GET /auth/user', json(ann));
  api.on('GET /api/me/channel', myChannel);
  await session.load();
}

const tab = (name: string) => screen.getAllByTestId('channel-tab').find((t) => t.dataset.tab === name)!;

describe('channel page', () => {
  it('Shows_the_channel_and_its_videos', async () => {
    fakeApi().on(BAKERY, json(channel([video('v1'), video('v2')])));
    open();

    expect(await screen.findByRole('heading', { level: 1, name: 'Bakery' })).toHaveAttribute(
      'data-testid',
      'channel-title',
    );
    expect(screen.getByTestId('channel-video-count')).toHaveTextContent('2 videos');
    expect(screen.getByTestId('subscriber-count')).toHaveTextContent('0 subscribers');
    expect(screen.getAllByTestId('video-card')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Video v1' })).toHaveAttribute('href', '/videos/v1');
    expect(screen.getByRole('link', { name: 'All videos' })).toHaveAttribute('href', '/');
    // The description is the About tab's.
    expect(screen.queryByTestId('channel-about')).toBeNull();
  });

  it('Asks_for_the_first_page_of_the_slug_in_the_address', async () => {
    const api = fakeApi();
    api.on(BAKERY, json(channel([video('v1')])));
    open();

    await screen.findByTestId('video-card');
    const [request] = api.calls(BAKERY);
    expect(request?.path).toBe('/api/channels/bakery');
    expect(request?.search.get('page')).toBe('1');
  });

  it('A_page_number_below_one_asks_for_the_first_page', async () => {
    const api = fakeApi();
    api.on(BAKERY, json(channel([video('v1')])));
    // Catalog answers 400 to a page below 1 (Paging.cs): the address is read as the home page reads it.
    open('/channels/bakery?page=0');

    await screen.findByTestId('video-card');
    expect(api.calls(BAKERY).map((r) => r.search.get('page'))).toEqual(['1']);
  });

  it('A_channel_without_a_description_shows_none', async () => {
    fakeApi().on(BAKERY, json(channel([video('v1')], { description: '' })));
    open('/channels/bakery?tab=about');

    expect(await screen.findByText('This channel has no description yet.')).toBeInTheDocument();
    expect(screen.queryByTestId('channel-about')).toBeNull();
  });

  it('The_count_is_the_total_and_not_the_page', async () => {
    const api = fakeApi();
    api.on(BAKERY, json(channel(pageOf(1), { videos: { total: 24 } })));
    api.on('GET /api/channels/solo', json(channel([video('s1')], { name: 'Solo', slug: 'solo' })));
    const { router } = open();

    expect(await screen.findByTestId('channel-video-count')).toHaveTextContent('24 videos');
    expect(screen.getAllByTestId('video-card')).toHaveLength(20);

    await router.navigate('/channels/solo');
    await screen.findByRole('heading', { level: 1, name: 'Solo' });
    expect(screen.getByTestId('channel-video-count')).toHaveTextContent(/^1 video$/);
  });

  it('A_cards_channel_name_is_not_a_link_on_the_channels_own_page', async () => {
    fakeApi().on(BAKERY, json(channel([video('v1')])));
    open();

    const card = await screen.findByTestId('video-card');
    expect(card).toHaveTextContent('Bakery');
    expect(within(card).queryByTestId('channel-link')).toBeNull();
    // The title is the card's one link.
    expect(within(card).getAllByRole('link')).toHaveLength(1);
  });

  it('A_page_in_the_address_is_the_page_asked_for', async () => {
    const api = fakeApi();
    api.on(BAKERY, json(channel([video('p2-1')], { videos: { page: 2, total: 21 } })));
    open('/channels/bakery?page=2');

    expect(await screen.findByText('Video p2-1')).toBeInTheDocument();
    expect(api.calls(BAKERY).map((r) => r.search.get('page'))).toEqual(['2']);
    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
  });

  it('Next_asks_for_the_next_page_and_writes_it_to_the_address', async () => {
    const api = fakeApi();
    api.on(BAKERY, (request) => {
      const n = Number(request.search.get('page'));
      return json(channel(n === 1 ? pageOf(1) : [video('p2-1')], { videos: { page: n, total: 21 } }));
    });
    const { user, router } = open();
    await screen.findByText('Video p1-1');
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));

    expect(await screen.findByText('Video p2-1')).toBeInTheDocument();
    expect(api.calls(BAKERY).at(-1)?.search.get('page')).toBe('2');
    expect(router.state.location.search).toBe('?page=2');

    // A new entry in the history: Back returns to the first page of the channel.
    await router.navigate(-1);
    expect(await screen.findByText('Video p1-1')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/channels/bakery');
    expect(router.state.location.search).toBe('');
  });

  it('The_last_page_stays_dimmed_while_the_next_one_loads', async () => {
    const api = fakeApi();
    api.on(BAKERY, json(channel(pageOf(1), { videos: { total: 21 } })));
    const { user } = open();
    await screen.findByText('Video p1-1');
    const next = api.hold(BAKERY);

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await next.request;

    const grid = screen.getAllByTestId('video-card')[0]!.closest('ul')!;
    await waitFor(() => expect(grid).toHaveAttribute('aria-busy', 'true'));
    expect(grid).toHaveClass('opacity-50');
    expect(screen.getByText('Video p1-1')).toBeInTheDocument();
    // The header stays as it was: no skeletons in its place.
    expect(screen.getByTestId('channel-title')).toHaveTextContent('Bakery');
    expect(screen.queryByRole('status', { name: 'Loading the channel' })).toBeNull();

    next.respond(json(channel([video('p2-1')], { videos: { page: 2, total: 21 } })));
    expect(await screen.findByText('Video p2-1')).toBeInTheDocument();
    expect(screen.getAllByTestId('video-card')[0]!.closest('ul')).not.toHaveAttribute('aria-busy');
  });

  it('A_channel_with_no_videos_says_so', async () => {
    fakeApi().on(BAKERY, json(channel([])));
    open();

    expect(await screen.findByText('This channel has not published anything yet.')).toBeInTheDocument();
    expect(screen.getByTestId('channel-title')).toHaveTextContent('Bakery');
    expect(screen.getByTestId('channel-video-count')).toHaveTextContent('0 videos');
    expect(screen.queryByTestId('video-card')).toBeNull();
    expect(screen.queryByTestId('channel-first-page')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();
  });

  it('A_page_past_the_last_one_offers_the_first_page', async () => {
    const api = fakeApi();
    api.on(BAKERY, (request) => {
      const n = Number(request.search.get('page'));
      return json(channel(n === 1 ? pageOf(1) : [], { videos: { page: n, total: 21 } }));
    });
    const { user, router } = open('/channels/bakery?page=9');

    expect(await screen.findByText('There is no page 9.')).toBeInTheDocument();
    expect(screen.getByTestId('channel-video-count')).toHaveTextContent('21 videos');
    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();

    const first = screen.getByTestId('channel-first-page');
    expect(first).toHaveAttribute('href', '/channels/bakery');
    await user.click(first);

    expect(await screen.findByText('Video p1-1')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    expect(api.calls(BAKERY).at(-1)?.search.get('page')).toBe('1');
  });

  it('An_unknown_channel_says_no_such_channel', async () => {
    fakeApi().on('GET /api/channels/nope', problem(404, { title: 'Channel not found.' }));
    open('/channels/nope');

    const notFound = await screen.findByTestId('channel-not-found');
    expect(within(notFound).getByRole('heading', { level: 1, name: 'No such channel.' })).toBeInTheDocument();
    expect(within(notFound).getByRole('link', { name: 'See all videos' })).toHaveAttribute('href', '/');
    expect(screen.queryByTestId('channel-title')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('A_channel_that_did_not_load_offers_a_retry', async () => {
    const api = fakeApi();
    api.on(BAKERY, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    const { user } = open();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { level: 1 })).toHaveTextContent('Could not load this channel.');

    api.on(BAKERY, json(channel([video('v1')])));
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('channel-title')).toHaveTextContent('Bakery');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Shows_skeletons_while_the_channel_loads', async () => {
    const held = fakeApi().hold(BAKERY);
    open();

    expect(await screen.findByRole('status', { name: 'Loading the channel' })).toBeInTheDocument();
    expect(screen.queryByTestId('channel-title')).toBeNull();
    expect(screen.queryByTestId('video-card')).toBeNull();

    held.respond(json(channel([video('v1')])));
    expect(await screen.findByTestId('channel-title')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading the channel' })).toBeNull();
  });

  it('Another_channels_address_does_not_show_the_first_channels_videos', async () => {
    const api = fakeApi();
    api.on(BAKERY, json(channel([video('b1')])));
    const { router } = open();
    await screen.findByText('Video b1');
    const pottery = api.hold('GET /api/channels/pottery');

    await router.navigate('/channels/pottery');
    await pottery.request;

    // Skeletons, not the bakery's header and videos under the pottery's address.
    expect(await screen.findByRole('status', { name: 'Loading the channel' })).toBeInTheDocument();
    expect(screen.queryByText('Video b1')).toBeNull();
    expect(screen.queryByTestId('channel-title')).toBeNull();

    pottery.respond(
      json(
        channel([video('k1', { channel: { id: 'c2', name: 'Pottery', slug: 'pottery' } })], {
          id: 'c2',
          name: 'Pottery',
          slug: 'pottery',
        }),
      ),
    );
    expect(await screen.findByText('Video k1')).toBeInTheDocument();
    expect(screen.getByTestId('channel-title')).toHaveTextContent('Pottery');
  });

  it('The_document_title_is_the_channels_name', async () => {
    fakeApi().on(BAKERY, json(channel([video('v1')])));
    open();

    await screen.findByTestId('channel-title');
    await waitFor(() => expect(document.title).toBe('Bakery · newstore'));
  });

  it('Tabs_switch_and_live_in_the_address', async () => {
    const api = fakeApi();
    api.on(BAKERY, (request) =>
      json(request.search.has('onSale') ? channel([video('s1')]) : channel([video('v1'), video('s1')])),
    );
    // A shared or reloaded address opens its tab.
    const { user, router } = open('/channels/bakery?tab=about');
    expect(await screen.findByTestId('channel-about')).toHaveTextContent('Bread that takes all night.');
    expect(screen.getAllByTestId('channel-tab').map((t) => t.dataset.tab)).toEqual(['videos', 'on-sale', 'about']);
    expect(tab('about')).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByTestId('video-card')).toBeNull();

    await user.click(tab('videos'));
    expect(await screen.findByText('Video v1')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    expect(tab('videos')).toHaveAttribute('aria-current', 'true');

    await user.click(tab('on-sale'));
    await waitFor(() => expect(screen.queryByText('Video v1')).toBeNull());
    expect(screen.getByText('Video s1')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?tab=on-sale');

    // Each tab is an entry in the history: Back returns through them.
    await router.navigate(-1);
    expect(await screen.findByText('Video v1')).toBeInTheDocument();
    await router.navigate(-1);
    expect(await screen.findByTestId('channel-about')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?tab=about');
  });

  it('An_unknown_tab_falls_back_to_videos', async () => {
    const api = fakeApi();
    api.on(BAKERY, json(channel([video('v1')])));
    open('/channels/bakery?tab=playlists');

    expect(await screen.findByText('Video v1')).toBeInTheDocument();
    expect(tab('videos')).toHaveAttribute('aria-current', 'true');
    expect(api.calls(BAKERY).every((r) => !r.search.has('onSale'))).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('On_sale_asks_for_the_filtered_list', async () => {
    const api = fakeApi();
    api.on(BAKERY, (request) =>
      json(
        request.search.get('onSale') === 'true'
          ? channel([video('s1')], { videos: { total: 1 } })
          : channel(pageOf(1), { videos: { total: 24 } }),
      ),
    );
    open('/channels/bakery?tab=on-sale');

    expect(await screen.findByText('Video s1')).toBeInTheDocument();
    expect(screen.getAllByTestId('video-card')).toHaveLength(1);
    const filtered = api.calls(BAKERY).filter((r) => r.search.get('onSale') === 'true');
    expect(filtered.map((r) => r.search.get('page'))).toEqual(['1']);
    // The header counts the whole channel, not what is on sale.
    expect(screen.getByTestId('channel-video-count')).toHaveTextContent('24 videos');
  });

  it('Subscribe_changes_at_once_and_the_count_with_it', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(BAKERY, json(channel([video('v1')], { subscribers: 41 })));
    // Community's list, as the server holds it.
    let following = false;
    api.on(SUBSCRIPTIONS, () => json({ items: following ? [followed] : [] }));
    const { user, queryClient } = open();
    const subscribe = await screen.findByTestId('subscribe');
    await waitFor(() => expect(subscribe).toBeEnabled());
    const count = screen.getByTestId('subscriber-count');
    expect(subscribe).toHaveTextContent(/^Subscribe$/);
    expect(count).toHaveTextContent('41 subscribers');

    const put = api.hold(SUBSCRIBE);
    await user.click(subscribe);
    expect(subscribe).toHaveTextContent('Subscribed');
    expect(count).toHaveTextContent('42 subscribers');

    // A refetch while the call is on its way answers the old state: the click still shows.
    await put.request;
    await queryClient.refetchQueries({ queryKey: queries.mySubscriptions().queryKey });
    expect(subscribe).toHaveTextContent('Subscribed');
    expect(count).toHaveTextContent('42 subscribers');

    following = true;
    put.respond(noContent());
    // Confirmed, and read again after the write: it stays.
    await waitFor(() => expect(api.calls(SUBSCRIPTIONS)).toHaveLength(3));
    expect(subscribe).toHaveTextContent('Subscribed');
    expect(count).toHaveTextContent('42 subscribers');

    // A failed unsubscribe goes back, the count with it, and says why.
    const remove = api.hold(UNSUBSCRIBE);
    await user.click(subscribe);
    expect(subscribe).toHaveTextContent(/^Subscribe$/);
    expect(count).toHaveTextContent('41 subscribers');
    await remove.request;
    remove.respond(problem(503, { title: 'The service is not available. Try again in a moment.' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The service is not available.');
    expect(subscribe).toHaveTextContent('Subscribed');
    expect(count).toHaveTextContent('42 subscribers');
    // The list is read again after the failed call too, and still says "following": it stays.
    await waitFor(() => expect(api.calls(SUBSCRIPTIONS)).toHaveLength(4));
    expect(subscribe).toHaveTextContent('Subscribed');
    expect(count).toHaveTextContent('42 subscribers');
  });

  it('My_own_channel_has_no_subscribe', async () => {
    const api = fakeApi();
    const mine = { id: 'c1', name: 'Bakery', slug: 'bakery', description: '', createdAt: '2026-01-01T00:00:00Z' };
    await signIn(api, json(mine));
    api.on(BAKERY, json(channel([video('v1')], { subscribers: 41 })));
    api.on(SUBSCRIPTIONS, json({ items: [] }));
    open();

    expect(await screen.findByTestId('channel-owner')).toBeInTheDocument();
    expect(screen.getByTestId('subscriber-count')).toHaveTextContent('41 subscribers');
    expect(screen.queryByTestId('subscribe')).toBeNull();
    expect(screen.queryByTestId('social-off')).toBeNull();
  });

  it('A_signed_out_click_on_subscribe_starts_the_sign_in', async () => {
    const location = replaceBrowserLocation({
      origin: 'http://localhost',
      pathname: '/channels/bakery',
      search: '',
      href: '',
    });
    const api = fakeApi();
    api.on('GET /auth/user', json({ isAuthenticated: false }));
    await session.load();
    api.on(BAKERY, json(channel([video('v1')])));
    const { user } = open();

    await user.click(await screen.findByTestId('subscribe'));

    expect(location.href).toBe('/auth/login?returnUrl=%2Fchannels%2Fbakery');
    // A signed-out visitor never asks Community for their list: its 401 would sign the page out.
    expect(api.calls(SUBSCRIPTIONS)).toHaveLength(0);
  });

  it('A_session_that_ends_shows_subscribe_not_subscribed', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(BAKERY, json(channel([video('v1')], { subscribers: 41 })));
    api.on(SUBSCRIPTIONS, json({ items: [followed] }));
    const { user } = open();
    const subscribe = await screen.findByTestId('subscribe');
    await waitFor(() => expect(subscribe).toHaveTextContent('Subscribed'));
    const count = screen.getByTestId('subscriber-count');

    // The session ended meanwhile: the click's call is the first to hear it.
    const remove = api.hold(UNSUBSCRIBE);
    await user.click(subscribe);
    expect(count).toHaveTextContent('40 subscribers');
    await remove.request;
    remove.respond(problem(401, { type: 'urn:newstore:problem:session-expired' }));

    // Settled, the count is Catalog's again. Signed out, the cached list is not the viewer's state any more.
    await waitFor(() => expect(count).toHaveTextContent('41 subscribers'));
    expect(subscribe).toHaveTextContent(/^Subscribe$/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('The_on_sale_tab_loads_and_fails_on_its_own_under_the_header', async () => {
    const api = fakeApi();
    // Two calls of one route: the header's (the whole channel) and the tab's (onSale=true). Each waits.
    const held = [api.hold(BAKERY), api.hold(BAKERY)];
    const { user } = open('/channels/bakery?tab=on-sale');
    const requests = await Promise.all(held.map((call) => call.request));
    const [header, onSale] = requests[0]!.search.has('onSale') ? [held[1]!, held[0]!] : [held[0]!, held[1]!];

    header.respond(json(channel([video('v1')])));
    expect(await screen.findByTestId('channel-title')).toHaveTextContent('Bakery');
    expect(screen.getByRole('status', { name: 'Loading the videos on sale' })).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading the channel' })).toBeNull();

    onSale.respond(problem(503, { title: 'The service is not available. Try again in a moment.' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the videos on sale.');
    expect(screen.getByTestId('channel-title')).toHaveTextContent('Bakery');
    expect(screen.getAllByTestId('channel-tab')).toHaveLength(3);

    api.on(BAKERY, (request) => json(channel([video(request.search.has('onSale') ? 's1' : 'v1')])));
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Video s1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Community_down_disables_subscribe_and_keeps_the_videos', async () => {
    const api = fakeApi();
    await signIn(api);
    api.on(BAKERY, json(channel([video('v1'), video('v2')], { subscribers: 41 })));
    api.on(SUBSCRIPTIONS, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    open();

    expect(await screen.findByTestId('social-off')).toHaveTextContent('Subscriptions are not available right now.');
    expect(screen.getByTestId('subscribe')).toBeDisabled();
    // Catalog's part of the page is whole: the count and the videos.
    expect(screen.getByTestId('subscriber-count')).toHaveTextContent('41 subscribers');
    expect(screen.getAllByTestId('video-card')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
