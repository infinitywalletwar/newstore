import { defineConfig, devices } from '@playwright/test';

// Always `localhost`, never `127.0.0.1`: Keycloak accepts only the realm's `localhost` redirect URIs, and the issuer, FakePay's
// checkout URL and the session cookie's host are all `localhost`.
export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    // Nginx, the front door (ADR 0024). Its certificate is self-signed, made in the container, so the browser is told to accept it:
    // ignoreHTTPSErrors is "Whether to ignore HTTPS errors when sending network requests" (https://playwright.dev/docs/api/class-testoptions).
    baseURL: 'https://localhost:8443',
    ignoreHTTPSErrors: true,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', testMatch: ['checkout.spec.ts', 'delivery.spec.ts', 'trace.spec.ts'], use: { ...devices['Desktop Chrome'] } },
    // "Chromium does not have all the codecs that Google Chrome or Microsoft Edge are bundling", and the page says to use the official
    // channel for them (https://playwright.dev/docs/browsers). The video test plays H.264, and the social test reads the quality
    // menu of the H.264 sample's player, so both run in Chrome.
    { name: 'chrome', testMatch: ['video.spec.ts', 'social.spec.ts'], use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
  ],
});
