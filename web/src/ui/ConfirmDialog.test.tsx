import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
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

  it('Cancel_gives_the_focus_back_to_the_button_that_opened_it', async () => {
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>End sale</button>
          {open && <ConfirmDialog {...base} onConfirm={() => {}} onOpenChange={setOpen} />}
        </>
      );
    }
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'End sale' });

    await userEvent.click(opener);
    expect(screen.getByTestId('cancel-end-sale')).toHaveFocus();
    await userEvent.click(screen.getByTestId('cancel-end-sale'));

    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('When_the_opener_is_gone_the_focus_goes_to_the_fallback_and_not_to_the_top_of_the_page', async () => {
    function Page() {
      const [state, setState] = useState<'idle' | 'asking' | 'done'>('idle');
      return (
        <>
          {state !== 'done' && <button onClick={() => setState('asking')}>End sale</button>}
          <p tabIndex={-1} data-testid="row">
            The edition
          </p>
          {state === 'asking' && (
            <ConfirmDialog
              {...base}
              onConfirm={() => setState('done')}
              onOpenChange={() => setState('idle')}
              fallbackFocus={() => screen.getByTestId('row')}
            />
          )}
        </>
      );
    }
    render(<Page />);

    await userEvent.click(screen.getByRole('button', { name: 'End sale' }));
    // Confirming removes the button that opened the dialog, as ending a sale removes "End sale".
    await userEvent.click(screen.getByTestId('confirm-end-sale'));

    await waitFor(() => expect(screen.getByTestId('row')).toHaveFocus());
  });

  it('Opened_while_nothing_had_the_focus_it_closes_to_the_fallback', async () => {
    // A dialog can open with the focus on <body>: a script opened it, or a pointer did without focusing the button.
    function Page() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <p tabIndex={-1} data-testid="row">
            The edition
          </p>
          {open && (
            <ConfirmDialog
              {...base}
              onConfirm={() => {}}
              onOpenChange={setOpen}
              fallbackFocus={() => screen.getByTestId('row')}
            />
          )}
        </>
      );
    }
    render(<Page />);
    expect(screen.getByTestId('cancel-end-sale')).toHaveFocus();

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.getByTestId('row')).toHaveFocus());
  });
});
