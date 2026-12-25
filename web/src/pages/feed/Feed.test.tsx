import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VideoSummary } from '../../api/models';
import { queries } from '../../api/queries';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json, problem, type RecordedRequest } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { SubscriptionsPage } from './SubscriptionsPage';

const FEED = 'GET /api/me/feed';
const VIDEOS = 'GET /api/videos';

const video = (id: string): VideoSummary => ({
  id,
  title: `Video ${id}`,
  durationSeconds: 65,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Bakery', slug: 'bakery' },
  thumbnailUrl: null,
  ...CARD_DEFAULTS,
});
/** Catalog's answer to `ids`: one page of what it found. */
const cards = (items: VideoSummary[]) => json({ items, page: 1, pageSize: 50, total: items.length });
const idsOf = (request: RecordedRequest) => request.search.get('ids')?.split(',') ?? [];
/** Catalog as it answers `ids`: the cards in the order asked, without `gone`, which is not public. */
const catalog = (request: RecordedRequest) =>
  cards(
    idsOf(request)
      .filter((id) => id !== 'gone')
      .map(video),
  );

/** The cards' titles, top to bottom. */
const titles = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent);

const open = () => renderPage(<SubscriptionsPage />, { path: '/feed/subscriptions' });

describe('subscriptions feed', () => {
  it('The_feed_shows_cards_in_the_feeds_order', async () => {
    const api = fakeApi();
    api.on(FEED, json({ items: ['c', 'a', 'b'], nextCursor: null }));
    // Catalog sends its own order here: the page keeps the feed's.
    api.on(VIDEOS, cards([video('a'), video('b'), video('c')]));
    open();

    await screen.findByTestId('feed');
    expect(titles()).toEqual(['Video c', 'Video a', 'Video b']);
    expect(api.calls(VIDEOS).map((r) => r.search.get('ids'))).toEqual(['c,a,b']);
  });

  it('An_id_Catalog_left_out_is_skipped', async () => {
    const api = fakeApi();
    api.on(FEED, json({ items: ['a', 'gone', 'b'], nextCursor: null }));
    api.on(VIDEOS, catalog);
    open();

    await screen.findByTestId('feed');
    expect(titles()).toEqual(['Video a', 'Video b']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Load_more_follows_the_cursor_and_ends_without_one', async () => {
    const api = fakeApi();
    api.on(FEED, (request) =>
      json(
        request.search.get('cursor') === 'k2'
          ? { items: ['c'], nextCursor: null }
          : { items: ['a', 'b'], nextCursor: 'k2' },
      ),
    );
    api.on(VIDEOS, catalog);
    const { user } = open();
    await screen.findByTestId('feed');
    expect(titles()).toEqual(['Video a', 'Video b']);

    await user.click(screen.getByTestId('load-more'));

    await waitFor(() => expect(titles()).toEqual(['Video a', 'Video b', 'Video c']));
    expect(api.calls(FEED).map((r) => r.search.get('cursor'))).toEqual([null, 'k2']);
    expect(screen.queryByTestId('load-more')).toBeNull();
  });

  it('No_subscriptions_shows_the_empty_state', async () => {
    const api = fakeApi();
    api.on(FEED, json({ items: [], nextCursor: null }));
    open();

    expect(await screen.findByTestId('feed-empty')).toHaveTextContent('No videos from your subscriptions yet.');
    expect(api.calls(VIDEOS)).toHaveLength(0);
    expect(screen.queryByTestId('feed')).toBeNull();
    expect(screen.queryByTestId('load-more')).toBeNull();
  });

  it('Community_down_shows_a_notice_with_retry', async () => {
    const api = fakeApi();
    api.on(FEED, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    api.on(VIDEOS, catalog);
    const { user } = open();

    const notice = await screen.findByTestId('feed-error');
    expect(within(notice).getByRole('alert')).toHaveTextContent('Could not load your subscriptions.');
    expect(api.calls(VIDEOS)).toHaveLength(0);
    // The page stays, under its own heading: the notice is in the list's place.
    expect(screen.getByRole('heading', { level: 1, name: 'Subscriptions' })).toBeInTheDocument();

    api.on(FEED, json({ items: ['a'], nextCursor: null }));
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));

    await screen.findByTestId('feed');
    expect(titles()).toEqual(['Video a']);
    expect(screen.queryByTestId('feed-error')).toBeNull();
  });

  it('Catalog_down_shows_the_notice_too', async () => {
    const api = fakeApi();
    api.on(FEED, json({ items: ['a', 'b'], nextCursor: null }));
    api.on(VIDEOS, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    const { user } = open();

    const notice = await screen.findByTestId('feed-error');
    expect(screen.queryByTestId('feed')).toBeNull();

    api.on(VIDEOS, catalog);
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));

    await screen.findByTestId('feed');
    expect(titles()).toEqual(['Video a', 'Video b']);
  });

  it('A_next_page_that_fails_keeps_the_cards_and_offers_try_again', async () => {
    const api = fakeApi();
    api.on(FEED, (request) =>
      json(
        request.search.get('cursor') === 'k2'
          ? { items: ['c'], nextCursor: null }
          : { items: ['a', 'b'], nextCursor: 'k2' },
      ),
    );
    api.on(VIDEOS, catalog);
    const { user } = open();
    await screen.findByTestId('feed');
    const second = api.hold(VIDEOS);

    await user.click(screen.getByTestId('load-more'));
    await second.request;
    second.respond(problem(503, { title: 'The service is not available. Try again in a moment.' }));

    // The cards stay; the notice takes Load more's place.
    const notice = await screen.findByTestId('feed-error');
    expect(notice).toHaveTextContent('Could not load more videos.');
    expect(titles()).toEqual(['Video a', 'Video b']);
    expect(screen.queryByTestId('load-more')).toBeNull();

    await user.click(within(notice).getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(titles()).toEqual(['Video a', 'Video b', 'Video c']));
    // The page failed whole, so both services are asked again for it.
    expect(api.calls(FEED).map((r) => r.search.get('cursor'))).toEqual([null, 'k2', 'k2']);
    expect(api.calls(VIDEOS).map((r) => r.search.get('ids'))).toEqual(['a,b', 'c', 'c']);
    expect(screen.queryByTestId('feed-error')).toBeNull();
  });

  it('Load_more_waits_while_the_feed_is_read_again', async () => {
    const api = fakeApi();
    api.on(FEED, json({ items: ['a', 'b'], nextCursor: 'k2' }));
    api.on(VIDEOS, catalog);
    const { queryClient } = open();
    await screen.findByTestId('feed');
    expect(screen.getByTestId('load-more')).toBeEnabled();
    const again = api.hold(FEED);

    // A refetch reads every page again from the first: a next page asked meanwhile would race it.
    void queryClient.refetchQueries({ queryKey: queries.feed().queryKey });
    await again.request;
    await waitFor(() => expect(screen.getByTestId('load-more')).toBeDisabled());

    again.respond(json({ items: ['a', 'b'], nextCursor: 'k2' }));
    await waitFor(() => expect(screen.getByTestId('load-more')).toBeEnabled());
  });

  it('A_failed_refresh_keeps_the_cards_and_says_so', async () => {
    const api = fakeApi();
    api.on(FEED, json({ items: ['a', 'b'], nextCursor: null }));
    api.on(VIDEOS, catalog);
    const { user, queryClient } = open();
    await screen.findByTestId('feed');

    api.on(FEED, problem(503, { title: 'The service is not available. Try again in a moment.' }));
    await queryClient.refetchQueries({ queryKey: queries.feed().queryKey });

    const notice = await screen.findByTestId('feed-error');
    expect(notice).toHaveTextContent('Could not refresh your subscriptions.');
    expect(titles()).toEqual(['Video a', 'Video b']);

    api.on(FEED, json({ items: ['c', 'a', 'b'], nextCursor: null }));
    await user.click(within(notice).getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(titles()).toEqual(['Video c', 'Video a', 'Video b']));
    expect(screen.queryByTestId('feed-error')).toBeNull();
  });

  it('After_a_failed_page_a_refetch_on_its_way_is_no_failed_refresh', async () => {
    const api = fakeApi();
    api.on(FEED, (request) =>
      json(
        request.search.get('cursor') === 'k2'
          ? { items: ['c'], nextCursor: null }
          : { items: ['a', 'b'], nextCursor: 'k2' },
      ),
    );
    api.on(VIDEOS, catalog);
    const { user, queryClient } = open();
    await screen.findByTestId('feed');
    const second = api.hold(VIDEOS);
    await user.click(screen.getByTestId('load-more'));
    await second.request;
    second.respond(problem(503, { title: 'The service is not available. Try again in a moment.' }));
    expect(await screen.findByTestId('feed-error')).toHaveTextContent('Could not load more videos.');

    // The query stays in error while the refetch is on its way, but that is no failed refresh yet.
    const again = api.hold(FEED);
    void queryClient.refetchQueries({ queryKey: queries.feed().queryKey });
    await again.request;
    await waitFor(() => expect(screen.queryByText('Could not load more videos.')).toBeNull());
    expect(screen.queryByText(/Could not refresh your subscriptions/)).toBeNull();
    expect(screen.getByTestId('load-more')).toBeDisabled();

    // Once it fails, it is.
    again.respond(problem(503, { title: 'The service is not available. Try again in a moment.' }));
    expect(await screen.findByTestId('feed-error')).toHaveTextContent('Could not refresh your subscriptions.');
    expect(titles()).toEqual(['Video a', 'Video b']);
  });

  it('A_second_page_never_overtakes_the_first_or_repeats_a_card', async () => {
    const api = fakeApi();
    let shifted = false;
    api.on(FEED, (request) =>
      json(
        request.search.has('cursor')
          ? { items: shifted ? ['b', 'c'] : ['c', 'd'], nextCursor: null }
          : { items: ['a', 'b'], nextCursor: 'k2' },
      ),
    );
    api.on(VIDEOS, catalog);
    const first = api.hold(VIDEOS);
    const { user } = open();
    await first.request;

    // The first page's cards are on their way: no card yet, and no way to ask for the next page.
    expect(screen.getByRole('status', { name: 'Loading your subscriptions' })).toBeInTheDocument();
    expect(screen.queryByTestId('load-more')).toBeNull();
    expect(api.calls(FEED)).toHaveLength(1);
    first.respond(cards([video('a'), video('b')]));

    // A video published meanwhile pushes `b` onto the next page, as the mock's offset cursor does.
    shifted = true;
    const second = api.hold(VIDEOS);
    await user.click(await screen.findByTestId('load-more'));
    await second.request;
    expect(titles()).toEqual(['Video a', 'Video b']);
    expect(screen.getByTestId('load-more')).toBeDisabled();

    second.respond(cards([video('b'), video('c')]));
    await waitFor(() => expect(titles()).toEqual(['Video a', 'Video b', 'Video c']));
  });

  it('A_page_of_more_than_fifty_ids_asks_Catalog_fifty_at_a_time', async () => {
    const api = fakeApi();
    const ids = Array.from({ length: 60 }, (_, i) => `v${i + 1}`);
    // More than Community's own limit allows: Catalog refuses more than 50 ids in one call.
    api.on(FEED, json({ items: ids, nextCursor: null }));
    api.on(VIDEOS, catalog);
    open();

    await screen.findByTestId('feed');
    expect(api.calls(VIDEOS).map((r) => idsOf(r).length)).toEqual([50, 10]);
    expect(titles()).toEqual(ids.map((id) => `Video ${id}`));
  });
});
