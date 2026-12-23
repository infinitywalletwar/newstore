import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { replaceBrowserLocation } from '../api/browser-location';
import { http } from '../api/http';
import { fakeApi, json, problem, type FakeApi } from '../test/fake-api';
import { renderApp } from '../test/render';

const ann = { isAuthenticated: true, sub: 's', name: 'Ann Lee', logoutUrl: '/auth/logout?sid=1' };

/** A video and its editions, for a test that opens the video page. */
function answerSourdough(fake: FakeApi): void {
  fake.on(
    'GET /api/videos/v1',
    json({
      id: 'v1',
      title: 'Sourdough',
      description: 'Bread',
      durationSeconds: 60,
      publishedAt: '2026-01-01T00:00:00Z',
      channel: { id: 'c1', name: 'Bakery', slug: 'bakery' },
      thumbnailUrl: null,
      playbackUrl: null,
    }),
  );
  fake.on('GET /api/videos/v1/editions', json([]));
}

/** The API as the home page and the shell need it; `user` is what /auth/user answers. */
function api(user: object): FakeApi {
  const fake = fakeApi();
  fake.on('GET /auth/user', json(user));
  fake.on('GET /api/videos', json({ items: [], page: 1, pageSize: 20, total: 0 }));
  return fake;
}

describe('app shell', () => {
  it('A_signed_out_viewer_sees_sign_in_and_no_member_links', async () => {
    api({ isAuthenticated: false });
    renderApp('/');

    expect(await screen.findByTestId('sign-in')).toHaveTextContent('Sign in');
    expect(screen.queryByTestId('studio-link')).toBeNull();
    expect(screen.queryByTestId('my-copies-link')).toBeNull();
    expect(screen.queryByTestId('user-name')).toBeNull();
  });

  it('A_signed_in_viewer_sees_their_name_and_the_member_links', async () => {
    api(ann);
    renderApp('/');

    expect(await screen.findByTestId('user-name')).toHaveTextContent('Ann Lee');
    // getByTestId throws when two elements have the id: each exists once, as tests/e2e needs.
    expect(screen.getByTestId('studio-link')).toHaveAttribute('href', '/studio');
    expect(screen.getByTestId('my-copies-link')).toHaveAttribute('href', '/me/copies');
    expect(screen.queryByTestId('sign-in')).toBeNull();
  });

  it('Shows_neither_sign_in_nor_a_name_until_the_session_answers', async () => {
    const fake = api(ann);
    const held = fake.hold('GET /auth/user');
    renderApp('/');

    await screen.findByRole('link', { name: 'newstore' });
    expect(screen.queryByTestId('sign-in')).toBeNull();
    expect(screen.queryByTestId('user-name')).toBeNull();

    held.respond(json(ann));
    expect(await screen.findByTestId('user-name')).toBeInTheDocument();
  });

  it('Sign_in_goes_to_the_gateway_and_comes_back_to_this_page', async () => {
    const location = replaceBrowserLocation({
      origin: 'http://localhost:3000',
      pathname: '/videos/v1',
      search: '',
      href: '',
    });
    api({ isAuthenticated: false });
    const { user } = renderApp('/videos/v1');

    await user.click(await screen.findByTestId('sign-in'));

    expect(location.href).toBe('/auth/login?returnUrl=%2Fvideos%2Fv1');
  });

  it('The_user_menu_signs_out', async () => {
    const location = replaceBrowserLocation({ origin: 'http://localhost:3000', pathname: '/', search: '', href: '' });
    api(ann);
    const { user } = renderApp('/');

    await user.click(await screen.findByRole('button', { name: /Ann Lee/ }));
    await user.click(await screen.findByTestId('sign-out'));

    expect(location.href).toBe('/auth/logout?sid=1');
  });

  it('Says_when_the_session_ended_and_offers_sign_in', async () => {
    const fake = api(ann);
    renderApp('/');
    await screen.findByTestId('user-name');
    expect(screen.queryByTestId('session-notice')).toBeNull();

    fake.on('GET /api/me/copies', problem(401, { type: 'urn:newstore:problem:session-expired' }));
    await http.get('/api/me/copies').catch(() => {});

    const notice = await screen.findByTestId('session-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('Your session ended. Sign in again.');
    await waitFor(() => expect(screen.getByTestId('sign-in')).toBeInTheDocument());
  });

  it('Says_when_the_sign_in_did_not_finish_and_offers_sign_in', async () => {
    const location = replaceBrowserLocation({ origin: 'http://localhost:3000', pathname: '/', search: '', href: '' });
    api({ isAuthenticated: false });
    // Where the gateway sends the browser when Keycloak refused the sign-in (src/Gateway/Auth/SignInFailure.cs).
    const { user } = renderApp('/?signin=failed');

    const notice = await screen.findByTestId('sign-in-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('Sign-in did not finish. Try again.');
    await user.click(within(notice).getByRole('button', { name: 'Sign in' }));

    expect(location.href).toBe('/auth/login?returnUrl=%2F');
  });

  it('Says_quietly_when_the_sign_in_was_cancelled', async () => {
    api({ isAuthenticated: false });
    renderApp('/?signin=cancelled');

    const notice = await screen.findByTestId('sign-in-notice');
    expect(notice).toHaveTextContent('Sign-in was cancelled.');
    // The header's Sign in is enough after a cancel: no second button.
    expect(within(notice).queryByRole('button')).toBeNull();
  });

  it('Takes_the_sign_in_flag_out_of_the_address_so_a_reload_does_not_repeat_it', async () => {
    api({ isAuthenticated: false });
    const { router } = renderApp('/?q=bread&signin=failed');

    await screen.findByTestId('sign-in-notice');
    await waitFor(() => expect(router.state.location.search).toBe('?q=bread'));
    // Replaced, not pushed: Back does not bring the flag back either.
    expect(router.state.historyAction).toBe('REPLACE');
    expect(screen.getByTestId('sign-in-notice')).toBeInTheDocument();
  });

  it('A_signed_in_viewer_gets_no_sign_in_notice', async () => {
    // The Back button can post the callback again after a sign-in that worked: the gateway says "failed", the session is fine.
    api(ann);
    const { router } = renderApp('/?signin=failed');

    await screen.findByTestId('user-name');
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(screen.queryByTestId('sign-in-notice')).toBeNull();
  });

  it('A_signed_in_route_opens_for_a_signed_in_viewer', async () => {
    api(ann);
    renderApp('/me/copies');

    expect(await screen.findByRole('heading', { level: 1, name: 'My copies' })).toBeInTheDocument();
    expect(screen.getByTestId('my-copies-link')).toHaveAttribute('aria-current', 'page');
  });

  it('A_lazy_page_loads_inside_the_shell', async () => {
    answerSourdough(api({ isAuthenticated: false }));
    renderApp('/videos/v1');

    expect(await screen.findByRole('heading', { level: 1, name: 'Sourdough' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'newstore' })).toHaveAttribute('href', '/');
  });

  it('Videos_is_the_current_link_on_the_home_page_and_on_a_video', async () => {
    answerSourdough(api(ann));
    const { router } = renderApp('/');
    expect(await screen.findByRole('link', { name: 'Videos' })).toHaveAttribute('aria-current', 'page');

    // A video is one of the videos: the link stays current there.
    await router.navigate('/videos/v1');
    await screen.findByRole('heading', { level: 1, name: 'Sourdough' });
    expect(screen.getByRole('link', { name: 'Videos' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('studio-link')).not.toHaveAttribute('aria-current');

    await router.navigate('/nowhere');
    await screen.findByText('There is no such page.');
    expect(screen.getByRole('link', { name: 'Videos' })).not.toHaveAttribute('aria-current');
  });

  it('Studio_stays_current_on_a_videos_management_page_and_Videos_on_a_channel', async () => {
    const fake = api(ann);
    // Whatever the two pages read: the test is about the shell's links, so every read gets an empty answer.
    fake.on('GET /api/me/videos', json([]));
    fake.on('GET /api/me/uploads', json([]));
    fake.on(
      'GET /api/channels/bakery',
      json({
        id: 'c1',
        name: 'Bakery',
        slug: 'bakery',
        description: '',
        videos: { items: [], page: 1, pageSize: 20, total: 0 },
      }),
    );
    // Only the shell's own links: a page may have a link of the same name (a way back to the videos).
    const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));
    const { router } = renderApp('/studio/videos/v1');

    await waitFor(() => expect(nav().getByTestId('studio-link')).toHaveAttribute('aria-current', 'page'));
    expect(nav().getByRole('link', { name: 'Videos' })).not.toHaveAttribute('aria-current');

    // A channel is a list of videos: the Videos link is the current one there.
    await router.navigate('/channels/bakery');
    await waitFor(() => expect(nav().getByRole('link', { name: 'Videos' })).toHaveAttribute('aria-current', 'page'));
    expect(nav().getByTestId('studio-link')).not.toHaveAttribute('aria-current');
  });

  it('An_unknown_address_says_so', async () => {
    api({ isAuthenticated: false });
    renderApp('/nowhere');

    // The message is the whole page, so it is the page's heading.
    expect(await screen.findByRole('heading', { level: 1, name: 'There is no such page.' })).toBeInTheDocument();
  });
});

describe('my channel in the account menu', () => {
  const MY_CHANNEL = 'GET /api/me/channel';
  const annBakes = {
    id: 'c1',
    name: 'Ann Bakes',
    slug: 'ann-bakes',
    description: 'Bread.',
    createdAt: '2026-11-01T09:00:00Z',
  };

  it('A_user_with_a_channel_finds_my_channel_in_the_account_menu', async () => {
    const fake = api(ann);
    fake.on(MY_CHANNEL, json(annBakes));
    fake.on(
      'GET /api/channels/ann-bakes',
      json({ ...annBakes, videos: { items: [], page: 1, pageSize: 20, total: 0 } }),
    );
    const { user, router } = renderApp('/');

    await user.click(await screen.findByRole('button', { name: /Ann Lee/ }));
    const item = await screen.findByRole('menuitem', { name: 'My channel' });
    expect(item).toHaveAttribute('data-testid', 'my-channel-link');
    expect(item).toHaveAttribute('href', '/channels/ann-bakes');
    // The menu asked once, when it was first shown: not again when it opened.
    expect(fake.calls(MY_CHANNEL)).toHaveLength(1);
    await user.click(item);

    await waitFor(() => expect(router.state.location.pathname).toBe('/channels/ann-bakes'));
    // The channel's page knows it is Ann's from the menu's answer: the question is asked once per visit.
    expect(await screen.findByTestId('channel-owner')).toHaveTextContent('Your channel');
    expect(fake.calls(MY_CHANNEL)).toHaveLength(1);
  });

  it('My_channel_opens_with_the_keyboard', async () => {
    const fake = api(ann);
    fake.on(MY_CHANNEL, json(annBakes));
    fake.on(
      'GET /api/channels/ann-bakes',
      json({ ...annBakes, videos: { items: [], page: 1, pageSize: 20, total: 0 } }),
    );
    const { user, router } = renderApp('/');
    await waitFor(() => expect(fake.calls(MY_CHANNEL)).toHaveLength(1));

    (await screen.findByRole('button', { name: /Ann Lee/ })).focus();
    await user.keyboard('{Enter}');
    // Enter on the trigger opens the menu on its first item (Radix's keyboard table); Enter on a link item follows it.
    const item = await screen.findByRole('menuitem', { name: 'My channel' });
    await waitFor(() => expect(item).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('sign-out')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(item).toHaveFocus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(router.state.location.pathname).toBe('/channels/ann-bakes'));
  });

  it('A_user_without_a_channel_has_no_my_channel_in_the_menu', async () => {
    const fake = api(ann);
    fake.on(MY_CHANNEL, problem(404, { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' }));
    const { user } = renderApp('/');
    await waitFor(() => expect(fake.calls(MY_CHANNEL)).toHaveLength(1));

    await user.click(await screen.findByRole('button', { name: /Ann Lee/ }));

    expect(await screen.findByTestId('sign-out')).toBeInTheDocument();
    expect(screen.queryByTestId('my-channel-link')).toBeNull();
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
  });

  it('A_user_without_a_channel_is_asked_once_and_the_studio_does_not_ask_again', async () => {
    const fake = api(ann);
    fake.on(MY_CHANNEL, problem(404, { type: 'urn:newstore:problem:no-channel', title: 'You have no channel.' }));
    fake.on('GET /api/me/videos', json([]));
    fake.on('GET /api/me/uploads', json([]));
    const { router } = renderApp('/');
    await waitFor(() => expect(fake.calls(MY_CHANNEL)).toHaveLength(1));

    // A second page: the studio uses the answer the menu got, and still shows the channel step first.
    await act(() => router.navigate('/studio'));
    expect(await screen.findByTestId('channel-step')).toBeInTheDocument();
    expect(fake.calls(MY_CHANNEL)).toHaveLength(1);
  });

  it('A_signed_out_visitor_does_not_ask_for_a_channel', async () => {
    const fake = api({ isAuthenticated: false });
    renderApp('/');

    await screen.findByTestId('sign-in');
    expect(fake.calls(MY_CHANNEL)).toHaveLength(0);
  });
});
