import { useSyncExternalStore } from 'react';
import { browserLocation } from '../api/browser-location';
import { http, onUnauthorized } from '../api/http';
import type { Problem, SessionUser } from '../api/models';

export interface SessionState {
  user: SessionUser;
  /** False until `/auth/user` has answered, so a page does not flash "Sign in" at someone who is signed in. */
  ready: boolean;
  /** Set when the gateway says the session ended on its own (not when the user signed out). */
  notice: string | null;
}

const SIGNED_OUT: SessionUser = { isAuthenticated: false };
const INITIAL: SessionState = { user: SIGNED_OUT, ready: false, notice: null };

let state = INITIAL;
let loading: Promise<void> | undefined;
/** An API call has answered 401 since the page loaded: whatever `/auth/user` says afterwards, nobody is signed in. */
let heardUnauthorized = false;
const listeners = new Set<() => void>();

function set(change: Partial<SessionState>): void {
  // A new object on every change: useSyncExternalStore compares snapshots by identity.
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
}

/** The gateway's sign-in, which comes back to `returnUrl` (a path of this app). */
export function signInUrl(returnUrl: string): string {
  return `/auth/login?returnUrl=${encodeURIComponent(returnUrl)}`;
}

/**
 * Who is signed in. The app never sees a token: the gateway keeps the session, the browser holds only an HttpOnly
 * cookie and asks `GET /auth/user` who it is (ADR 0015). One store for the whole app, outside React, because the API
 * client must reach it on a 401 whichever component made the call.
 */
export const session = {
  getState: (): SessionState => state,

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /**
   * Loads `/auth/user` once; every later call returns the same promise. A failed load means signed out.
   *
   * A page without a guard (an order) reads the API while this is still on its way, and the gateway can answer
   * "authenticated" here and 401 there: the cookie is good, the token behind it could not be refreshed. Whichever
   * comes last, the 401 wins: the answer must not sign back in someone the API has just refused.
   */
  load(): Promise<void> {
    loading ??= http.get<SessionUser>('/auth/user').then(
      (user) => set({ user: heardUnauthorized ? SIGNED_OUT : user, ready: true }),
      () => set({ user: SIGNED_OUT, ready: true }),
    );
    return loading;
  },

  /** A full-page navigation: the sign-in is a redirect to Keycloak, not a fetch. */
  signIn(returnUrl = browserLocation().pathname + browserLocation().search): void {
    browserLocation().href = signInUrl(returnUrl);
  },

  signOut(): void {
    if (state.user.isAuthenticated) {
      browserLocation().href = state.user.logoutUrl;
    }
  },

  /** Any API 401 means there is no session. `session-expired` also tells the user why. */
  handleUnauthorized(problem: Problem | null): void {
    heardUnauthorized = true;
    set({
      user: SIGNED_OUT,
      notice: problem?.type?.endsWith('session-expired') ? 'Your session ended. Sign in again.' : state.notice,
    });
  },

  /** Tests only: back to "nothing loaded yet". */
  reset(): void {
    loading = undefined;
    heardUnauthorized = false;
    set(INITIAL);
  },
};

onUnauthorized((problem) => session.handleUnauthorized(problem));

/** The session for a component; it renders again when the session changes. */
export function useSession(): SessionState & { isSignedIn: boolean } {
  const current = useSyncExternalStore(session.subscribe, session.getState);
  return { ...current, isSignedIn: current.user.isAuthenticated };
}
