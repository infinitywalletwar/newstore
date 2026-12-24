import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { json, problem } from '../../test/fake-api';
import {
  CREATE,
  edition,
  fakeStudio,
  MY_EDITIONS,
  myEditions,
  OPEN,
  renderManage,
  rowOf,
  writeAnswer,
} from './fixtures';

/** The edition Inventory makes from the form below: the newest, so first in its list. */
const CREATED = edition('e-new', {
  format: 'Dvd',
  price: 19.99,
  copiesTotal: 100,
  copiesLeft: 100,
  createdAt: '2026-12-22T12:00:00Z',
});

const priceInput = () => screen.getByTestId('edition-price-input');
const copiesInput = () => screen.getByTestId('edition-copies-input');

/** Opens the create dialog and fills it with a DVD edition of 100 copies at 19.99, without sending it. */
async function fillTheForm(user: UserEvent) {
  await user.click(await screen.findByTestId('new-edition'));
  await screen.findByTestId('edition-form');
  await user.selectOptions(screen.getByTestId('edition-format'), 'Dvd');
  await user.type(priceInput(), '19.99');
  await user.type(copiesInput(), '100');
}

async function retype(user: UserEvent, input: HTMLElement, value: string) {
  await user.clear(input);
  if (value !== '') {
    await user.type(input, value);
  }
}

describe('creating an edition', () => {
  it('Creating_an_edition_posts_it_and_reads_my_editions_again', async () => {
    const api = fakeStudio([OPEN]);
    api.on(CREATE, json(writeAnswer(CREATED), 201));
    const { user } = renderManage();

    await user.click(await screen.findByTestId('new-edition'));
    const format = await screen.findByTestId('edition-format');
    // The formats Inventory accepts, as a person reads them.
    expect(
      within(format)
        .getAllByRole('option')
        .map((o) => [o.getAttribute('value'), o.textContent]),
    ).toEqual([
      ['Digital', 'Digital'],
      ['Dvd', 'DVD'],
    ]);
    await user.selectOptions(format, 'Dvd');
    await user.type(priceInput(), '19.99');
    await user.type(copiesInput(), '100');
    // Inventory has the new edition from the moment it answers the POST: its list is read again at once.
    api.on(MY_EDITIONS, myEditions([CREATED, OPEN]));
    await user.click(screen.getByTestId('save-edition'));

    expect(await rowOf(CREATED.id)).toHaveAttribute('data-state', 'Open');
    expect(api.calls(CREATE).map((r) => r.body)).toEqual([{ videoId: 'v1', format: 'Dvd', price: 19.99, copies: 100 }]);
    expect(screen.queryByTestId('edition-form')).toBeNull();
    expect(await screen.findByText('Edition created')).toBeInTheDocument();
    // Inventory's order: newest first.
    expect(screen.getAllByTestId('creator-edition').map((r) => r.dataset.editionId)).toEqual([CREATED.id, OPEN.id]);
    expect(api.calls(MY_EDITIONS)).toHaveLength(2);
  });

  it('The_first_edition_is_created_from_the_empty_state', async () => {
    const api = fakeStudio([]);
    api.on(CREATE, json(writeAnswer(CREATED), 201));
    const { user } = renderManage();

    await fillTheForm(user);
    api.on(MY_EDITIONS, myEditions([CREATED]));
    await user.click(screen.getByTestId('save-edition'));

    expect(await rowOf(CREATED.id)).toHaveAttribute('data-format', 'Dvd');
    expect(screen.queryByText('Not for sale yet.')).toBeNull();
    // The one New edition moves from the empty state to the list's header.
    expect(screen.getAllByTestId('new-edition')).toHaveLength(1);
  });

  it('The_dialog_stays_busy_until_the_list_has_the_new_edition', async () => {
    const api = fakeStudio([OPEN]);
    api.on(CREATE, json(writeAnswer(CREATED), 201));
    const { user } = renderManage();
    await fillTheForm(user);

    const reread = api.hold(MY_EDITIONS);
    await user.click(screen.getByTestId('save-edition'));
    await reread.request;
    // Created, and the list is on its way: the dialog waits for it, so the row is there when the dialog closes.
    expect(screen.getByTestId('save-edition')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Edition created')).toBeNull();

    reread.respond(myEditions([CREATED, OPEN]));
    await waitFor(() => expect(screen.queryByTestId('edition-form')).toBeNull());
    expect(await rowOf(CREATED.id)).toHaveAttribute('data-state', 'Open');
  });

  it('An_edition_created_a_moment_ago_is_listed_after_a_reload', async () => {
    const api = fakeStudio([OPEN]);
    api.on(CREATE, json(writeAnswer(CREATED), 201));
    const first = renderManage();
    await fillTheForm(first.user);
    api.on(MY_EDITIONS, myEditions([CREATED, OPEN]));
    await first.user.click(screen.getByTestId('save-edition'));
    await rowOf(CREATED.id);

    // A reload: a new page with an empty cache, a moment after the create. Inventory's list has it; nothing the
    // page remembered is needed.
    first.unmount();
    renderManage();

    expect(await rowOf(CREATED.id)).toHaveAttribute('data-state', 'Open');
    expect(screen.getAllByTestId('creator-edition')).toHaveLength(2);
  });

  it('The_form_refuses_a_price_or_copies_the_service_would_refuse', async () => {
    const api = fakeStudio([OPEN]);
    const { user } = renderManage();
    await fillTheForm(user);

    const cases: [HTMLElement, string, string][] = [
      [priceInput(), '', 'Enter a price.'],
      [priceInput(), '0', 'The price must be more than 0.'],
      [priceInput(), '0.00', 'The price must be more than 0.'],
      [priceInput(), '-1', 'The price must be more than 0.'],
      [priceInput(), '4.999', 'A price has at most two decimals.'],
      [priceInput(), '100000000', 'The price can be at most 99,999,999.99.'],
      [priceInput(), 'abc', 'Enter a price such as 4.99.'],
      [copiesInput(), '', 'Enter the number of copies.'],
      [copiesInput(), '0', 'Copies must be a whole number from 1 to 10,000.'],
      [copiesInput(), '10001', 'Copies must be a whole number from 1 to 10,000.'],
      [copiesInput(), '1.5', 'Copies must be a whole number from 1 to 10,000.'],
    ];
    for (const [input, value, message] of cases) {
      await retype(user, priceInput(), '19.99');
      await retype(user, copiesInput(), '100');
      await retype(user, input, value);
      await user.click(screen.getByTestId('save-edition'));

      expect(input, `${value} gives "${message}"`).toHaveAccessibleDescription(message);
      expect(input).toBeInvalid();
    }
    // The smallest price, and the largest the column holds. An edition is never free: Payments refuses an amount of 0.
    await retype(user, priceInput(), '0.01');
    expect(priceInput()).toBeValid();
    await retype(user, priceInput(), '99999999.99');
    expect(priceInput()).toBeValid();
    expect(api.calls(CREATE)).toHaveLength(0);
  });

  it('A_validation_problem_is_shown_at_its_fields', async () => {
    const api = fakeStudio([OPEN]);
    api.on(
      CREATE,
      problem(400, {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: {
          format: ['format must be one of: Digital, Dvd.'],
          price: ['price must be greater than 0.'],
          copies: ['copies must be between 1 and 10000.'],
        },
      }),
    );
    const { user } = renderManage();
    await fillTheForm(user);
    await user.click(screen.getByTestId('save-edition'));

    await waitFor(() => expect(priceInput()).toHaveAccessibleDescription('price must be greater than 0.'));
    expect(copiesInput()).toHaveAccessibleDescription('copies must be between 1 and 10000.');
    expect(screen.getByTestId('edition-format')).toHaveAccessibleDescription('format must be one of: Digital, Dvd.');
    expect(screen.queryByTestId('edition-error')).toBeNull();

    // A field's message goes when that field changes.
    await retype(user, priceInput(), '20');
    expect(priceInput()).not.toHaveAccessibleDescription('price must be greater than 0.');
    expect(copiesInput()).toHaveAccessibleDescription('copies must be between 1 and 10000.');
  });

  it('A_refused_create_shows_the_services_title_and_keeps_the_form', async () => {
    const api = fakeStudio([OPEN]);
    api.on(
      CREATE,
      problem(409, {
        type: 'urn:newstore:problem:video-not-published',
        title: 'Publish the video before you create editions of it: a draft cannot be sold.',
      }),
    );
    const { user } = renderManage();
    await fillTheForm(user);
    await user.click(screen.getByTestId('save-edition'));

    expect(await screen.findByTestId('edition-error')).toHaveTextContent(
      'Publish the video before you create editions of it: a draft cannot be sold.',
    );
    expect(screen.getByTestId('edition-error')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('edition-format')).toHaveValue('Dvd');
    expect(priceInput()).toHaveValue('19.99');
    expect(copiesInput()).toHaveValue('100');
    expect(screen.getByTestId('save-edition')).toBeEnabled();
  });

  it('A_create_that_got_no_answer_says_try_again', async () => {
    const api = fakeStudio([OPEN]);
    api.on(
      CREATE,
      problem(503, {
        type: 'urn:newstore:problem:dependency-unavailable',
        title: 'The catalog is not reachable. Try again shortly.',
      }),
    );
    const { user } = renderManage();
    await fillTheForm(user);
    await user.click(screen.getByTestId('save-edition'));

    expect(await screen.findByTestId('edition-error')).toHaveTextContent('Could not create the edition. Try again.');
    expect(priceInput()).toHaveValue('19.99');

    // No answer at all: the network call itself failed.
    const held = api.hold(CREATE);
    await user.click(screen.getByTestId('save-edition'));
    await held.request;
    held.fail(new TypeError('Failed to fetch'));

    await waitFor(() => expect(screen.getByTestId('save-edition')).toBeEnabled());
    expect(screen.getByTestId('edition-error')).toHaveTextContent('Could not create the edition. Try again.');
    expect(api.calls(CREATE)).toHaveLength(2);
  });

  it('Create_is_busy_while_it_is_sent_and_cannot_be_sent_twice', async () => {
    const api = fakeStudio([OPEN]);
    const held = api.hold(CREATE);
    const { user } = renderManage();
    await fillTheForm(user);
    await user.click(screen.getByTestId('save-edition'));
    await held.request;

    const save = screen.getByTestId('save-edition');
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('cancel-edition')).toBeDisabled();
    // Enter in a field submits the form: still one POST.
    fireEvent.submit(screen.getByTestId('edition-form'));
    expect(api.calls(CREATE)).toHaveLength(1);

    held.respond(json(writeAnswer(CREATED), 201));
    await waitFor(() => expect(screen.queryByTestId('edition-form')).toBeNull());
    expect(api.calls(CREATE)).toHaveLength(1);
  });
});
