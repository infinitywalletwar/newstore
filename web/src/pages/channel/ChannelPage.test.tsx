import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ChannelPage as ChannelAnswer, PagedResult, VideoSummary } from '../../api/models';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { ChannelPage } from './ChannelPage';

const BAKERY = 'GET /api/channels/bakery';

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

describe('channel page', () => {
  it('Shows_the_channel_and_its_videos', async () => {
    fakeApi().on(BAKERY, json(channel([video('v1'), video('v2')])));
    open();

    expect(await screen.findByRole('heading', { level: 1, name: 'Bakery' })).toHaveAttribute(
      'data-testid',
      'channel-title',
    );
    expect(screen.getByTestId('channel-about')).toHaveTextContent('Bread that takes all night.');
    expect(screen.getByTestId('channel-video-count')).toHaveTextContent('2 videos');
    expect(screen.getAllByTestId('video-card')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Video v1' })).toHaveAttribute('href', '/videos/v1');
    expect(screen.getByRole('link', { name: 'Videos' })).toHaveAttribute('href', '/');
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
    open();

    await screen.findByTestId('channel-title');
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
});
