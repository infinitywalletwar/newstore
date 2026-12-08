import { expect, type Page } from '@playwright/test';

// A 1x1 transparent PNG. The map's tiles come from OpenStreetMap, which a CI test must not depend on.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

// Answers every map tile with the blank PNG. Call it before any navigation, so no tile request reaches the internet.
export async function routeMapTiles(page: Page): Promise<void> {
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }),
  );
}

// Signs a new buyer up on Keycloak's page and waits until the app shows them signed in. Every call is a new person: the realm
// refuses a duplicate email, and the stack is not reset between retries.
export async function registerBuyer(page: Page): Promise<void> {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const username = `buyer-${suffix}`;
  const password = `Pw-${suffix}`;
  await page.goto('/');
  await page.getByTestId('sign-in').click();
  await page.getByRole('link', { name: 'Register' }).click();
  await page.locator('#firstName').fill('Ada');
  await page.locator('#lastName').fill('Buyer');
  await page.locator('#email').fill(`${username}@example.test`);
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('#password-confirm').fill(password);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByTestId('user-name')).toContainText('Ada');
}

// Buys the DVD edition of "Hot Sauce for Dulled Taste" with an address and a pin, pays on FakePay, and waits for the copy number.
// Returns the trace id Nginx gave the Pay call: every step after the click belongs to that trace (ADR 0026).
export async function buyDvd(page: Page): Promise<{ payTraceId: string }> {
  // The DVD edition reaches Catalog through Kafka, so give it time to appear.
  await page.getByTestId('search').fill('hot sauce');
  await page.getByTestId('video-card').getByRole('link', { name: 'Hot Sauce for Dulled Taste' }).click();
  const dvd = page.getByTestId('edition').and(page.locator('[data-format=Dvd]'));
  await expect(dvd).toBeVisible({ timeout: 30_000 });
  await dvd.getByTestId('buy').click();

  // The address and the pin. The map is a Leaflet map: a click at a point of its box drops the pin.
  await page.getByTestId('delivery-address').fill('Alexanderplatz 1, 10178 Berlin');
  await page.getByTestId('delivery-map').click({ position: { x: 200, y: 150 } });
  await expect(page.getByTestId('delivery-pin')).toContainText(/-?\d+\.\d+, -?\d+\.\d+/);
  await page.getByTestId('confirm-buy').click();

  // Pay on FakePay's page; it sends the browser back to the order page. The wait starts before the click, so the response
  // cannot come and go unseen; the app sends the browser to FakePay as soon as it arrives.
  const payResponse = page.waitForResponse(
    (r) => r.request().method() === 'POST' && /\/api\/orders\/[^/]+\/pay$/.test(new URL(r.url()).pathname),
  );
  await page.getByTestId('pay').click();
  // headers() is synchronous and its names are lower-case (https://playwright.dev/docs/api/class-response).
  const payTraceId = (await payResponse).headers()['x-trace-id'] ?? '';
  await page.getByTestId('fakepay-pay').click();
  await expect(page.getByTestId('copy-number')).toBeVisible({ timeout: 30_000 });
  return { payTraceId };
}
