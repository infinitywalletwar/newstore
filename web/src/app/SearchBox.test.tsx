import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PagedResult, VideoSummary } from '../api/models';
import { CARD_DEFAULTS } from '../test/card-defaults';
import { fakeApi, json, problem, type FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';
import { SEARCH_DELAY_MS } from './SearchBox';

const VIDEOS = 'GET /api/videos';
const SUGGEST = 'GET /api/search/suggest';

const TITLES = ['Sourdough in Zero Gravity', 'Soldering Under a Microscope', 'Hot Sauce for Dulled Taste'];

const card = (title: string, index: number): VideoSummary => ({
  id: `v${index + 1}`,
  title,
  durationSeconds: 65,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Bakery', slug: 'bakery' },
  thumbnailUrl: null,
  ...CARD_DEFAULTS,
});
/** Catalog's answer for `q`: the cards whose title contains it. */
const found = (q: string): PagedResult<VideoSummary> => {
  const items = TITLES.map(card).filter((v) => v.title.toLowerCase().includes(q.toLowerCase()));
  return { items, page: 1, pageSize: 20, total: items.length };
};

/** The whole app, signed out: the grid searches the three titles, and the suggestions are those that start with `q`. */
function open(route = '/') {
  const api = fakeApi();
  api.on('GET /auth/user', json({ isAuthenticated: false }));
  api.on(VIDEOS, (request) => json(found(request.search.get('q') ?? '')));
  api.on(SUGGEST, (request) => {
    const q = (request.search.get('q') ?? '').toLowerCase();
    return json(TITLES.filter((title) => title.toLowerCase().startsWith(q)));
  });
  return { api, ...renderApp(route) };
}

/**
 * The grid's calls of `GET /api/videos`. The home page's shelves call it too, each with a `sort` and no `q`
 * (src/pages/home/Shelf.tsx); the grid always sends `q`, empty or not. Only a call that is a shelf's by both marks
 * is skipped, so any other call still counts against the grid's.
 */
const gridCalls = (api: FakeApi) => api.calls(VIDEOS).filter((r) => !(r.search.has('sort') && !r.search.has('q')));
const box = () => screen.getByTestId('search');
const list = () => screen.queryByTestId('search-suggestions');
const cards = () => screen.getAllByTestId('video-card');

describe('search box', () => {
  it('Typing_on_the_home_page_filters_the_grid', async () => {
    const { user, router, api } = open('/');
    await waitFor(() => expect(cards()).toHaveLength(3));

    await user.type(box(), 'sour');

    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toHaveTextContent('Sourdough in Zero Gravity');
    expect(router.state.location.search).toBe('?q=sour');
    // Replaced, not pushed: Back leaves the page instead of undoing letters. One request for the word.
    expect(router.state.historyAction).toBe('REPLACE');
    expect(gridCalls(api).map((r) => r.search.get('q'))).toEqual(['', 'sour']);
  });

  it('Typing_on_another_page_goes_home_with_the_text', async () => {
    const { user, router } = open('/nowhere');
    await screen.findByText('There is no such page.');

    await user.type(box(), 'solder');

    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(router.state.location.search).toBe('?q=solder');
    // Pushed: Back returns to the page the viewer searched from.
    expect(router.state.historyAction).toBe('PUSH');
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(cards()[0]).toHaveTextContent('Soldering Under a Microscope');
    expect(box()).toHaveValue('solder');
  });

  it('A_search_still_waiting_is_dropped_when_the_viewer_leaves', async () => {
    // tests/e2e fills the box and clicks a card at once, inside the pause. The box is the shell's, so it outlives the
    // page: the search it was about to run must not take the viewer back to the grid. The test leaves for a page with
    // no code to fetch, so the navigation lands at once and the rule alone decides.
    const { router, api } = open('/');
    await waitFor(() => expect(cards()).toHaveLength(3));
    vi.useFakeTimers({ shouldAdvanceTime: true });

    fireEvent.change(box(), { target: { value: 'sour' } });
    await act(() => router.navigate('/nowhere'));
    await act(() => vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS * 2));

    expect(router.state.location.pathname).toBe('/nowhere');
    expect(gridCalls(api).map((r) => r.search.get('q'))).toEqual(['']);
    // The box keeps what was typed: only the search is dropped.
    expect(box()).toHaveValue('sour');
  });

  it('Suggestions_show_from_two_characters', async () => {
    const { user, api } = open('/');
    await waitFor(() => expect(cards()).toHaveLength(3));
    // The grid never answers the search, so nothing closes the list but the test.
    api.hold(VIDEOS);

    await user.type(box(), 's');
    expect(list()).toBeNull();
    expect(api.calls(SUGGEST)).toHaveLength(0);

    await user.keyboard('o');

    const options = within(await screen.findByTestId('search-suggestions')).getAllByTestId('search-suggestion');
    expect(options.map((option) => option.textContent)).toEqual([
      'Sourdough in Zero Gravity',
      'Soldering Under a Microscope',
    ]);
    expect(api.calls(SUGGEST).map((r) => r.search.get('q'))).toEqual(['so']);
    expect(box()).toHaveAttribute('aria-expanded', 'true');
    expect(box()).toHaveAttribute('aria-controls', screen.getByTestId('search-suggestions').id);
  });

  it('Suggestions_close_when_the_grid_shows_the_typed_text', async () => {
    // Review Focus 4: tests/e2e types into the box and clicks a card at once. A list left open on top of the cards
    // would hold that click until it times out.
    const { user, router, api } = open('/');
    await waitFor(() => expect(cards()).toHaveLength(3));
    const search = api.hold(VIDEOS);

    await user.type(box(), 'sour');
    expect(await screen.findByTestId('search-suggestions')).toBeInTheDocument();
    expect((await search.request).search.get('q')).toBe('sour');
    // Asked, not answered: the grid still shows the last results, so the list stays.
    expect(list()).toBeInTheDocument();

    search.respond(json(found('sour')));

    await waitFor(() => expect(list()).toBeNull());
    expect(cards()).toHaveLength(1);
    expect(box()).toHaveAttribute('aria-expanded', 'false');
    await user.click(within(cards()[0]!).getByRole('link', { name: 'Sourdough in Zero Gravity' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/videos/v1'));
  });

  it('A_failed_suggest_call_shows_no_list_and_no_error', async () => {
    const { user, api } = open('/');
    await waitFor(() => expect(cards()).toHaveLength(3));
    api.hold(VIDEOS);
    // Until Catalog has the endpoint, the gateway answers 404.
    api.on(SUGGEST, problem(404, { title: 'Not found.' }));

    await user.type(box(), 'sour');

    await waitFor(() => expect(api.calls(SUGGEST).length).toBeGreaterThan(0));
    expect(list()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(box()).toHaveAttribute('aria-expanded', 'false');
  });

  it('Choosing_a_suggestion_searches_for_it', async () => {
    const { user, router, api } = open('/');
    await waitFor(() => expect(cards()).toHaveLength(3));

    // By the keyboard: Down moves into the list, Enter takes the option.
    await user.type(box(), 'so');
    await screen.findByTestId('search-suggestions');
    await user.keyboard('{ArrowDown}');
    const first = screen.getAllByTestId('search-suggestion')[0]!;
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(box()).toHaveAttribute('aria-activedescendant', first.id);
    await user.keyboard('{Enter}');

    expect(box()).toHaveValue('Sourdough in Zero Gravity');
    expect(list()).toBeNull();
    await waitFor(() => expect(router.state.location.search).toBe('?q=Sourdough+in+Zero+Gravity'));
    await waitFor(() => expect(cards()).toHaveLength(1));

    // By the mouse, while the grid has not answered yet.
    api.hold(VIDEOS);
    await user.clear(box());
    await user.type(box(), 'sol');
    await user.click(await screen.findByRole('option', { name: 'Soldering Under a Microscope' }));

    expect(box()).toHaveValue('Soldering Under a Microscope');
    expect(box()).toHaveFocus();
    expect(list()).toBeNull();
    await waitFor(() => expect(router.state.location.search).toBe('?q=Soldering+Under+a+Microscope'));
  });

  it('Escape_closes_the_list', async () => {
    const { user, api } = open('/');
    await waitFor(() => expect(cards()).toHaveLength(3));
    api.hold(VIDEOS);

    await user.type(box(), 'so');
    await screen.findByTestId('search-suggestions');
    await user.keyboard('{Escape}');

    expect(list()).toBeNull();
    expect(box()).toHaveValue('so');
    // Typing again brings it back; leaving the box closes it too.
    await user.keyboard('u');
    expect(await screen.findByTestId('search-suggestions')).toBeInTheDocument();
    await user.tab();
    expect(list()).toBeNull();
  });
});
