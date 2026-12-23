import { defaultScheduler, notifyManager } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MyVideo } from '../../api/models';
import { fakeApi, json, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { StudioPage } from './StudioPage';

const VIDEOS = 'GET /api/me/videos';
const UPLOADS = 'GET /api/me/uploads';
const CREATE = 'POST /api/videos';
const OPEN = 'POST /api/channels';

/** Catalog's answer to a creator who has no channel yet (VideoEndpoints.cs). */
const noChannel = () =>
  problem(409, { type: 'urn:newstore:problem:no-channel', title: 'Open a channel before you add a video.' });

const myVideo = (over: Partial<MyVideo> = {}): MyVideo => ({
  id: 'v1',
  title: 'First bowl',
  status: 'Draft',
  createdAt: '2026-01-01T00:00:00Z',
  publishedAt: null,
  thumbnailUrl: null,
  ...over,
});

/** As in StudioPage.test.tsx: plain fake timers, every move of the clock inside `act`, the actions as `fireEvent`s. */
const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));

/** A new account: no videos, and Catalog refuses the first video with `no-channel`. The step is open when it returns. */
async function refusedForNoChannel() {
  const api = fakeApi();
  api.on(VIDEOS, json([]));
  api.on(UPLOADS, json([]));
  api.on(CREATE, noChannel());
  renderPage(<StudioPage />, { path: '/studio' });
  await advance(0);
  type('new-video-title', ' First bowl ');
  type('new-video-description', 'Clay. ');
  click('create-video');
  await advance(0);
  return api;
}

describe('studio channel step', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    notifyManager.setScheduler(queueMicrotask);
  });
  afterEach(() => notifyManager.setScheduler(defaultScheduler));

  it('Create_without_a_channel_asks_to_open_one', async () => {
    await refusedForNoChannel();

    const step = screen.getByTestId('channel-step');
    expect(step).toHaveAccessibleName('Open your channel');
    expect(step).toHaveTextContent('Every video belongs to a channel');
    // The step replaces the error: no generic sentence, no problem title.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('create-video')).toBeNull();
    expect(screen.getByTestId('open-channel')).toHaveTextContent('Open channel and create video');
    // What the creator typed stays, and the next thing to fill has the focus.
    expect(screen.getByTestId('new-video-title')).toHaveValue(' First bowl ');
    expect(screen.getByTestId('channel-name')).toHaveFocus();
  });

  it('The_slug_follows_the_name_until_it_is_edited', async () => {
    await refusedForNoChannel();

    type('channel-name', 'Café Über Clay!');
    expect(screen.getByTestId('channel-slug')).toHaveValue('cafe-uber-clay');

    type('channel-slug', 'my-pots');
    type('channel-name', 'Pottery Hour');
    expect(screen.getByTestId('channel-slug')).toHaveValue('my-pots');

    // An emptied slug follows the name again, from the next change of the name.
    type('channel-slug', '');
    type('channel-name', 'Pottery Hours');
    expect(screen.getByTestId('channel-slug')).toHaveValue('pottery-hours');
  });

  it('Opening_the_channel_creates_the_video_with_what_was_typed', async () => {
    const api = await refusedForNoChannel();
    api.on(OPEN, json({ id: 'c1', name: 'Pottery Hour', slug: 'pottery-hour', description: 'Wheel-thrown.' }, 201));
    api.on(CREATE, json(myVideo(), 201));
    api.on(VIDEOS, json([myVideo()]));

    type('channel-name', ' Pottery Hour ');
    type('channel-description', 'Wheel-thrown. ');
    click('open-channel');
    await advance(0);

    expect(api.requests.map((r) => `${r.method} ${r.path}`).filter((r) => r.startsWith('POST'))).toEqual([
      CREATE,
      OPEN,
      CREATE,
    ]);
    expect(api.calls(OPEN).map((r) => r.body)).toEqual([
      { name: 'Pottery Hour', slug: 'pottery-hour', description: 'Wheel-thrown.' },
    ]);
    expect(api.calls(CREATE).at(-1)?.body).toEqual({ title: 'First bowl', description: 'Clay.' });
    expect(screen.getByTestId('studio-row')).toHaveTextContent('First bowl');
    expect(screen.queryByTestId('channel-step')).toBeNull();
    expect(screen.getByTestId('create-video')).toBeInTheDocument();
    expect(screen.getByTestId('new-video-title')).toHaveValue('');
  });

  it('A_validation_problem_shows_at_its_fields', async () => {
    const api = await refusedForNoChannel();
    api.on(
      OPEN,
      problem(400, {
        type: 'urn:newstore:problem:validation',
        title: 'One or more validation errors occurred.',
        errors: {
          name: ['name must be 1 to 80 characters.'],
          slug: ['slug must be 3 to 40 characters: lower-case letters, digits and hyphens.'],
        },
      }),
    );

    type('channel-name', 'Po');
    type('channel-slug', 'Po');
    click('open-channel');
    await advance(0);

    expect(screen.getByTestId('channel-name')).toHaveAccessibleDescription('Name must be 1 to 80 characters.');
    expect(screen.getByTestId('channel-name')).toBeInvalid();
    expect(screen.getByTestId('channel-slug')).toHaveAccessibleDescription(
      'Slug must be 3 to 40 characters: lower-case letters, digits and hyphens.',
    );
    expect(screen.queryByTestId('channel-error')).toBeNull();
    expect(api.calls(CREATE)).toHaveLength(1);
  });

  it('A_taken_slug_shows_at_the_slug_field', async () => {
    const api = await refusedForNoChannel();
    api.on(OPEN, problem(409, { type: 'urn:newstore:problem:slug-taken', title: 'This slug is taken.' }));

    type('channel-name', 'Orbital Kitchen');
    click('open-channel');
    await advance(0);

    expect(screen.getByTestId('channel-slug')).toHaveAccessibleDescription('This slug is taken.');
    expect(screen.getByTestId('channel-name')).toBeValid();
    expect(api.calls(CREATE)).toHaveLength(1);

    // Editing the slug clears what was said about the last one.
    type('channel-slug', 'orbital-kitchen-2');
    expect(screen.getByTestId('channel-slug')).toBeValid();
  });

  it('An_existing_channel_goes_on_to_create_the_video', async () => {
    const api = await refusedForNoChannel();
    // Opened meanwhile, in another tab: Catalog's channel-exists means the creator has one, which is all we need.
    api.on(OPEN, problem(409, { type: 'urn:newstore:problem:channel-exists', title: 'You already have a channel.' }));
    api.on(CREATE, json(myVideo(), 201));
    api.on(VIDEOS, json([myVideo()]));

    type('channel-name', 'Pottery Hour');
    click('open-channel');
    await advance(0);

    expect(api.calls(CREATE)).toHaveLength(2);
    expect(screen.getByTestId('studio-row')).toHaveTextContent('First bowl');
    expect(screen.queryByTestId('channel-step')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Another_failure_shows_in_the_step', async () => {
    const api = await refusedForNoChannel();
    type('channel-name', 'Pottery Hour');

    api.on(OPEN, problem(503, { title: 'Service unavailable' }));
    click('open-channel');
    await advance(0);
    expect(screen.getByTestId('channel-error')).toHaveTextContent(/^Could not open the channel. Try again.$/);
    expect(screen.getByTestId('channel-error')).toHaveAttribute('role', 'alert');

    api.on(OPEN, problem(403, { title: 'Channels are closed today.' }));
    click('open-channel');
    await advance(0);
    expect(screen.getByTestId('channel-error')).toHaveTextContent(/^Channels are closed today.$/);
    expect(api.calls(CREATE)).toHaveLength(1);
  });

  it('Not_now_goes_back_to_the_video_form', async () => {
    await refusedForNoChannel();

    click('cancel-channel');

    expect(screen.queryByTestId('channel-step')).toBeNull();
    expect(screen.getByTestId('create-video')).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Open a channel before you add a video.');
  });
});
