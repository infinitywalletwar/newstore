import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { VIDEO_CATEGORIES } from '../../api/models';
import { renderPage } from '../../test/render';
import { CategoryChips } from './CategoryChips';

describe('category chips', () => {
  it('The_chips_are_all_then_the_ten_categories_and_keep_the_search', () => {
    renderPage(<CategoryChips />, { route: '/?q=dawn&category=Music&page=3' });

    const chips = screen.getAllByTestId('category-chip');
    expect(chips.map((chip) => chip.textContent)).toEqual(['All', ...VIDEO_CATEGORIES]);
    // `data-category` is what Catalog is asked for: nothing for All.
    expect(chips.map((chip) => chip.dataset.category)).toEqual(['', ...VIDEO_CATEGORIES]);
    // Each chip is a link to its own address: the search stays, the page goes.
    expect(chips[0]).toHaveAttribute('href', '/?q=dawn');
    expect(chips[2]).toHaveAttribute('href', '/?q=dawn&category=Film+and+animation');
    expect(screen.getByRole('link', { current: true })).toHaveTextContent('Music');
  });

  it('An_unknown_category_in_the_address_is_all', () => {
    renderPage(<CategoryChips />, { route: '/?category=Knitting' });

    expect(screen.getByRole('link', { current: true })).toHaveTextContent('All');
  });
});
