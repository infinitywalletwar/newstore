import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { json, problem } from '../../test/fake-api';
import { fakeStudio, MY_VIDEO, myVideo, PATCH_VIDEO, renderManage, UPLOADS } from './fixtures';

const titleInput = () => screen.getByTestId('edit-video-title');
const descriptionInput = () => screen.getByTestId('edit-video-description');

async function openTheForm(user: UserEvent) {
  await user.click(await screen.findByTestId('edit-video'));
  return screen.findByRole('dialog', { name: 'Edit the video' });
}

async function retype(user: UserEvent, input: HTMLElement, value: string) {
  await user.clear(input);
  if (value !== '') {
    await user.type(input, value);
  }
}

describe('editing a video', () => {
  it('Editing_a_video_sends_only_what_changed_and_shows_the_new_text', async () => {
    const api = fakeStudio([]);
    const { user } = renderManage();
    await openTheForm(user);
    expect(titleInput()).toHaveValue('Bread Proofing on the Night Shift');
    expect(descriptionInput()).toHaveValue('Dough that rises while the bakery sleeps.');

    const saved = myVideo({ title: 'Bread at Night' });
    api.on(PATCH_VIDEO(), json(saved));
    await retype(user, titleInput(), '  Bread at Night ');
    await user.click(screen.getByTestId('save-video'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(PATCH_VIDEO()).map((r) => r.body)).toEqual([{ title: 'Bread at Night' }]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Bread at Night');
    expect(await screen.findByText('Video saved')).toBeInTheDocument();
    // Catalog's answer is the video as it is now: the page shows it without reading it again.
    expect(api.calls(MY_VIDEO())).toHaveLength(1);
  });

  it('The_edit_form_has_the_limits_of_creating_a_video', async () => {
    fakeStudio([]);
    const { user } = renderManage();
    await openTheForm(user);

    // Catalog's rules for create and change alike (Video.TitleMaxLength, Video.DescriptionMaxLength).
    expect(titleInput()).toHaveAttribute('maxlength', '120');
    expect(descriptionInput()).toHaveAttribute('maxlength', '5000');
    const save = screen.getByTestId('save-video');
    expect(save).toBeDisabled();
    await retype(user, titleInput(), '   ');
    expect(save).toBeDisabled();
    // Said at the field, as soon as the title is blank: a disabled Save alone does not say why.
    expect(titleInput()).toHaveAccessibleDescription('A video needs a title.');
    expect(titleInput()).toBeInvalid();
    await retype(user, titleInput(), 'Bread Proofing on the Night Shift');
    expect(titleInput()).toHaveAccessibleDescription('1 to 120 characters.');
    expect(save).toBeDisabled();
    await retype(user, descriptionInput(), '');
    expect(save).toBeEnabled();
  });

  it('A_description_with_spaces_around_it_opens_with_nothing_to_save', async () => {
    // Catalog stores a description as it was sent; another client may have sent spaces or a line break around it.
    const stored = '  Dough that rises while the bakery sleeps.\n';
    const api = fakeStudio([], myVideo({ description: stored }));
    api.on(PATCH_VIDEO(), json(myVideo({ title: 'Bread at Night', description: stored })));
    const { user } = renderManage();
    await openTheForm(user);

    expect(descriptionInput()).toHaveValue(stored);
    expect(screen.getByTestId('save-video')).toBeDisabled();
    // Spaces added around the same text change nothing that would be sent.
    await user.type(descriptionInput(), '  ');
    expect(screen.getByTestId('save-video')).toBeDisabled();

    await retype(user, titleInput(), 'Bread at Night');
    await user.click(screen.getByTestId('save-video'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // A title-only save leaves the stored description as it is.
    expect(api.calls(PATCH_VIDEO()).map((r) => r.body)).toEqual([{ title: 'Bread at Night' }]);
  });

  it('Clearing_the_description_sends_an_empty_one', async () => {
    const api = fakeStudio([]);
    api.on(PATCH_VIDEO(), json(myVideo({ description: '' })));
    const { user } = renderManage();
    await openTheForm(user);

    await retype(user, descriptionInput(), '');
    await user.click(screen.getByTestId('save-video'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(PATCH_VIDEO()).map((r) => r.body)).toEqual([{ description: '' }]);
    expect(screen.queryByTestId('manage-description')).toBeNull();
  });

  it('A_validation_problem_is_shown_at_its_fields', async () => {
    const api = fakeStudio([]);
    api.on(
      PATCH_VIDEO(),
      problem(400, {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: {
          title: ['title must be 1 to 120 characters.'],
          description: ['description must be at most 5000 characters.'],
        },
      }),
    );
    const { user } = renderManage();
    await openTheForm(user);
    await retype(user, titleInput(), 'New');
    await user.click(screen.getByTestId('save-video'));

    await waitFor(() => expect(titleInput()).toHaveAccessibleDescription('title must be 1 to 120 characters.'));
    expect(descriptionInput()).toHaveAccessibleDescription('description must be at most 5000 characters.');
    expect(titleInput()).toBeInvalid();
    expect(screen.queryByTestId('edit-video-error')).toBeNull();

    // A field's message goes when that field changes.
    await user.type(titleInput(), 'er');
    expect(titleInput()).not.toHaveAccessibleDescription('title must be 1 to 120 characters.');
    expect(descriptionInput()).toHaveAccessibleDescription('description must be at most 5000 characters.');
  });

  it('A_refused_edit_shows_the_services_title_and_keeps_the_form', async () => {
    const api = fakeStudio([]);
    api.on(
      PATCH_VIDEO(),
      problem(403, { type: 'urn:newstore:problem:not-your-video', title: 'This video belongs to another creator.' }),
    );
    const { user } = renderManage();
    await openTheForm(user);
    await retype(user, titleInput(), 'Mine now');
    await user.click(screen.getByTestId('save-video'));

    const error = await screen.findByTestId('edit-video-error');
    expect(error).toHaveTextContent('This video belongs to another creator.');
    expect(error).toHaveAttribute('role', 'alert');
    expect(titleInput()).toHaveValue('Mine now');

    // A 5xx or no answer: the page's own sentence, never a raw status.
    api.on(PATCH_VIDEO(), problem(503, { title: 'Service Unavailable' }));
    await user.click(screen.getByTestId('save-video'));
    await waitFor(() =>
      expect(screen.getByTestId('edit-video-error')).toHaveTextContent('Could not save the video. Try again.'),
    );
  });

  it('A_401_shows_no_message_of_its_own', async () => {
    const api = fakeStudio([]);
    api.on(PATCH_VIDEO(), problem(401, { title: 'Unauthorized' }));
    const { user } = renderManage();
    await openTheForm(user);
    await retype(user, titleInput(), 'New');
    await user.click(screen.getByTestId('save-video'));

    await waitFor(() => expect(screen.getByTestId('save-video')).toBeEnabled());
    expect(screen.queryByTestId('edit-video-error')).toBeNull();
    expect(screen.queryByText('Unauthorized')).toBeNull();
  });

  it('Save_is_busy_while_the_edit_is_sent', async () => {
    const api = fakeStudio([]);
    const held = api.hold(PATCH_VIDEO());
    const { user } = renderManage();
    await openTheForm(user);
    await retype(user, titleInput(), 'New');
    await user.click(screen.getByTestId('save-video'));
    await held.request;

    expect(screen.getByTestId('save-video')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('cancel-edit-video')).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    held.respond(json(myVideo({ title: 'New' })));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('A_published_video_says_once_that_its_public_page_can_show_the_old_text_for_a_minute', async () => {
    const api = fakeStudio([]);
    api.on(PATCH_VIDEO(), json(myVideo({ title: 'New' })));
    const { user } = renderManage();
    const dialog = await openTheForm(user);

    expect(dialog).toHaveAccessibleDescription(
      'Your studio shows the change at once. The public page can show the old text for up to a minute.',
    );
    await retype(user, titleInput(), 'New');
    await user.click(screen.getByTestId('save-video'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Said once, before the save: the toast does not repeat it.
    expect(screen.queryByText(/up to a minute/)).toBeNull();
  });

  it('A_draft_can_be_edited_and_has_no_public_page_to_warn_about', async () => {
    const api = fakeStudio([], myVideo({ status: 'Draft', publishedAt: null }));
    api.on(UPLOADS, json([]));
    const { user } = renderManage();
    const dialog = await openTheForm(user);

    expect(within(dialog).queryByText(/up to a minute/)).toBeNull();
    expect(dialog).toHaveAccessibleDescription('Only you see a draft until it is published.');
  });

  it('The_form_starts_in_the_title_and_escape_returns_the_focus_to_edit', async () => {
    fakeStudio([]);
    const { user } = renderManage();
    const edit = await screen.findByTestId('edit-video');

    await user.click(edit);
    expect(await screen.findByTestId('edit-video-title')).toHaveFocus();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(edit).toHaveFocus());
  });
});
