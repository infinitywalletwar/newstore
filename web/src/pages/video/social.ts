import type { VideoMe } from '../../api/models';

/**
 * What the page knows of the viewer's own reaction and subscription (Community's `GET /api/videos/{id}/me`), which
 * every social control depends on.
 */
export type Social =
  /** The session or `/me` has not answered yet: the controls are there, disabled. */
  | { state: 'waiting' }
  /** A click starts the sign-in, which comes back to this page. `/me` is never asked: its 401 would sign out the page. */
  | { state: 'signed-out' }
  /** `/me` failed (Community down, or the gateway's 404 until it routes Community): disabled, under the page's note. */
  | { state: 'off' }
  | { state: 'on'; me: VideoMe };
