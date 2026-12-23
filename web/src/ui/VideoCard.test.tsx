import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VideoSummary } from '../api/models';
import { CARD_DEFAULTS } from '../test/card-defaults';
import { renderPage } from '../test/render';
import { VideoCard } from './VideoCard';

const video: VideoSummary = {
  id: 'v1',
  title: 'Sourdough in Zero Gravity',
  durationSeconds: 65,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Orbital Kitchen', slug: 'orbital-kitchen' },
  thumbnailUrl: null,
  ...CARD_DEFAULTS,
};

describe('video card', () => {
  it('The_card_links_to_the_video_by_its_title_and_to_the_channel_by_its_name', () => {
    renderPage(
      <ul>
        <VideoCard video={video} />
      </ul>,
    );

    const card = screen.getByTestId('video-card');
    // tests/e2e opens a video with getByRole('link', { name: <title> }) inside the card: exactly one link may match.
    const byTitle = within(card).getAllByRole('link', { name: /Sourdough in Zero Gravity/i });
    expect(byTitle).toHaveLength(1);
    expect(byTitle[0]).toHaveAttribute('href', '/videos/v1');
    const channel = within(card).getByTestId('channel-link');
    expect(channel).toHaveAccessibleName('Orbital Kitchen');
    expect(channel).toHaveAttribute('href', '/channels/orbital-kitchen');
    expect(within(card).getAllByRole('link')).toHaveLength(2);
  });

  it('On_the_channels_own_page_the_name_is_text_and_the_title_is_the_only_link', () => {
    renderPage(
      <ul>
        <VideoCard video={video} channelLink={false} />
      </ul>,
    );

    const card = screen.getByTestId('video-card');
    expect(within(card).getAllByRole('link')).toHaveLength(1);
    expect(within(card).queryByTestId('channel-link')).toBeNull();
    expect(card).toHaveTextContent('Orbital Kitchen');
  });

  it('A_card_has_exactly_one_link_named_by_the_title', () => {
    // Everything the card can show at once: a price, the copies left, a count. None of it may be a second title link.
    const card = renderCard({
      ...video,
      views: 1234,
      cheapestEdition: { format: 'Dvd', price: 19.99, copiesLeft: 3 },
    });

    // tests/e2e: getByTestId('video-card').getByRole('link', { name: <title> }) must find one element.
    const byTitle = within(card).getAllByRole('link', { name: /Sourdough in Zero Gravity/i });
    expect(byTitle).toHaveLength(1);
    expect(byTitle[0]).toHaveAccessibleName('Sourdough in Zero Gravity');
    expect(
      within(card)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/videos/v1', '/channels/orbital-kitchen']);
  });

  it('A_card_shows_views_and_the_cheapest_edition', () => {
    const card = renderCard({
      ...video,
      views: 1234,
      cheapestEdition: { format: 'Dvd', price: 19.99, copiesLeft: 3 },
    });

    expect(within(card).getByTestId('card-views')).toHaveTextContent('1.2K views');
    expect(within(card).getByTestId('card-price')).toHaveTextContent('DVD from 19.99');
    expect(within(card).getByTestId('card-copies-left')).toHaveTextContent('3 left');
  });

  it('A_card_without_an_edition_shows_no_price', () => {
    const card = renderCard({ ...video, views: 1, cheapestEdition: null });

    expect(within(card).getByTestId('card-views')).toHaveTextContent('1 view');
    expect(within(card).queryByTestId('card-price')).toBeNull();
    expect(within(card).queryByTestId('card-copies-left')).toBeNull();
  });

  it('A_card_from_a_catalog_before_phase_8a_shows_no_count_and_no_price', () => {
    // Until A9 and A8 reach the running Catalog its cards come without them (optional in models.ts): the card must not
    // break, nor show a made-up zero.
    const { category: _c, cheapestEdition: _e, views: _v, likes: _l, rating: _r, ratingCount: _n, ...older } = video;
    const card = renderCard(older);

    expect(within(card).getAllByRole('link', { name: /Sourdough in Zero Gravity/i })).toHaveLength(1);
    expect(within(card).queryByTestId('card-views')).toBeNull();
    expect(within(card).queryByTestId('card-price')).toBeNull();
  });
});

describe('a card on a shelf', () => {
  it('The_card_is_a_video_card_unless_a_shelf_gives_it_another_id', () => {
    // tests/e2e finds a video by `video-card` and its title, and refuses a locator that matches two elements. A shelf
    // can show a video the grid shows too, so its cards take another id.
    renderPage(
      <ul>
        <VideoCard video={video} />
        <VideoCard video={{ ...video, id: 'v2' }} data-testid="shelf-card" />
      </ul>,
    );

    const cards = screen.getAllByTestId('video-card');
    expect(cards).toHaveLength(1);
    expect(within(cards[0]!).getByRole('link', { name: 'Sourdough in Zero Gravity' })).toHaveAttribute(
      'href',
      '/videos/v1',
    );
    const shelf = screen.getByTestId('shelf-card');
    expect(within(shelf).getByRole('link', { name: 'Sourdough in Zero Gravity' })).toHaveAttribute(
      'href',
      '/videos/v2',
    );
  });
});

function renderCard(card: VideoSummary): HTMLElement {
  renderPage(
    <ul>
      <VideoCard video={card} />
    </ul>,
  );
  return screen.getByTestId('video-card');
}
