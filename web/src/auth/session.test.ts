import { describe, expect, it } from 'vitest';
import { replaceBrowserLocation } from '../api/browser-location';
import { http } from '../api/http';
import { fakeApi, json, problem } from '../test/fake-api';
import { requireSignedIn } from './require-signed-in';
import { session } from './session';

const ann = { isAuthenticated: true, sub: 's', name: 'Ann', logoutUrl: '/auth/logout?sid=1' };
const fakeLocation = () =>
  replaceBrowserLocation({ origin: 'http://localhost:3000', pathname: '/videos/1', search: '?x=1', href: '' });
const loaderArgs = (url: string) => ({ request: new Request(`http://localhost:3000${url}`) });

describe('auth', () => {
  it('Loads_the_user_once', async () => {
    const api = fakeApi();
    api.on('GET /auth/user', json(ann));
    expect(session.getState().ready).toBe(false);

    await Promise.all([session.load(), session.load()]);

    expect(api.calls('GET /auth/user')).toHaveLength(1);
    expect(session.getState()).toMatchObject({ ready: true, user: ann });
  });

  it('A_failed_load_means_signed_out', async () => {
    fakeApi().on('GET /auth/user', problem(503));

    await session.load();

    expect(session.getState()).toMatchObject({ ready: true, user: { isAuthenticated: false } });
  });

  it('Session_expired_clears_the_user', async () => {
    const api = fakeApi();
    api.on('GET /auth/user', json(ann));
    await session.load();
    expect(session.getState().user.isAuthenticated).toBe(true);

    api.on(
      'GET /api/me/copies',
      problem(401, { type: 'urn:newstore:problem:session-expired', title: 'Your session ended. Sign in again.' }),
    );
    const received = await http.get('/api/me/copies').catch((e: unknown) => e);

    expect(received).toMatchObject({ status: 401 });
    expect(session.getState().user.isAuthenticated).toBe(false);
    expect(session.getState().notice).toBe('Your session ended. Sign in again.');
  });

  it('A_401_heard_while_the_user_loads_is_not_undone_by_the_answer', async () => {
    // A page that needs no guard (an order) reads the API while `/auth/user` is still on its way. The gateway can say
    // "authenticated" there and still answer the API 401: the cookie is good, the token behind it is not.
    const api = fakeApi();
    const user = api.hold('GET /auth/user');
    api.on(
      'GET /api/orders/o1',
      problem(401, { type: 'urn:newstore:problem:session-expired', title: 'Your session ended. Sign in again.' }),
    );
    const loading = session.load();
    await user.request;

    await expect(http.get('/api/orders/o1')).rejects.toThrow();
    user.respond(json(ann));
    await loading;

    // The header and the notice agree: nobody is signed in.
    expect(session.getState()).toMatchObject({
      ready: true,
      user: { isAuthenticated: false },
      notice: 'Your session ended. Sign in again.',
    });
  });

  it('A_plain_401_signs_out_without_a_note', async () => {
    const api = fakeApi();
    api.on('GET /auth/user', json(ann));
    await session.load();

    api.on('GET /api/orders/1', problem(401, { type: 'urn:newstore:problem:unauthorized' }));
    await http.get('/api/orders/1').catch(() => {});

    expect(session.getState().user.isAuthenticated).toBe(false);
    expect(session.getState().notice).toBeNull();
  });

  it('Sign_in_is_a_full_page_navigation_that_comes_back_here', () => {
    const location = fakeLocation();

    session.signIn();

    expect(location.href).toBe('/auth/login?returnUrl=%2Fvideos%2F1%3Fx%3D1');
  });

  it('Sign_out_goes_to_the_logout_url_of_the_session', async () => {
    const location = fakeLocation();
    fakeApi().on('GET /auth/user', json(ann));
    await session.load();

    session.signOut();

    expect(location.href).toBe('/auth/logout?sid=1');
  });

  it('Signed_in_guard_sends_a_signed_out_viewer_to_sign_in', async () => {
    fakeApi().on('GET /auth/user', json({ isAuthenticated: false }));

    const thrown = await Promise.resolve(requireSignedIn(loaderArgs('/me/copies'))).catch((e: unknown) => e);

    // React Router leaves the app for a response made by redirectDocument: a full-page navigation, not a route change.
    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).headers.get('Location')).toBe('/auth/login?returnUrl=%2Fme%2Fcopies');
    expect((thrown as Response).headers.get('X-Remix-Reload-Document')).toBe('true');
  });

  it('Signed_in_guard_lets_a_signed_in_viewer_through', async () => {
    fakeApi().on('GET /auth/user', json(ann));

    expect(await requireSignedIn(loaderArgs('/studio'))).toBeNull();
  });
});
