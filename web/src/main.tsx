import '@fontsource-variable/inter';
import './styles/index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { Providers } from './app/Providers';
import { createQueryClient } from './app/query-client';
import { routes } from './app/routes';

const router = createBrowserRouter(routes);
const queryClient = createQueryClient();

// index.html keeps Angular's element name, <app-root>: tests/smoke/front-door.sh finds the app by it.
createRoot(document.querySelector('app-root')!).render(
  <StrictMode>
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>
  </StrictMode>,
);
