import { expect, test } from '@playwright/test';

// A 1x1 transparent PNG. The map's tiles come from OpenStreetMap, which a CI test must not depend on.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

// CI starts the stack with compose.e2e.yaml: the courier prepares for 5 s and drives for 25 s, so the whole trip takes 30 s.
test('a new buyer buys a DVD with a pin and watches the courier deliver it', async ({ page }) => {
  test.setTimeout(180_000);

  // Before any navigation, so no tile request reaches the internet.
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }),
  );

  // A new buyer, as in checkout.spec.ts: the realm refuses a duplicate email and the stack is not reset between retries.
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

  // Pay on FakePay's page; it sends the browser back to the order page.
  await page.getByTestId('pay').click();
  await page.getByTestId('fakepay-pay').click();
  await expect(page.getByTestId('copy-number')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('track-link')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('track-link').click();

  // While the status is InTransit the marker takes at least three different positions. The courier ticks every 2 s, so a
  // once-a-second poll sees most of them; the 40 s window is longer than the trip's 22 s of InTransit.
  const seen = new Set<string>();
  await expect
    .poll(
      async () => {
        const status = await page.getByTestId('tracking-status').getAttribute('data-status');
        const position = page.getByTestId('courier-position');
        if (status === 'InTransit' && (await position.count()) > 0) {
          const lat = await position.getAttribute('data-lat');
          const lng = await position.getAttribute('data-lng');
          seen.add(`${lat},${lng}`);
        }
        return seen.size;
      },
      { timeout: 40_000, intervals: [1_000], message: 'distinct positions seen while InTransit' },
    )
    .toBeGreaterThanOrEqual(3);

  // The trip ends at the pin: Delivered, and every step of the timeline is done.
  await expect(page.getByTestId('tracking-status')).toHaveAttribute('data-status', 'Delivered', { timeout: 60_000 });
  const steps = page.getByTestId('tracking-step');
  await expect(steps).toHaveCount(4);
  for (const step of await steps.all()) {
    await expect(step).toHaveAttribute('data-state', 'done');
  }

  // The copy's row in "my copies" shows the same status.
  await page.getByTestId('my-copies-link').click();
  await expect(page.getByTestId('delivery-status')).toContainText('Delivered');
});
