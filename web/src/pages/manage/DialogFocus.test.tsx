import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, problem } from '../../test/fake-api';
import {
  CHANGE,
  CREATE,
  edition,
  END_SALE,
  ENDED,
  ENDED_AT,
  fakeStudio,
  LOCKED,
  LOCKED_AT,
  MY_EDITIONS,
  myEditions,
  OPEN,
  renderManage,
  rowOf,
  SOLD_OUT,
  writeAnswer,
} from './fixtures';

const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

// Where the keyboard's focus is when a dialog opens and after it closes. Radix gives it back to the button that opened
// the dialog; when the action removed that button, the page names another place, so the focus never falls to <body>.
describe('focus around the edition dialogs', () => {
  it('The_create_form_starts_in_its_first_field_and_the_focus_returns_to_new_edition', async () => {
    const api = fakeStudio([OPEN]);
    const created = edition('e-new', { price: 3, copiesTotal: 5, copiesLeft: 5 });
    api.on(CREATE, json(writeAnswer(created), 201));
    api.on(MY_EDITIONS, myEditions([created, OPEN]));
    const { user } = renderManage();
    const opener = await screen.findByTestId('new-edition');

    await user.click(opener);
    // The fields in the order they read, with nothing between them.
    expect(await screen.findByTestId('edition-format')).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId('edition-price-input')).toHaveFocus();
    await user.keyboard('3');
    await user.tab();
    expect(screen.getByTestId('edition-copies-input')).toHaveFocus();
    await user.keyboard('5');
    // Enter in a field sends the form in a browser (the Save button is the form's, by its `form` attribute). user-event
    // looks for a submit button inside the <form> only, so the test presses the button.
    await user.click(screen.getByTestId('save-edition'));

    await closed();
    expect(api.calls(CREATE)[0]?.body).toEqual({ videoId: 'v1', format: 'Digital', price: 3, copies: 5 });
    // The button that opened it is still there: the focus is back on it.
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('Escape_closes_the_form_and_the_focus_returns_to_edit', async () => {
    fakeStudio();
    const { user } = renderManage();
    const edit = within(await rowOf(OPEN.id)).getByTestId('edit-edition');

    await user.click(edit);
    expect(await screen.findByTestId('edition-price-input')).toHaveFocus();
    await user.keyboard('{Escape}');

    await closed();
    await waitFor(() => expect(edit).toHaveFocus());
  });

  it('After_the_first_edition_is_created_the_focus_is_on_new_edition', async () => {
    const api = fakeStudio([]);
    const created = edition('e-first', { price: 3, copiesTotal: 5, copiesLeft: 5 });
    api.on(CREATE, json(writeAnswer(created), 201));
    const { user } = renderManage();

    // The empty state's button, which is gone once the video has an edition.
    await user.click(await screen.findByTestId('new-edition'));
    await user.type(await screen.findByTestId('edition-price-input'), '3');
    await user.type(screen.getByTestId('edition-copies-input'), '5');
    api.on(MY_EDITIONS, myEditions([created]));
    await user.click(screen.getByTestId('save-edition'));

    await closed();
    await rowOf('e-first');
    await waitFor(() => expect(screen.getByTestId('new-edition')).toHaveFocus());
  });

  it('Cancelling_end_sale_returns_the_focus_to_end_sale', async () => {
    fakeStudio();
    const { user } = renderManage();
    const endSale = within(await rowOf(LOCKED.id)).getByTestId('end-sale');

    await user.click(endSale);
    expect(await screen.findByTestId('cancel-end-sale')).toHaveFocus();
    await user.keyboard('{Enter}');

    await closed();
    await waitFor(() => expect(endSale).toHaveFocus());
  });

  it('After_a_sale_ended_the_focus_is_on_the_edition_whose_end_sale_is_gone', async () => {
    const api = fakeStudio();
    const ended = { ...LOCKED, copiesLeft: 0, state: 'SaleEnded' as const, endedAt: ENDED_AT };
    api.on(END_SALE(LOCKED.id), json(writeAnswer(ended)));
    const { user } = renderManage();

    await user.click(within(await rowOf(LOCKED.id)).getByTestId('end-sale'));
    // What Inventory lists once the sale has ended.
    api.on(MY_EDITIONS, myEditions([OPEN, ended, SOLD_OUT, ENDED]));
    await user.click(await screen.findByTestId('confirm-end-sale'));

    await closed();
    const row = await rowOf(LOCKED.id);
    await waitFor(() => expect(row.dataset.state).toBe('Ended'));
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('After_a_refused_change_the_focus_is_on_the_edition_whose_edit_is_gone', async () => {
    const api = fakeStudio();
    api.on(
      CHANGE(OPEN.id),
      problem(409, {
        type: 'urn:newstore:problem:edition-locked',
        title: 'The price and the number of copies are fixed once a copy is reserved.',
      }),
    );
    const { user } = renderManage();

    await user.click(within(await rowOf(OPEN.id)).getByTestId('edit-edition'));
    const price = await screen.findByTestId('edition-price-input');
    await user.clear(price);
    await user.type(price, '9');
    // The list behind the dialog is read again after the refusal, and the edition is locked now.
    const locked = { ...OPEN, copiesLeft: 999, copiesHeld: 1, canChange: false, lockedAt: LOCKED_AT };
    api.on(MY_EDITIONS, myEditions([locked, LOCKED, SOLD_OUT, ENDED]));
    await user.click(screen.getByTestId('save-edition'));
    await screen.findByTestId('edition-error');
    const row = await rowOf(OPEN.id);
    await waitFor(() => expect(row.dataset.state).toBe('Locked'));
    await user.click(screen.getByTestId('cancel-edition'));

    await closed();
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('Closing_the_sold_copies_returns_the_focus_to_sold_copies', async () => {
    const api = fakeStudio();
    api.on(`GET /api/editions/${LOCKED.id}/copies`, json([{ number: 1, ownerId: 'u', assignedAt: LOCKED_AT }]));
    const { user } = renderManage();
    const show = within(await rowOf(LOCKED.id)).getByTestId('show-copies');

    await user.click(show);
    await screen.findByTestId('edition-copy');
    await user.keyboard('{Escape}');

    await closed();
    await waitFor(() => expect(show).toHaveFocus());
  });
});
