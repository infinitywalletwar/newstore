import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import type { PluginOption, ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';
import { bundleBudget } from './build/bundle-budget.ts';

/** The front door of the local stack (ADR 0024). `npm start` sends it everything that is not the app's own files. */
const FRONT_DOOR = 'https://localhost:8443';

/**
 * `secure: false`: the front door's certificate is self-signed. `changeOrigin: false`: the gateway must see
 * `Host: localhost:4200`, because it builds the sign-in's redirect URI from it and the realm lists that address.
 */
const toFrontDoor: ProxyOptions = { target: FRONT_DOOR, secure: false, changeOrigin: false };

export default defineConfig(async ({ command, mode }) => {
  // Two ways to run a server: `npm start` (mode development) and Vitest (mode test).
  const againstTheStack = command === 'serve' && mode === 'development';

  const plugins: PluginOption[] = [
    react(),
    tailwindcss(),
    // The first-load budget Angular's build had (500 kB), and the three libraries only a lazy page may bring.
    bundleBudget({ maxInitialBytes: 500_000, lazyOnly: ['leaflet', 'hls.js', '@microsoft/signalr'] }),
  ];
  if (againstTheStack) {
    // HTTPS with a self-signed certificate: the session cookie has the __Host- prefix, which needs an HTTPS page (ADR 0024).
    plugins.push(basicSsl());
  }

  return {
    plugins,
    server: {
      port: 4200,
      strictPort: true,
      proxy: {
        // ws: the tracking hub is a WebSocket under /api/hubs/.
        '/api': { ...toFrontDoor, ws: true },
        '/auth': toFrontDoor,
        '/signin-oidc': toFrontDoor,
        '/signout-callback-oidc': toFrontDoor,
      },
    },
    build: {
      // web/Dockerfile copies this folder into both Nginx images.
      outDir: 'dist',
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}', 'build/**/*.test.ts'],
    },
  };
});
