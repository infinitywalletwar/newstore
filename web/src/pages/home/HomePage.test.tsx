import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PagedResult, VideoSummary } from '../../api/models';
import { SearchBox } from '../../app/SearchBox';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json, problem, type FakeApi } from '../../test/fake-api';
import { renderApp, renderPage } from '../../test/render';
import { HomePage } from './HomePage';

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
/** The page under the shell's search box, where the app shows it: the box moved to the top bar in Phase 8a. */
const withSearchBox = (route = '/') =>
  renderPage(
    <>
      <SearchBox />
      <HomePage />
    </>,
    { route },
  );
const page = (items: VideoSummary[], over: Partial<PagedResult<VideoSummary>> = {}): PagedResult<VideoSummary> => ({
  items,
  page: 1,
  pageSize: 20,
  total: items.length,
  ...over,
});
/** The grid's calls. A shelf's call always has a `sort`; the grid keeps today's order and sends none. */
const gridCalls = (api: FakeApi) => api.calls('GET /api/videos').filter((request) => !request.search.has('sort'));
/** Each shelf answers on its own, so the first one on screen is not yet all three. */
const allThreeShelves = () => waitFor(() => expect(screen.getAllByTestId('shelf')).toHaveLength(3));
/** 45 videos, 20 a page; the shelves get none. */
const fortyFive = (api: FakeApi) =>
  api.on('GET /api/videos', (request) => {
    const n = Number(request.search.get('page'));
    const ids = Array.from({ length: n < 3 ? 20 : 5 }, (_, i) => video(`p${n}-${i}`));
    return json(request.search.has('sort') ? page([]) : page(ids, { page: n, total: 45 }));
  });

/** Lets a `setTimeout(0)` run, such as the fake observer's first report. */
const aTick = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

/**
 * jsdom has no IntersectionObserver. This one says an element is in view once `show` put it there, and, as a browser
 * does, tells each observer about its element right after `observe`, in view or not (MDN, IntersectionObserver.observe).
 */
function fakeViewport() {
  const inView = new Set<Element>();
  const live = new Set<FakeObserver>();
  class FakeObserver {
    readonly targets: Element[] = [];
    readonly callback: IntersectionObserverCallback;
    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback;
      live.add(this);
    }
    observe(target: Element) {
      this.targets.push(target);
      setTimeout(() => this.report(target));
    }
    report(target: Element) {
      if (live.has(this)) {
        const entry = { target, isIntersecting: inView.has(target) } as IntersectionObserverEntry;
        this.callback([entry], this as unknown as IntersectionObserver);
      }
    }
    disconnect() {
      live.delete(this);
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver);
  return {
    show(target: Element) {
      inView.add(target);
      live.forEach((observer) => observer.targets.includes(target) && observer.report(target));
    },
  };
}

describe('home page', () => {
  it('Video_list_shows_thumbnails', async () => {
    const api = fakeApi();
    api.on(
      'GET /api/videos',
      json(
        page([video('v1', { thumbnailUrl: 'http://localhost:4566/newstore-media/hls/v1/thumbnail.jpg' }), video('v2')]),
      ),
    );
    renderPage(<HomePage />);

    const cards = await screen.findAllByTestId('video-card');
    expect(cards).toHaveLength(2);
    // The grid's: the shelves get the same answer and show the same covers.
    const images = cards.flatMap((card) => within(card).queryAllByTestId('video-thumbnail'));
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute('src', 'http://localhost:4566/newstore-media/hls/v1/thumbnail.jpg');
  });

  it('Each_card_has_one_link_named_by_the_title', async () => {
    fakeApi().on('GET /api/videos', json(page([video('v1', { title: 'Sourdough in Zero Gravity' })])));
    renderPage(<HomePage />);

    const card = await screen.findByTestId('video-card');
    // tests/e2e opens a video with getByTestId('video-card').getByRole('link', { name: <title> }): one link may match,
    // or it is ambiguous. The card's other link is the channel's name.
    const links = within(card).getAllByRole('link', { name: /Sourdough in Zero Gravity/i });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Sourdough in Zero Gravity');
    expect(links[0]).toHaveAttribute('href', '/videos/v1');
    expect(within(card).getByTestId('channel-link')).toHaveAttribute('href', '/channels/bakery');
    expect(card).toHaveTextContent('Bakery');
    expect(card).toHaveTextContent('1:05');
  });

  it('Asks_for_the_first_page_of_everything_at_first', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', json(page([video('v1')])));
    renderPage(<HomePage />);

    await screen.findByTestId('video-card');
    const [request] = gridCalls(api);
    expect(request?.search.get('q')).toBe('');
    expect(request?.search.get('page')).toBe('1');
    expect(request?.search.has('category')).toBe(false);
  });

  it('Shows_skeletons_while_the_first_page_loads', async () => {
    const api = fakeApi();
    // The grid's call and the three shelves' all wait.
    const held = Array.from({ length: 4 }, () => api.hold('GET /api/videos'));
    renderPage(<HomePage />);

    expect(await screen.findByRole('status', { name: 'Loading videos' })).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).toBeNull();

    held.forEach((call) => call.respond(json(page([video('v1')]))));
    expect(await screen.findByTestId('video-card')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading videos' })).toBeNull();
  });

  it('Search_asks_for_the_first_page_of_the_query_and_keeps_it_in_the_address', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', (request) =>
      json(
        page(request.search.get('q') === 'sour' ? [video('v2', { title: 'Sourdough' })] : [video('v1'), video('v2')]),
      ),
    );
    const { user, router } = withSearchBox('/?page=2');
    await screen.findAllByTestId('video-card');

    await user.type(screen.getByTestId('search'), 'sour');

    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(1));
    const last = gridCalls(api).at(-1);
    expect(last?.search.get('q')).toBe('sour');
    expect(last?.search.get('page')).toBe('1');
    expect(router.state.location.search).toBe('?q=sour');
    // One request for the whole word, not one per letter.
    expect(gridCalls(api)).toHaveLength(2);
  });

  it('Search_and_category_start_from_the_address', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', json(page([video('v1')])));
    withSearchBox('/?q=bread&category=Music&page=2');

    await screen.findByTestId('video-card');
    expect(screen.getByTestId('search')).toHaveValue('bread');
    const [request] = gridCalls(api);
    expect(request?.search.get('q')).toBe('bread');
    expect(request?.search.get('category')).toBe('Music');
    // The grid grows by Load more now: an old address's page is not where it starts.
    expect(request?.search.get('page')).toBe('1');
  });

  it('Clearing_the_search_from_outside_empties_the_box', async () => {
    fakeApi().on('GET /api/videos', json(page([video('v1')])));
    const { router } = withSearchBox('/?q=bread');
    await screen.findByTestId('video-card');

    // The brand link in the header goes to "/" while this page stays mounted.
    await router.navigate('/');

    await waitFor(() => expect(screen.getByTestId('search')).toHaveValue(''));
  });

  it('One_page_of_videos_has_no_load_more', async () => {
    fakeApi().on('GET /api/videos', json(page([video('v1')])));
    renderPage(<HomePage />);

    await screen.findByTestId('video-card');
    expect(screen.queryByTestId('load-more')).toBeNull();
  });

  it('Says_when_no_video_matches_and_offers_all_videos', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', (request) => json(page(request.search.get('q') ? [] : [video('v1')])));
    const { user } = withSearchBox('/?q=zzz');

    expect(await screen.findByText('No videos found.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'See all videos' }));
    expect(await screen.findByTestId('video-card')).toBeInTheDocument();
    expect(screen.getByTestId('search')).toHaveValue('');
  });

  it('Says_when_the_videos_could_not_load_and_tries_again', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', problem(503, { title: 'The service is not available. Try again in a moment.' }));
    const { user } = renderPage(<HomePage />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load videos.');

    api.on('GET /api/videos', json(page([video('v1')])));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('video-card')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Chips_filter_the_grid_and_keep_the_search', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', (request) =>
      json(
        page(
          request.search.get('category') === 'Music'
            ? [video('m1', { title: 'Harbour at Dawn' })]
            : [video('v1', { title: 'Bread at Dawn' }), video('m1', { title: 'Harbour at Dawn' })],
        ),
      ),
    );
    const { user, router } = withSearchBox('/?q=dawn');
    expect(await screen.findAllByTestId('video-card')).toHaveLength(2);

    await user.click(screen.getByRole('link', { name: 'Music' }));

    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(1));
    expect(router.state.location.search).toBe('?q=dawn&category=Music');
    const last = gridCalls(api).at(-1);
    expect(last?.search.get('q')).toBe('dawn');
    expect(last?.search.get('category')).toBe('Music');
    expect(screen.getByTestId('search')).toHaveValue('dawn');
    expect(screen.getByRole('link', { current: true })).toHaveTextContent('Music');

    await user.click(screen.getByRole('link', { name: 'All' }));
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(2));
    expect(router.state.location.search).toBe('?q=dawn');
  });

  it('Shelves_show_only_without_a_search_and_a_category', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', json(page([video('v1')])));
    const { router } = renderPage(<HomePage />);

    await allThreeShelves();
    const shelves = screen.getAllByTestId('shelf');
    expect(shelves.map((shelf) => shelf.dataset.shelf)).toEqual(['scarce', 'new-editions', 'popular']);
    expect(shelves.map((shelf) => within(shelf).getByRole('heading', { level: 2 }).textContent)).toEqual([
      'Almost sold out',
      'New editions',
      'Popular this week',
    ]);
    const asked = () => api.calls('GET /api/videos').filter((request) => request.search.has('sort'));
    expect(asked().map((request) => Object.fromEntries(request.search))).toEqual(
      expect.arrayContaining([
        // "Almost sold out": an edition on sale with fewer than 10 copies left (the owner's decision, 2026-12-24).
        { onSale: 'true', sort: 'scarce', copiesLeftUnder: '10', pageSize: '12' },
        { onSale: 'true', sort: 'new', pageSize: '12' },
        { sort: 'popular', pageSize: '12' },
      ]),
    );
    expect(asked()).toHaveLength(3);

    await router.navigate('/?category=Music');
    await waitFor(() => expect(screen.queryByTestId('shelf')).toBeNull());
    await router.navigate('/?q=bread');
    await waitFor(() => expect(gridCalls(api).at(-1)?.search.get('q')).toBe('bread'));
    expect(screen.queryByTestId('shelf')).toBeNull();
    expect(asked()).toHaveLength(3);
  });

  it('Almost_sold_out_names_the_scarcest_edition_and_every_other_card_the_cheapest', async () => {
    // One video, everywhere: Digital at 4.99 with 962 left, and its last 2 DVDs at 29.
    const both = video('v1', {
      cheapestEdition: { format: 'Digital', price: 4.99, copiesLeft: 962 },
      scarcestEdition: { format: 'Dvd', price: 29, copiesLeft: 2 },
    });
    fakeApi().on('GET /api/videos', json(page([both])));
    renderPage(<HomePage />);
    await allThreeShelves();

    const shelf = (id: string) => screen.getAllByTestId('shelf').find((s) => s.dataset.shelf === id)!;
    const shopLine = (card: HTMLElement) =>
      `${within(card).getByTestId('card-price').textContent} · ${within(card).getByTestId('card-copies-left').textContent}`;
    expect(shopLine(within(shelf('scarce')).getByTestId('shelf-card'))).toBe('DVD 29.00 · 2 left');
    expect(shopLine(within(shelf('new-editions')).getByTestId('shelf-card'))).toBe('Digital from 4.99 · 962 left');
    expect(shopLine(within(shelf('popular')).getByTestId('shelf-card'))).toBe('Digital from 4.99 · 962 left');
    expect(shopLine(screen.getByTestId('video-card'))).toBe('Digital from 4.99 · 962 left');
  });

  it('A_video_on_a_shelf_and_in_the_grid_is_one_video_card', async () => {
    fakeApi().on('GET /api/videos', json(page([video('v1', { title: 'Sourdough in Zero Gravity' })])));
    renderPage(<HomePage />);

    await waitFor(() => expect(screen.getAllByTestId('shelf-card')).toHaveLength(3));
    // tests/e2e: getByTestId('video-card').getByRole('link', { name: <title> }) refuses to click a match of two.
    const cards = screen.getAllByTestId('video-card');
    const byTitle = cards.flatMap((card) =>
      within(card).queryAllByRole('link', { name: /Sourdough in Zero Gravity/i }),
    );
    expect(byTitle).toHaveLength(1);
  });

  it('An_empty_or_a_failed_shelf_is_absent', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', (request) => {
      const sort = request.search.get('sort');
      return sort === 'scarce' ? json(page([])) : sort === 'new' ? problem(503) : json(page([video('v1')]));
    });
    const { queryClient } = renderPage(<HomePage />);

    await screen.findAllByTestId('shelf');
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getAllByTestId('shelf').map((shelf) => shelf.dataset.shelf)).toEqual(['popular']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Load_more_appends_the_next_page_and_stops_at_the_total', async () => {
    const api = fakeApi();
    fortyFive(api);
    const { user, router } = renderPage(<HomePage />);
    expect(await screen.findAllByTestId('video-card')).toHaveLength(20);

    await user.click(screen.getByTestId('load-more'));
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(40));
    await user.click(screen.getByTestId('load-more'));
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(45));

    expect(screen.queryByTestId('load-more')).toBeNull();
    expect(gridCalls(api).map((request) => request.search.get('page'))).toEqual(['1', '2', '3']);
    expect(router.state.location.search).toBe('');
  });

  it('A_failed_next_page_keeps_the_cards_and_offers_to_try_again', async () => {
    const api = fakeApi();
    fortyFive(api);
    const { user } = renderPage(<HomePage />);
    expect(await screen.findAllByTestId('video-card')).toHaveLength(20);
    api.on('GET /api/videos', problem(503));

    await user.click(screen.getByTestId('load-more'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load more videos.');
    expect(screen.getAllByTestId('video-card')).toHaveLength(20);
    expect(screen.getByTestId('load-more')).toHaveTextContent('Try again');
    fortyFive(api);
    await user.click(screen.getByTestId('load-more'));
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(40));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('A_video_pushed_onto_the_next_page_shows_once', async () => {
    // A video published between the two calls moves every card one place on: page 2 starts with page 1's last.
    const api = fakeApi();
    api.on('GET /api/videos', (request) =>
      json(
        request.search.get('page') === '2'
          ? page([video('v2'), video('v3')], { page: 2, total: 4 })
          : page([video('v1'), video('v2')], { total: 4 }),
      ),
    );
    const { user } = renderPage(<HomePage />);
    await screen.findAllByTestId('video-card');

    await user.click(screen.getByTestId('load-more'));

    await screen.findByText('Video v3');
    expect(screen.getAllByTestId('video-card').map((card) => card.textContent)).toEqual([
      expect.stringContaining('Video v1'),
      expect.stringContaining('Video v2'),
      expect.stringContaining('Video v3'),
    ]);
  });

  it('Load_more_is_pressed_when_it_scrolls_into_view', async () => {
    const viewport = fakeViewport();
    const api = fakeApi();
    fortyFive(api);
    renderPage(<HomePage />);
    expect(await screen.findAllByTestId('video-card')).toHaveLength(20);
    // The observer's first report says the button is out of view: nothing may be asked for then.
    await aTick();
    expect(gridCalls(api)).toHaveLength(1);

    viewport.show(screen.getByTestId('load-more'));

    // The button stays in view while the cards arrive, so each page asks for the next until the total.
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(45));
    expect(screen.queryByTestId('load-more')).toBeNull();
    expect(gridCalls(api).map((request) => request.search.get('page'))).toEqual(['1', '2', '3']);
  });

  it('Typing_hides_the_shelves_and_filters_the_grid', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', (request) =>
      json(
        page(
          request.search.get('q') === 'sour'
            ? [video('v2', { title: 'Sourdough' })]
            : [video('v1'), video('v2', { title: 'Sourdough' })],
        ),
      ),
    );
    const { user, router } = withSearchBox();
    await allThreeShelves();

    await user.type(screen.getByTestId('search'), 'sour');

    // The shelves follow the address, which the box changes after its pause.
    await waitFor(() => expect(screen.queryByTestId('shelf')).toBeNull());
    expect(router.state.location.search).toBe('?q=sour');
    await waitFor(() => expect(screen.getAllByTestId('video-card')).toHaveLength(1));
    expect(screen.getByTestId('video-card')).toHaveTextContent('Sourdough');
  });

  it('The_logo_clears_the_search_and_the_category', async () => {
    const api = fakeApi();
    api.on('GET /auth/user', json({ isAuthenticated: false }));
    api.on('GET /api/videos', json(page([video('v1')])));
    const { user, router } = renderApp('/?q=bread&category=Music');
    await screen.findByTestId('video-card');
    expect(screen.queryByTestId('shelf')).toBeNull();

    await user.click(screen.getByRole('link', { name: 'newstore' }));

    await allThreeShelves();
    expect(router.state.location.search).toBe('');
    expect(screen.getByTestId('search')).toHaveValue('');
    expect(screen.getByRole('link', { current: true, name: 'All' })).toBeInTheDocument();
    const last = gridCalls(api).at(-1);
    expect(last?.search.get('q')).toBe('');
    expect(last?.search.has('category')).toBe(false);
  });

  it('A_failed_next_page_is_not_pressed_again_by_scrolling', async () => {
    const viewport = fakeViewport();
    const api = fakeApi();
    fortyFive(api);
    renderPage(<HomePage />);
    expect(await screen.findAllByTestId('video-card')).toHaveLength(20);
    // Page 2 waits until the page shows it on its way, as on a real network, then fails; any later call fails too.
    const pageTwo = api.hold('GET /api/videos');
    api.on('GET /api/videos', problem(503));

    viewport.show(screen.getByTestId('load-more'));
    expect((await pageTwo.request).search.get('page')).toBe('2');
    await waitFor(() => expect(screen.getByTestId('load-more')).toBeDisabled());
    pageTwo.respond(problem(503));

    // The button is still in view: a new observer would report it at once and ask again, in a loop.
    await waitFor(() => expect(screen.getByTestId('load-more')).toHaveTextContent('Try again'));
    await aTick();
    await aTick();
    expect(gridCalls(api).filter((request) => request.search.get('page') === '2')).toHaveLength(1);
  });

  it('The_chips_and_the_category_heading_show_on_first_render', async () => {
    // Catalog applies `category` (A9), so nothing waits for an answer: the row and the address's category are on
    // screen while the first page loads. An empty category keeps both, so the viewer can choose again.
    const api = fakeApi();
    const grid = api.hold('GET /api/videos');
    renderPage(<HomePage />, { route: '/?category=Gaming' });

    expect(screen.getAllByTestId('category-chip')).toHaveLength(11);
    expect(screen.getByRole('link', { current: true })).toHaveTextContent('Gaming');
    expect(screen.getByRole('heading', { level: 2, name: 'Gaming' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Loading videos' })).toBeInTheDocument();

    grid.respond(json(page([])));
    expect(await screen.findByText('Nothing in Gaming yet.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Gaming' })).toBeInTheDocument();
    expect(screen.getAllByTestId('category-chip')).toHaveLength(11);
    expect(api.calls('GET /api/videos')).toHaveLength(1);
  });

  it('An_unknown_category_in_the_address_is_all_videos_with_the_shelves', async () => {
    // An old link or a typo. Catalog would refuse `category=Knitting` with a 400 at `category`, so the page asks for
    // everything and reads the address as All (`categoryOf`, CategoryChips.tsx).
    const api = fakeApi();
    api.on('GET /api/videos', json(page([video('v1')])));
    renderPage(<HomePage />, { route: '/?category=Knitting' });

    await allThreeShelves();
    expect(gridCalls(api)).toHaveLength(1);
    expect(gridCalls(api)[0]?.search.has('category')).toBe(false);
    expect(screen.getByRole('heading', { level: 2, name: 'All videos' })).toBeInTheDocument();
    expect(screen.getByRole('link', { current: true })).toHaveTextContent('All');
  });

  it('A_failed_grid_shows_the_pages_error_state_as_before', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', (request) => (request.search.has('sort') ? json(page([video('v1')])) : problem(503)));
    renderPage(<HomePage />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load videos.');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    // The shelves answered: only the grid's place shows the failure.
    await allThreeShelves();
    expect(screen.queryByTestId('video-card')).toBeNull();
  });
});
