import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PagedResult, VideoSummary } from '../../api/models';
import { SearchBox } from '../../app/SearchBox';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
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

    expect(await screen.findAllByTestId('video-card')).toHaveLength(2);
    const images = screen.getAllByTestId('video-thumbnail');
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
    const [request] = api.calls('GET /api/videos');
    expect(request?.search.get('q')).toBe('');
    expect(request?.search.get('page')).toBe('1');
  });

  it('Shows_skeletons_while_the_first_page_loads', async () => {
    const held = fakeApi().hold('GET /api/videos');
    renderPage(<HomePage />);

    expect(await screen.findByRole('status', { name: 'Loading videos' })).toBeInTheDocument();
    expect(screen.queryByTestId('video-card')).toBeNull();

    held.respond(json(page([video('v1')])));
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
    const last = api.calls('GET /api/videos').at(-1);
    expect(last?.search.get('q')).toBe('sour');
    expect(last?.search.get('page')).toBe('1');
    expect(router.state.location.search).toBe('?q=sour');
    // One request for the whole word, not one per letter.
    expect(api.calls('GET /api/videos')).toHaveLength(2);
  });

  it('Search_and_page_start_from_the_address', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', json(page([video('v1')], { page: 2, total: 21 })));
    withSearchBox('/?q=bread&page=2');

    await screen.findByTestId('video-card');
    expect(screen.getByTestId('search')).toHaveValue('bread');
    const [request] = api.calls('GET /api/videos');
    expect(request?.search.get('q')).toBe('bread');
    expect(request?.search.get('page')).toBe('2');
  });

  it('Clearing_the_search_from_outside_empties_the_box', async () => {
    fakeApi().on('GET /api/videos', json(page([video('v1')])));
    const { router } = withSearchBox('/?q=bread');
    await screen.findByTestId('video-card');

    // The brand link in the header goes to "/" while this page stays mounted.
    await router.navigate('/');

    await waitFor(() => expect(screen.getByTestId('search')).toHaveValue(''));
  });

  it('Next_and_previous_move_between_pages', async () => {
    const api = fakeApi();
    api.on('GET /api/videos', (request) => {
      const n = Number(request.search.get('page'));
      return json(page([video(`p${n}`)], { page: n, total: 41 }));
    });
    const { user, router } = renderPage(<HomePage />);
    await screen.findByText('Video p1');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Video p2');
    expect(router.state.location.search).toBe('?page=2');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Video p3');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText('Video p2');
  });

  it('One_page_of_videos_has_no_pager', async () => {
    fakeApi().on('GET /api/videos', json(page([video('v1')])));
    renderPage(<HomePage />);

    await screen.findByTestId('video-card');
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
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
});
