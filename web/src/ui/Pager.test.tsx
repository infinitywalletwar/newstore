import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Pager, pageCountOf } from './Pager';

describe('pager', () => {
  it('Says_the_page_and_moves_one_page_at_a_time', async () => {
    const onPage = vi.fn();
    render(<Pager page={2} pageCount={3} onPage={onPage} />);

    expect(screen.getByRole('navigation', { name: 'Pages' })).toHaveTextContent('Page 2 of 3');
    await userEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPage.mock.calls).toEqual([[1], [3]]);
  });

  it('Has_no_previous_on_the_first_page_and_no_next_on_the_last', () => {
    const { rerender } = render(<Pager page={1} pageCount={2} onPage={() => {}} />);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();

    rerender(<Pager page={2} pageCount={2} onPage={() => {}} />);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('Is_not_there_for_a_single_page', () => {
    render(<Pager page={1} pageCount={1} onPage={() => {}} />);

    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('Counts_the_pages_of_a_paged_result', () => {
    expect(pageCountOf({ total: 0, pageSize: 20 })).toBe(1);
    expect(pageCountOf({ total: 20, pageSize: 20 })).toBe(1);
    expect(pageCountOf({ total: 21, pageSize: 20 })).toBe(2);
  });
});
