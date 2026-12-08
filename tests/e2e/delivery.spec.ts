import { expect, test } from '@playwright/test';
import { buyDvd, registerBuyer } from './helpers';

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

  // A new buyer buys the DVD edition with an address and a pin, and pays on FakePay (helpers.ts).
  await registerBuyer(page);
  await buyDvd(page);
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
