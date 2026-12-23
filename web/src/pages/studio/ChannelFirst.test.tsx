import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MyChannel } from '../../api/models';
import { queries } from '../../api/queries';
import { fakeApi, json, problem } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { StudioPage } from './StudioPage';

const MY_CHANNEL = 'GET /api/me/channel';
const CREATE = 'POST /api/videos';
const OPEN = 'POST /api/channels';

/** Catalog's `GET /me/channel` for a user who has not opened one (`Problems.NoChannel`). */
const noChannelYet = () => problem(404, { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' });

const ADA: MyChannel = {
  id: 'c1',
  name: 'Ada’s Workshop',
  slug: 'ada-workshop',
  description: 'Bread, benches and things that take all night.',
  createdAt: '2026-11-01T09:00:00Z',
};

/** The studio of a new account: no videos yet, and `myChannel` is what Catalog says about the channel. */
function studio(myChannel: Response) {
  const api = fakeApi();
  api.on('GET /api/me/videos', json([]));
  api.on('GET /api/me/uploads', json([]));
  api.on(MY_CHANNEL, myChannel);
  return { api, ...renderPage(<StudioPage />, { path: '/studio' }) };
}

describe('the studio asks for the channel first', () => {
  it('A_creator_without_a_channel_sees_the_channel_step_first', async () => {
    const { api, user, queryClient } = studio(noChannelYet());

    const step = await screen.findByTestId('channel-step');
    expect(step).toHaveAccessibleName('Open your channel');
    expect(screen.getByTestId('open-channel')).toHaveTextContent('Open channel and create video');
    expect(screen.queryByTestId('create-video')).toBeNull();
    // Before any refused create: the studio asked Catalog first.
    expect(api.calls(CREATE)).toHaveLength(0);
    expect(api.calls(MY_CHANNEL)).toHaveLength(1);

    api.on(OPEN, json({ id: 'c9', name: 'Pottery Hour', slug: 'pottery-hour', description: '' }, 201));
    api.on(CREATE, json({}, 201));
    // What Catalog answers once the channel exists.
    api.on(MY_CHANNEL, json({ ...ADA, id: 'c9', name: 'Pottery Hour', slug: 'pottery-hour', description: '' }));
    await user.type(screen.getByTestId('new-video-title'), 'First bowl');
    await user.type(screen.getByTestId('channel-name'), 'Pottery Hour');
    await user.click(screen.getByTestId('open-channel'));

    await waitFor(() => expect(api.calls(CREATE)).toHaveLength(1));
    expect(api.calls(OPEN).map((r) => r.body)).toEqual([
      { name: 'Pottery Hour', slug: 'pottery-hour', description: null },
    ]);
    expect(api.calls(CREATE).map((r) => r.body)).toEqual([{ title: 'First bowl', description: '' }]);
    // Opening the channel is a write that changes the answer: the studio asks once more, and the cache, which the
    // account menu and the channel's page share, holds the new channel.
    await waitFor(() => expect(api.calls(MY_CHANNEL)).toHaveLength(2));
    await waitFor(() =>
      expect(queryClient.getQueryData(queries.myChannel().queryKey)).toMatchObject({ slug: 'pottery-hour' }),
    );
    expect(screen.queryByTestId('channel-step')).toBeNull();
  });

  it('A_creator_with_a_channel_sees_only_the_video_form', async () => {
    const { api } = studio(json(ADA));

    await waitFor(() => expect(api.calls(MY_CHANNEL)).toHaveLength(1));
    expect(await screen.findByTestId('create-video')).toBeInTheDocument();
    expect(screen.queryByTestId('channel-step')).toBeNull();
  });

  it('A_channel_step_that_arrives_while_typing_does_not_take_the_focus', async () => {
    const api = fakeApi();
    api.on('GET /api/me/videos', json([]));
    api.on('GET /api/me/uploads', json([]));
    const held = api.hold(MY_CHANNEL);
    const { user } = renderPage(<StudioPage />, { path: '/studio' });

    // While the studio waits for the answer, the video form is there and usable.
    const title = await screen.findByTestId('new-video-title');
    expect(screen.getByTestId('create-video')).toBeInTheDocument();
    await user.type(title, 'First');
    await held.request;
    held.respond(noChannelYet());

    expect(await screen.findByTestId('channel-step')).toBeInTheDocument();
    expect(title).toHaveFocus();
    expect(screen.getByTestId('channel-name')).not.toHaveFocus();
  });

  it('A_create_refused_with_no_channel_still_opens_the_step_when_the_first_answer_was_different', async () => {
    // The answer can change between the two calls, or the first one failed: the refusal still leads to the step.
    const { api, user } = studio(problem(503, { title: 'Service Unavailable' }));
    api.on(
      CREATE,
      problem(409, { type: 'urn:newstore:problem:no-channel', title: 'Open a channel before you add a video.' }),
    );

    await user.type(await screen.findByTestId('new-video-title'), 'First bowl');
    await user.click(screen.getByTestId('create-video'));

    expect(await screen.findByTestId('channel-step')).toBeInTheDocument();
    expect(screen.getByTestId('channel-name')).toHaveFocus();
  });

  it('Not_now_closes_the_step_that_came_first', async () => {
    const { user } = studio(noChannelYet());

    await user.click(await screen.findByTestId('cancel-channel'));

    expect(screen.queryByTestId('channel-step')).toBeNull();
    expect(screen.getByTestId('create-video')).toBeInTheDocument();
    // Nothing was refused, so there is no problem to show.
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
