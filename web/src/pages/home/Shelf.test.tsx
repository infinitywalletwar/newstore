import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VideoSummary } from '../../api/models';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { SHELVES, Shelf } from './Shelf';

const card = (over: Partial<VideoSummary> = {}): VideoSummary => ({
  id: 'v1',
  title: 'Harbour at Dawn',
  durationSeconds: 65,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Northwind', slug: 'northwind' },
  thumbnailUrl: null,
  ...CARD_DEFAULTS,
  ...over,
});
const page = (items: VideoSummary[]) => ({ items, page: 1, pageSize: 12, total: items.length });

describe('shelf', () => {
  it('A_shelf_whose_cards_lack_its_data_is_absent', async () => {
    // Today's Catalog sends neither an edition nor views and ignores `onSale` and `sort` (models.ts), so each shelf
    // would repeat the grid's newest cards. "Almost sold out" gets cards without an edition, "Popular this week" cards
    // without views, each with the other field; "New editions" gets an edition, to show the shelf can appear at all.
    const withEdition = card({ cheapestEdition: { format: 'Dvd', price: 19.99, copiesLeft: 3 } });
    const { cheapestEdition: _e, ...noEdition } = card({ views: 1200 });
    const { views: _v, ...noViews } = withEdition;
    const answers: Record<string, VideoSummary> = { scarce: noEdition, new: withEdition, popular: noViews };
    const api = fakeApi();
    api.on('GET /api/videos', (request) => json(page([answers[request.search.get('sort') ?? '']!])));
    const { queryClient } = renderPage(
      <>
        {SHELVES.map((shelf) => (
          <Shelf key={shelf.id} shelf={shelf} />
        ))}
      </>,
    );

    await waitFor(() => expect(api.calls('GET /api/videos')).toHaveLength(3));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getAllByTestId('shelf').map((shelf) => shelf.dataset.shelf)).toEqual(['new-editions']);
  });
});
