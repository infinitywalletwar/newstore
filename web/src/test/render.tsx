import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { Providers } from '../app/Providers';
import { createQueryClient } from '../app/query-client';
import { routes } from '../app/routes';

function renderRoutes(table: RouteObject[], route: string) {
  const queryClient = createQueryClient();
  const router = createMemoryRouter(table, { initialEntries: [route] });
  const view = render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { ...view, router, queryClient, user: userEvent.setup() };
}

/**
 * Renders one page as the app would, without the shell: a new query cache, the toasts, and a router whose only real
 * route is `path`. Any other address renders `<div data-testid="elsewhere">`, so a test can see that the page
 * navigated and read where to from `router.state.location`.
 *
 *   const { user, router } = renderPage(<VideoPage />, { path: '/videos/:id', route: '/videos/v1' });
 */
export function renderPage(page: ReactElement, { path = '/', route = path }: { path?: string; route?: string } = {}) {
  return renderRoutes(
    [
      { path, element: page },
      { path: '*', element: <div data-testid="elsewhere" /> },
    ],
    route,
  );
}

/** Renders the whole app at `route`: the shell, the guard and the lazy pages, as src/app/routes.tsx wires them. */
export function renderApp(route = '/') {
  return renderRoutes(routes, route);
}
