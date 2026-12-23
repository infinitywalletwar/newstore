import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  describe('scrolling sideways', () => {
    afterEach(() => vi.restoreAllMocks());

    /** jsdom lays nothing out: each pill is 100 px wide, side by side, and the group shows 250 px of them. */
    function layOut() {
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100);
      vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
        return OPTIONS.findIndex((option) => option.value === this.dataset.value) * 100;
      });
      vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(250);
    }

    it('By_default_the_pills_wrap', () => {
      render(<SegmentedControl label="Status" options={OPTIONS} value="all" onValueChange={() => {}} />);

      const group = screen.getByRole('radiogroup', { name: 'Status' });
      expect(group).toHaveClass('flex-wrap');
      expect(group).not.toHaveClass('overflow-x-auto');
    });

    it('A_scrolling_control_keeps_one_line_and_the_keyboard_order', () => {
      render(
        <SegmentedControl label="Status" options={OPTIONS} value="all" onValueChange={() => {}} overflow="scroll" />,
      );

      const group = screen.getByRole('radiogroup', { name: 'Status' });
      expect(group).toHaveClass('flex-nowrap', 'overflow-x-auto');
      expect(group).not.toHaveClass('flex-wrap');
      // The same native radios in the same order: Tab stops once, the arrow keys go through them as before.
      expect(
        within(group)
          .getAllByRole('radio')
          .map((radio) => (radio as HTMLInputElement).value),
      ).toEqual(['all', 'Draft', 'Published']);
    });

    it('The_chosen_pill_is_scrolled_into_view', () => {
      layOut();
      const pills = (value: string) => (
        <SegmentedControl label="Status" options={OPTIONS} value={value} onValueChange={() => {}} overflow="scroll" />
      );
      const { rerender } = render(pills('Draft'));
      const group = screen.getByRole('radiogroup', { name: 'Status' });

      // Draft, at 100 to 200, is within the first 250 px: nothing moves.
      expect(group.scrollLeft).toBe(0);
      // Published, at 200 to 300, ends past what is shown: it is brought to the middle.
      rerender(pills('Published'));
      expect(group.scrollLeft).toBe(125);
      // Draft starts before what is shown now (125 to 375).
      rerender(pills('Draft'));
      expect(group.scrollLeft).toBe(25);
    });
  });
});
