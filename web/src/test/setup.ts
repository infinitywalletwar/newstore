import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { resetBrowserLocation } from '../api/browser-location';
import { session } from '../auth/session';
import { resetFakeLeaflet } from './fake-leaflet';

// `findBy...` and `waitFor` give up after one second by default. The first test that reaches a lazy part of the app
// (a page, the user menu) waits for Vitest to load that code, which on a busy machine takes longer than that.
configure({ asyncUtilTimeout: 5000 });

// Every test starts from the same place: nothing rendered, the real fetch and location, real timers, nobody signed in.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetBrowserLocation();
  session.reset();
  resetFakeLeaflet();
});
