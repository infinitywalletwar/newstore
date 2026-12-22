import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from './SegmentedControl';

const OPTIONS = [
  { value: 'all', label: 'All', count: 7 },
  { value: 'Draft', label: 'Draft', count: 2 },
  { value: 'Published', label: 'Published', count: 0 },
];

describe('segmented control', () => {
  it('Is_a_named_group_of_radios_with_the_current_one_checked', () => {
    render(
      <SegmentedControl label="Status" options={OPTIONS} value="Draft" onValueChange={() => {}} data-testid="f" />,
    );

    const group = screen.getByRole('radiogroup', { name: 'Status' });
    expect(group).toHaveAttribute('data-testid', 'f');
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'Draft 2' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'All 7' })).not.toBeChecked();
  });

  it('Choosing_an_option_reports_its_value', async () => {
    const onValueChange = vi.fn();
    render(<SegmentedControl label="Status" options={OPTIONS} value="all" onValueChange={onValueChange} />);

    await userEvent.click(screen.getByRole('radio', { name: 'Draft 2' }));

    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('Draft');
  });

  it('Each_option_carries_its_value_and_its_count_for_a_test_to_read', () => {
    render(<SegmentedControl label="Status" options={OPTIONS} value="all" onValueChange={() => {}} />);

    const published = screen.getByRole('radio', { name: 'Published 0' }).closest('label');
    expect(published).toHaveAttribute('data-value', 'Published');
    expect(published?.querySelector('[data-count]')).toHaveTextContent('0');
  });

  it('An_option_without_a_count_shows_only_its_label', () => {
    render(
      <SegmentedControl
        label="Sort"
        options={[
          { value: 'newest', label: 'Newest' },
          { value: 'title', label: 'Title' },
        ]}
        value="newest"
        onValueChange={() => {}}
      />,
    );

    expect(screen.getByRole('radio', { name: 'Newest' })).toBeChecked();
  });
});
