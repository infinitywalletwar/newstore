import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { json, problem } from '../../test/fake-api';
import { CREATE, edition, EDITION, fakeStudio, LIST, listed, OPEN, renderManage, rowOf } from './fixtures';

/** What Inventory answers to the form below. */
const CREATED = edition('e-new', { format: 'Dvd', price: 19.99, copiesTotal: 100, copiesLeft: 100 });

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
  it('Creating_an_edition_posts_it_and_lists_it_without_asking_catalog_again', async () => {
    const api = fakeStudio([OPEN]);
    api.on(CREATE, json(CREATED, 201));
    api.on(EDITION(CREATED.id), json(CREATED));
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
    await user.click(screen.getByTestId('save-edition'));

    expect(await rowOf(CREATED.id)).toHaveAttribute('data-state', 'Open');
    expect(api.calls(CREATE).map((r) => r.body)).toEqual([{ videoId: 'v1', format: 'Dvd', price: 19.99, copies: 100 }]);
    expect(screen.queryByTestId('edition-form')).toBeNull();
    expect(await screen.findByText('Edition created')).toBeInTheDocument();
    expect(screen.getAllByTestId('creator-edition').map((r) => r.dataset.editionId)).toEqual([OPEN.id, CREATED.id]);
    // Catalog's copy follows Inventory by about two seconds: asking it again now would drop the new edition.
    expect(api.calls(LIST)).toHaveLength(1);
  });

  it('The_first_edition_is_created_from_the_empty_state', async () => {
    const api = fakeStudio([]);
    api.on(CREATE, json(CREATED, 201));
    api.on(EDITION(CREATED.id), json(CREATED));
    const { user } = renderManage();

    await fillTheForm(user);
    await user.click(screen.getByTestId('save-edition'));

    expect(await rowOf(CREATED.id)).toHaveAttribute('data-format', 'Dvd');
    expect(screen.queryByText('Not for sale yet.')).toBeNull();
    // The one New edition moves from the empty state to the list's header.
    expect(screen.getAllByTestId('new-edition')).toHaveLength(1);
  });

  it('A_new_edition_stays_listed_until_catalog_has_it', async () => {
    const api = fakeStudio([OPEN]);
    api.on(CREATE, json(CREATED, 201));
    api.on(EDITION(CREATED.id), json(CREATED));
    const { user } = renderManage();
    await fillTheForm(user);
    await user.click(screen.getByTestId('save-edition'));
    await rowOf(CREATED.id);

    // A refresh before Catalog caught up: its list has no new edition yet, and the row stays.
    await user.click(screen.getByTestId('refresh-editions'));
    await waitFor(() => expect(api.calls(LIST)).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('refresh-editions')).toBeEnabled());
    expect(await rowOf(CREATED.id)).toHaveAttribute('data-state', 'Open');

    // Once Catalog lists it, it is one row, not two.
    api.on(LIST, json([OPEN, CREATED].map(listed)));
    await user.click(screen.getByTestId('refresh-editions'));
    await waitFor(() => expect(api.calls(LIST)).toHaveLength(3));
    await waitFor(() => expect(screen.getByTestId('refresh-editions')).toBeEnabled());
    expect(screen.getAllByTestId('creator-edition').map((r) => r.dataset.editionId)).toEqual([OPEN.id, CREATED.id]);
  });

  it('The_form_refuses_a_price_or_copies_the_service_would_refuse', async () => {
    const api = fakeStudio([OPEN]);
    const { user } = renderManage();
    await fillTheForm(user);

    const cases: [HTMLElement, string, string][] = [
      [priceInput(), '', 'Enter a price.'],
      [priceInput(), '-1', 'The price cannot be negative.'],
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
    // Free is allowed, and the largest price the column holds.
    await retype(user, priceInput(), '0');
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
          price: ['price must not be negative.'],
          copies: ['copies must be between 1 and 10000.'],
        },
      }),
    );
    const { user } = renderManage();
    await fillTheForm(user);
    await user.click(screen.getByTestId('save-edition'));

    await waitFor(() => expect(priceInput()).toHaveAccessibleDescription('price must not be negative.'));
    expect(copiesInput()).toHaveAccessibleDescription('copies must be between 1 and 10000.');
    expect(screen.getByTestId('edition-format')).toHaveAccessibleDescription('format must be one of: Digital, Dvd.');
    expect(screen.queryByTestId('edition-error')).toBeNull();

    // A field's message goes when that field changes.
    await retype(user, priceInput(), '20');
    expect(priceInput()).not.toHaveAccessibleDescription('price must not be negative.');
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
    api.on(EDITION(CREATED.id), json(CREATED));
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

    held.respond(json(CREATED, 201));
    await waitFor(() => expect(screen.queryByTestId('edition-form')).toBeNull());
    expect(api.calls(CREATE)).toHaveLength(1);
  });
});
