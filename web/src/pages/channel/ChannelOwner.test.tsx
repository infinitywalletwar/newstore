import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ChannelPage as ChannelAnswer, MyChannel } from '../../api/models';
import { session } from '../../auth/session';
import { fakeApi, json, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { ChannelPage } from './ChannelPage';

const BAKERY = 'GET /api/channels/bakery';
const MY_CHANNEL = 'GET /api/me/channel';
const PATCH_CHANNEL = 'PATCH /api/me/channel';
const ann = { isAuthenticated: true, sub: 'u1', name: 'Ann Lee', logoutUrl: '/auth/logout?sid=1' };

const page = (over: Partial<ChannelAnswer> = {}): ChannelAnswer => ({
  id: 'c1',
  name: 'Bakery',
  slug: 'bakery',
  description: 'Bread that takes all night.',
  subscribers: 0,
  videos: { items: [], page: 1, pageSize: 20, total: 0 },
  ...over,
});
const mine = (over: Partial<MyChannel> = {}): MyChannel => ({
  id: 'c1',
  name: 'Bakery',
  slug: 'bakery',
  description: 'Bread that takes all night.',
  createdAt: '2026-11-01T09:00:00Z',
  ...over,
});

/** The channel page of `bakery`, for a visitor signed in as Ann (or signed out), whose channel is `myChannel`. */
async function open({ signedIn = true, myChannel = json(mine()) }: { signedIn?: boolean; myChannel?: Response } = {}) {
  const api = fakeApi();
  api.on('GET /auth/user', json(signedIn ? ann : { isAuthenticated: false }));
  api.on(BAKERY, json(page()));
  api.on(MY_CHANNEL, myChannel);
  await session.load();
  return { api, ...renderPage(<ChannelPage />, { path: '/channels/:slug', route: '/channels/bakery' }) };
}

const nameInput = () => screen.getByTestId('edit-channel-name');
const descriptionInput = () => screen.getByTestId('edit-channel-description');

async function openTheForm(user: UserEvent) {
  await user.click(await screen.findByTestId('edit-channel'));
  return screen.findByRole('dialog', { name: 'Edit your channel' });
}

async function retype(user: UserEvent, input: HTMLElement, value: string) {
  await user.clear(input);
  if (value !== '') {
    await user.type(input, value);
  }
}

describe('a channel and its owner', () => {
  it('A_channels_owner_is_told_it_is_theirs_and_offered_edit_channel', async () => {
    await open();

    expect(await screen.findByTestId('channel-owner')).toHaveTextContent('Your channel');
    expect(screen.getByTestId('edit-channel')).toHaveTextContent('Edit channel');
  });

  it('Someone_elses_channel_has_no_edit', async () => {
    const { api } = await open({ myChannel: json(mine({ id: 'c2', name: 'Pottery', slug: 'pottery' })) });

    await screen.findByTestId('channel-title');
    await waitFor(() => expect(api.calls(MY_CHANNEL)).toHaveLength(1));
    expect(screen.queryByTestId('channel-owner')).toBeNull();
    expect(screen.queryByTestId('edit-channel')).toBeNull();
  });

  it('A_user_without_a_channel_has_no_edit', async () => {
    const { api } = await open({
      myChannel: problem(404, { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' }),
    });

    await screen.findByTestId('channel-title');
    await waitFor(() => expect(api.calls(MY_CHANNEL)).toHaveLength(1));
    expect(screen.queryByTestId('edit-channel')).toBeNull();
    // Nothing went wrong for this visitor: the page says nothing about it.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('A_signed_out_visitor_does_not_ask_whose_channel_it_is', async () => {
    const { api } = await open({ signedIn: false });

    await screen.findByTestId('channel-title');
    expect(api.calls(MY_CHANNEL)).toHaveLength(0);
    expect(screen.queryByTestId('edit-channel')).toBeNull();
  });

  it('The_owner_sees_their_own_text_when_the_channels_cached_page_is_older', async () => {
    // Catalog's public page can be up to a minute old (ADR 0009); `GET /api/me/channel` is read from its database.
    const fake = fakeApi();
    fake.on('GET /auth/user', json(ann));
    fake.on(BAKERY, json(page({ name: 'Old Bakery', description: 'Old words.' })));
    fake.on(MY_CHANNEL, json(mine({ name: 'Night Bakery', description: 'New words.' })));
    await session.load();
    // The description is the About tab's.
    renderPage(<ChannelPage />, { path: '/channels/:slug', route: '/channels/bakery?tab=about' });

    await waitFor(() => expect(screen.getByTestId('channel-title')).toHaveTextContent('Night Bakery'));
    expect(screen.getByTestId('channel-about')).toHaveTextContent('New words.');
  });

  it('Editing_the_channel_sends_only_what_changed_and_the_header_shows_it_at_once', async () => {
    const { api, user } = await open();
    await openTheForm(user);
    expect(nameInput()).toHaveValue('Bakery');
    expect(descriptionInput()).toHaveValue('Bread that takes all night.');

    api.on(PATCH_CHANNEL, json(mine({ name: 'Night Bakery' })));
    await retype(user, nameInput(), '  Night Bakery ');
    await user.click(screen.getByTestId('save-channel'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(PATCH_CHANNEL).map((r) => r.body)).toEqual([{ name: 'Night Bakery' }]);
    // The public page still answers the old name here, as a cached copy would: the owner sees Catalog's answer.
    expect(screen.getByTestId('channel-title')).toHaveTextContent('Night Bakery');
    expect(await screen.findByText('Channel saved')).toBeInTheDocument();
  });

  it('A_description_with_spaces_around_it_opens_with_nothing_to_save', async () => {
    // Catalog stores a description as it was sent; another client may have sent spaces or a line break around it.
    const stored = '  Bread that takes all night.\n';
    const { api, user } = await open({ myChannel: json(mine({ description: stored })) });
    api.on(PATCH_CHANNEL, json(mine({ name: 'Night Bakery', description: stored })));
    await openTheForm(user);

    expect(descriptionInput()).toHaveValue(stored);
    expect(screen.getByTestId('save-channel')).toBeDisabled();
    await user.type(descriptionInput(), '  ');
    expect(screen.getByTestId('save-channel')).toBeDisabled();

    await retype(user, nameInput(), 'Night Bakery');
    await user.click(screen.getByTestId('save-channel'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(PATCH_CHANNEL).map((r) => r.body)).toEqual([{ name: 'Night Bakery' }]);
  });

  it('The_edit_form_has_catalogs_limits', async () => {
    const { user } = await open();
    await openTheForm(user);

    // ChannelEndpoints.Validate: a name of 1 to 80 characters once trimmed, a description of at most 1000.
    expect(nameInput()).toHaveAttribute('maxlength', '80');
    expect(descriptionInput()).toHaveAttribute('maxlength', '1000');
    const save = screen.getByTestId('save-channel');
    expect(save).toBeDisabled();
    await retype(user, nameInput(), '  ');
    expect(save).toBeDisabled();
    expect(nameInput()).toHaveAccessibleDescription('A channel needs a name.');
    await retype(user, nameInput(), 'Bakery');
    await retype(user, descriptionInput(), '');
    expect(save).toBeEnabled();
  });

  it('A_validation_problem_is_shown_at_its_fields', async () => {
    const { api, user } = await open();
    api.on(
      PATCH_CHANNEL,
      problem(400, {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: {
          name: ['name must be 1 to 80 characters.'],
          description: ['description must be at most 1000 characters.'],
        },
      }),
    );
    await openTheForm(user);
    await retype(user, nameInput(), 'New');
    await user.click(screen.getByTestId('save-channel'));

    await waitFor(() => expect(nameInput()).toHaveAccessibleDescription('name must be 1 to 80 characters.'));
    expect(descriptionInput()).toHaveAccessibleDescription('description must be at most 1000 characters.');
    expect(screen.queryByTestId('edit-channel-error')).toBeNull();
  });

  it('A_refused_edit_shows_the_services_title_and_keeps_the_form', async () => {
    const { api, user } = await open();
    api.on(PATCH_CHANNEL, problem(404, { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' }));
    await openTheForm(user);
    await retype(user, nameInput(), 'New');
    await user.click(screen.getByTestId('save-channel'));

    const error = await screen.findByTestId('edit-channel-error');
    expect(error).toHaveTextContent('You have no channel.');
    expect(error).toHaveAttribute('role', 'alert');
    expect(nameInput()).toHaveValue('New');

    api.on(PATCH_CHANNEL, problem(503, { title: 'Service Unavailable' }));
    await user.click(screen.getByTestId('save-channel'));
    await waitFor(() =>
      expect(screen.getByTestId('edit-channel-error')).toHaveTextContent('Could not save the channel. Try again.'),
    );
  });

  it('Save_is_busy_while_the_edit_is_sent_and_a_401_says_nothing_of_its_own', async () => {
    const { api, user } = await open();
    const held = api.hold(PATCH_CHANNEL);
    await openTheForm(user);
    await retype(user, nameInput(), 'New');
    await user.click(screen.getByTestId('save-channel'));
    await held.request;

    expect(screen.getByTestId('save-channel')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('cancel-edit-channel')).toBeDisabled();
    held.respond(problem(401, { title: 'Unauthorized' }));

    await waitFor(() => expect(screen.getByTestId('save-channel')).toBeEnabled());
    expect(screen.queryByTestId('edit-channel-error')).toBeNull();
  });

  it('The_dialog_says_once_that_visitors_can_see_the_old_text_for_a_minute', async () => {
    const { user } = await open();
    const dialog = await openTheForm(user);

    expect(dialog).toHaveAccessibleDescription(
      'Your channel’s header shows the change at once. Elsewhere, and for visitors, the old name and description can show for up to a minute.',
    );
  });

  it('The_form_starts_in_the_name_and_escape_returns_the_focus_to_edit_channel', async () => {
    const { user } = await open();
    const edit = await screen.findByTestId('edit-channel');

    await user.click(edit);
    expect(await screen.findByTestId('edit-channel-name')).toHaveFocus();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(edit).toHaveFocus());
  });
});
