import type { RouteObject } from 'react-router';
import { requireSignedIn } from '../auth/require-signed-in';
import { HomePage } from '../pages/home/HomePage';
import { AppShell, ShellFallback } from './AppShell';
import { NotFoundPage } from './NotFoundPage';
import { RouteError } from './RouteError';

/**
 * Every route of the app. No path may start with `api`, `auth` or `health`: the front door and the gateway send those
 * to the services, never to index.html.
 *
 * The home page is part of the first load. Every other page is `lazy`: its code is a chunk of its own, fetched when the
 * route is first entered. That keeps Leaflet and the SignalR client (tracking) and hls.js (the player) out of the first
 * load; build/bundle-budget.ts fails the build when they get in.
 *
 * `loader: requireSignedIn` is the guard: it runs before the page renders and sends a signed-out viewer to the sign-in.
 */
export const routes: RouteObject[] = [
  {
    path: '/',
    Component: AppShell,
    ErrorBoundary: RouteError,
    HydrateFallback: ShellFallback,
    children: [
      { index: true, Component: HomePage },
      {
        path: 'videos/:id',
        lazy: async () => ({ Component: (await import('../pages/video/VideoPage')).VideoPage }),
      },
      {
        path: 'channels/:slug',
        lazy: async () => ({ Component: (await import('../pages/channel/ChannelPage')).ChannelPage }),
      },
      {
        path: 'orders/:id',
        lazy: async () => ({ Component: (await import('../pages/order/OrderPage')).OrderPage }),
      },
      {
        path: 'shipments/:id',
        loader: requireSignedIn,
        lazy: async () => ({ Component: (await import('../pages/tracking/TrackingPage')).TrackingPage }),
      },
      {
        path: 'studio',
        loader: requireSignedIn,
        lazy: async () => ({ Component: (await import('../pages/studio/StudioPage')).StudioPage }),
      },
      {
        // Under the studio: it is the creator's own page of one video, and the Studio link stays current on it.
        path: 'studio/videos/:id',
        loader: requireSignedIn,
        lazy: async () => ({ Component: (await import('../pages/manage/ManageVideoPage')).ManageVideoPage }),
      },
      {
        path: 'me/copies',
        loader: requireSignedIn,
        lazy: async () => ({ Component: (await import('../pages/copies/CopiesPage')).CopiesPage }),
      },
      {
        path: 'feed/subscriptions',
        loader: requireSignedIn,
        lazy: async () => ({ Component: (await import('../pages/feed/SubscriptionsPage')).SubscriptionsPage }),
      },
      { path: '*', Component: NotFoundPage },
    ],
  },
];
