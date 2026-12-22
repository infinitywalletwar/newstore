import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';

const base = {
  open: true,
  title: 'End the sale?',
  description: 'The 63 unsold copies are withdrawn. This cannot be undone.',
  confirmLabel: 'End sale',
  confirmTestId: 'confirm-end-sale',
  cancelTestId: 'cancel-end-sale',
};

describe('confirm dialog', () => {
  it('Asks_the_question_and_confirms_only_on_the_confirm_button', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(<ConfirmDialog {...base} onConfirm={onConfirm} onOpenChange={onOpenChange} />);

    const dialog = screen.getByRole('dialog', { name: 'End the sale?' });
    expect(dialog).toHaveAccessibleDescription('The 63 unsold copies are withdrawn. This cannot be undone.');
    expect(onConfirm).not.toHaveBeenCalled();

    await userEvent.click(screen.getByTestId('confirm-end-sale'));
    expect(onConfirm).toHaveBeenCalledOnce();
    // The caller closes it when the action has worked; a failure must stay on screen.
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('Cancel_and_escape_close_it_without_confirming', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(<ConfirmDialog {...base} onConfirm={onConfirm} onOpenChange={onOpenChange} />);

    await userEvent.click(screen.getByTestId('cancel-end-sale'));
    await userEvent.keyboard('{Escape}');

    expect(onOpenChange.mock.calls).toEqual([[false], [false]]);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('The_focus_starts_on_cancel_so_enter_does_not_confirm_by_accident', () => {
    render(<ConfirmDialog {...base} onConfirm={() => {}} onOpenChange={() => {}} />);

    expect(screen.getByTestId('cancel-end-sale')).toHaveFocus();
  });

  it('While_the_action_is_on_its_way_it_cannot_be_sent_twice_or_dismissed', async () => {
    const onOpenChange = vi.fn();
    render(<ConfirmDialog {...base} loading onConfirm={() => {}} onOpenChange={onOpenChange} />);

    expect(screen.getByTestId('confirm-end-sale')).toBeDisabled();
    expect(screen.getByTestId('cancel-end-sale')).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('A_failure_is_shown_inside_the_dialog_as_an_alert', () => {
    render(
      <ConfirmDialog
        {...base}
        error="Edition not found."
        errorTestId="end-sale-error"
        onConfirm={() => {}}
        onOpenChange={() => {}}
      />,
    );

    expect(screen.getByTestId('end-sale-error')).toHaveTextContent('Edition not found.');
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('end-sale-error'));
  });

  it('Closed_it_renders_nothing', () => {
    render(<ConfirmDialog {...base} open={false} onConfirm={() => {}} onOpenChange={() => {}} />);

    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
