import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VideoSummary } from '../../api/models';
import { CARD_DEFAULTS } from '../../test/card-defaults';
import { fakeApi, json, problem } from '../../test/fake-api';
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
const shelvesOnScreen = () => screen.queryAllByTestId('shelf').map((shelf) => shelf.dataset.shelf);

describe('shelf', () => {
  it('A_shelf_shows_once_its_answer_has_cards', async () => {
    // Nothing while it loads: a placeholder for a shelf that may turn out absent would only collapse. Then an answer
    // with cards is a shelf, whatever the cards carry: Catalog has already filtered and sorted them.
    const api = fakeApi();
    const answer = api.hold('GET /api/videos');
    const { container } = renderPage(<Shelf shelf={SHELVES[0]} />);
    await answer.request;
    // Not a heading, a skeleton or a status line: nothing at all.
    expect(container).toBeEmptyDOMElement();

    answer.respond(json(page([card()])));

    expect(await screen.findByTestId('shelf')).toHaveAttribute('data-shelf', 'scarce');
  });

  it('A_shelf_is_absent_when_its_answer_is_empty_or_failed', async () => {
    // A failed call leaves no trace, as an empty answer does, whichever shelf it is; `popular` shows like the others
    // now that Catalog sorts by views.
    const api = fakeApi();
    api.on('GET /api/videos', (request) => {
      const sort = request.search.get('sort');
      return sort === 'scarce' ? json(page([])) : sort === 'new' ? problem(503) : json(page([card()]));
    });
    const { queryClient } = renderPage(
      <>
        {SHELVES.map((shelf) => (
          <Shelf key={shelf.id} shelf={shelf} />
        ))}
      </>,
    );

    await waitFor(() => expect(api.calls('GET /api/videos')).toHaveLength(3));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(shelvesOnScreen()).toEqual(['popular']);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
