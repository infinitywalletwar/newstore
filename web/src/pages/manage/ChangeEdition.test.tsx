import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MyEdition } from '../../api/models';
import { json, problem } from '../../test/fake-api';
import { formatDateTime } from '../../ui/format';
import {
  CHANGE,
  COPIES,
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

const priceInput = () => screen.getByTestId('edition-price-input');
const copiesInput = () => screen.getByTestId('edition-copies-input');

async function retype(user: UserEvent, input: HTMLElement, value: string) {
  await user.clear(input);
  await user.type(input, value);
}

/** Clicks one of a row's buttons. */
async function clickIn(user: UserEvent, edition: MyEdition, testId: string) {
  await user.click(within(await rowOf(edition.id)).getByTestId(testId));
}

const stateOf = async (edition: MyEdition) => (await rowOf(edition.id)).dataset.state;

/** Inventory's list with `changed` in place of the edition of the same id. */
const listWith = (changed: MyEdition) =>
  myEditions([OPEN, LOCKED, SOLD_OUT, ENDED].map((e) => (e.id === changed.id ? changed : e)));

/** The open edition after a buyer reserved a copy of it: still on sale, no longer changeable. */
const OPEN_LOCKED: MyEdition = { ...OPEN, copiesLeft: 999, copiesHeld: 1, canChange: false, lockedAt: LOCKED_AT };

describe('changing an edition', () => {
  it('Editing_sends_only_what_changed', async () => {
    const api = fakeStudio();
    const { user } = renderManage();

    await clickIn(user, OPEN, 'edit-edition');
    expect(await screen.findByRole('dialog', { name: 'Change the Digital edition' })).toBeInTheDocument();
    // The format is fixed once the edition exists.
    expect(screen.queryByTestId('edition-format')).toBeNull();
    expect(priceInput()).toHaveValue('4.99');
    expect(copiesInput()).toHaveValue('1000');

    const repriced = { ...OPEN, price: 5.5 };
    api.on(CHANGE(OPEN.id), json(writeAnswer(repriced)));
    api.on(MY_EDITIONS, listWith(repriced));
    await retype(user, priceInput(), '5.5');
    await user.click(screen.getByTestId('save-edition'));

    await waitFor(() => expect(screen.queryByTestId('edition-form')).toBeNull());
    expect(await screen.findByText('Edition saved')).toBeInTheDocument();
    expect(within(await rowOf(OPEN.id)).getByTestId('edition-price')).toHaveTextContent('5.50');

    const resized = { ...repriced, copiesTotal: 500, copiesLeft: 500 };
    api.on(CHANGE(OPEN.id), json(writeAnswer(resized)));
    api.on(MY_EDITIONS, listWith(resized));
    await clickIn(user, OPEN, 'edit-edition');
    expect(await screen.findByTestId('edition-price-input')).toHaveValue('5.50');
    await retype(user, copiesInput(), '500');
    await user.click(screen.getByTestId('save-edition'));

    await waitFor(() => expect(screen.queryByTestId('edition-form')).toBeNull());
    expect(api.calls(CHANGE(OPEN.id)).map((r) => r.body)).toEqual([{ price: 5.5 }, { copies: 500 }]);
    expect(within(await rowOf(OPEN.id)).getByTestId('edition-left')).toHaveTextContent('Left500of 500');
  });

  it('Save_is_disabled_until_something_changed', async () => {
    fakeStudio();
    const { user } = renderManage();
    await clickIn(user, OPEN, 'edit-edition');

    const save = await screen.findByTestId('save-edition');
    expect(save).toBeDisabled();
    await retype(user, priceInput(), '6');
    expect(save).toBeEnabled();
    // Back to what it was: nothing to send.
    await retype(user, priceInput(), '4.99');
    expect(save).toBeDisabled();
    await retype(user, copiesInput(), '999');
    expect(save).toBeEnabled();
    await retype(user, copiesInput(), '1000');
    expect(save).toBeDisabled();
  });

  it('A_price_of_0_is_refused_before_sending_and_inventorys_refusal_shows_at_the_price', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await clickIn(user, OPEN, 'edit-edition');

    // An edition is never free: Payments refuses an amount of 0, so nobody could pay for it.
    await retype(user, await screen.findByTestId('edition-price-input'), '0');
    await user.click(screen.getByTestId('save-edition'));
    expect(priceInput()).toHaveAccessibleDescription('The price must be more than 0.');
    expect(priceInput()).toBeInvalid();
    expect(api.calls(CHANGE(OPEN.id))).toHaveLength(0);

    // When Inventory refuses a price anyway, its words show at the same field, and nowhere else.
    api.on(
      CHANGE(OPEN.id),
      problem(400, {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: { price: ['price must be greater than 0.'] },
      }),
    );
    await retype(user, priceInput(), '0.01');
    await user.click(screen.getByTestId('save-edition'));

    await waitFor(() => expect(priceInput()).toHaveAccessibleDescription('price must be greater than 0.'));
    expect(api.calls(CHANGE(OPEN.id)).map((r) => r.body)).toEqual([{ price: 0.01 }]);
    expect(screen.queryByTestId('edition-error')).toBeNull();
  });

  it('An_edit_refused_because_a_copy_was_reserved_says_so_and_the_row_turns_locked', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await clickIn(user, OPEN, 'edit-edition');
    await retype(user, await screen.findByTestId('edition-price-input'), '6');

    api.on(
      CHANGE(OPEN.id),
      problem(409, {
        type: 'urn:newstore:problem:edition-locked',
        title: 'The price and the number of copies are fixed once a copy is reserved.',
      }),
    );
    api.on(MY_EDITIONS, listWith(OPEN_LOCKED));
    await user.click(screen.getByTestId('save-edition'));

    expect(await screen.findByTestId('edition-error')).toHaveTextContent(
      'The price and the number of copies are fixed once a copy is reserved.',
    );
    expect(priceInput()).toBeDisabled();
    expect(copiesInput()).toBeDisabled();
    expect(screen.queryByTestId('save-edition')).toBeNull();
    expect(screen.getByTestId('cancel-edition')).toHaveTextContent('Close');
    await waitFor(async () => expect(await stateOf(OPEN)).toBe('Locked'));
    // The list is read again after the refusal, so the row shows the edition as it is now.
    expect(api.calls(MY_EDITIONS)).toHaveLength(2);

    await user.click(screen.getByTestId('cancel-edition'));
    await waitFor(() => expect(screen.queryByTestId('edition-form')).toBeNull());
    const row = within(await rowOf(OPEN.id));
    expect(row.queryByTestId('edit-edition')).toBeNull();
    expect(row.getByTestId('edition-locked-note')).toBeInTheDocument();
  });

  it('An_edit_refused_because_the_sale_ended_turns_the_row_ended', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await clickIn(user, OPEN, 'edit-edition');
    await retype(user, await screen.findByTestId('edition-copies-input'), '10');

    api.on(
      CHANGE(OPEN.id),
      problem(409, { type: 'urn:newstore:problem:sale-ended', title: "This edition's sale has ended." }),
    );
    api.on(MY_EDITIONS, listWith({ ...OPEN, copiesLeft: 0, state: 'SaleEnded', canChange: false, endedAt: ENDED_AT }));
    await user.click(screen.getByTestId('save-edition'));

    expect(await screen.findByTestId('edition-error')).toHaveTextContent("This edition's sale has ended.");
    expect(copiesInput()).toBeDisabled();
    expect(screen.queryByTestId('save-edition')).toBeNull();
    await waitFor(async () => expect(await stateOf(OPEN)).toBe('Ended'));
  });

  it('A_write_refused_with_a_401_shows_no_message_of_its_own', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await clickIn(user, OPEN, 'edit-edition');
    await retype(user, await screen.findByTestId('edition-price-input'), '6');

    api.on(CHANGE(OPEN.id), problem(401, { title: 'Unauthorized' }));
    await user.click(screen.getByTestId('save-edition'));

    await waitFor(() => expect(screen.getByTestId('save-edition')).toBeEnabled());
    expect(screen.queryByTestId('edition-error')).toBeNull();
    expect(screen.queryByText('Unauthorized')).toBeNull();
  });
});

describe('ending a sale', () => {
  it('Ending_a_sale_asks_first_and_cancel_ends_nothing', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await clickIn(user, LOCKED, 'end-sale');

    const dialog = await screen.findByRole('dialog', { name: 'End the sale of the DVD edition?' });
    expect(dialog).toHaveAccessibleDescription(
      'Its 60 unsold copies are withdrawn, and the sale cannot be reopened. Buyers who are already paying keep their copy.',
    );
    expect(screen.getByTestId('cancel-end-sale')).toHaveFocus();

    await user.click(screen.getByTestId('cancel-end-sale'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(END_SALE(LOCKED.id))).toHaveLength(0);
    expect(await stateOf(LOCKED)).toBe('Locked');
  });

  it('Confirming_ends_the_sale_and_the_row_turns_ended', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await clickIn(user, LOCKED, 'end-sale');

    const held = api.hold(END_SALE(LOCKED.id));
    await user.click(await screen.findByTestId('confirm-end-sale'));
    await held.request;
    expect(screen.getByTestId('confirm-end-sale')).toHaveAttribute('aria-busy', 'true');
    const ended: MyEdition = { ...LOCKED, copiesLeft: 0, state: 'SaleEnded', endedAt: ENDED_AT };
    api.on(MY_EDITIONS, listWith(ended));
    held.respond(json(writeAnswer(ended)));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The toast; "Sale ended" is also the row's chip now.
    expect(await screen.findByText('The DVD edition is no longer on sale.')).toBeInTheDocument();
    expect(await stateOf(LOCKED)).toBe('Ended');
    const row = within(await rowOf(LOCKED.id));
    expect(row.queryByTestId('end-sale')).toBeNull();
    // The three buyers who were paying keep their reservations: Inventory still counts them as held.
    expect(row.getByTestId('edition-held')).toHaveTextContent('Held3');
    expect(api.calls(END_SALE(LOCKED.id))).toHaveLength(1);
  });

  it('A_failed_end_stays_in_the_dialog_with_its_message', async () => {
    const api = fakeStudio();
    const { user } = renderManage();
    await clickIn(user, LOCKED, 'end-sale');

    api.on(END_SALE(LOCKED.id), problem(503));
    await user.click(await screen.findByTestId('confirm-end-sale'));
    expect(await screen.findByTestId('end-sale-error')).toHaveTextContent('Could not end the sale. Try again.');
    expect(screen.getByRole('dialog', { name: 'End the sale of the DVD edition?' })).toBeInTheDocument();

    api.on(
      END_SALE(LOCKED.id),
      problem(403, {
        type: 'urn:newstore:problem:not-your-edition',
        title: 'This edition belongs to another creator.',
      }),
    );
    await user.click(screen.getByTestId('confirm-end-sale'));
    await waitFor(() =>
      expect(screen.getByTestId('end-sale-error')).toHaveTextContent('This edition belongs to another creator.'),
    );
    expect(await stateOf(LOCKED)).toBe('Locked');
  });
});

describe('the sold copies', () => {
  it('Sold_copies_are_read_when_asked_and_listed_by_number', async () => {
    const api = fakeStudio();
    const sold = [1, 2, 3].map((number) => ({
      number,
      ownerId: `buyer-${number}-0000`,
      assignedAt: `2026-12-2${number}T12:00:00Z`,
    }));
    api.on(COPIES(LOCKED.id), json(sold));
    const { user } = renderManage();
    await rowOf(LOCKED.id);
    expect(api.calls(COPIES(LOCKED.id))).toHaveLength(0);

    await clickIn(user, LOCKED, 'show-copies');

    const copies = await screen.findAllByTestId('edition-copy');
    expect(copies.map((c) => c.textContent)).toEqual(sold.map((c) => `#${c.number}${formatDateTime(c.assignedAt)}`));
    expect(screen.getByRole('dialog')).not.toHaveTextContent('buyer-');
    expect(api.calls(COPIES(LOCKED.id))).toHaveLength(1);
    expect(api.calls(COPIES(ENDED.id))).toHaveLength(0);
  });

  it('Sold_copies_that_did_not_load_say_so', async () => {
    const api = fakeStudio();
    api.on(COPIES(LOCKED.id), problem(503));
    const { user } = renderManage();
    await clickIn(user, LOCKED, 'show-copies');

    const failed = await screen.findByTestId('copies-error');
    expect(failed).toHaveTextContent('Could not load the sold copies.');
    expect(failed).toHaveAttribute('role', 'alert');
    expect(screen.queryByTestId('edition-copy')).toBeNull();

    api.on(COPIES(LOCKED.id), json([{ number: 1, ownerId: 'b', assignedAt: '2026-12-21T12:00:00Z' }]));
    await user.click(within(failed).getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByTestId('edition-copy')).toHaveLength(1);
  });
});
