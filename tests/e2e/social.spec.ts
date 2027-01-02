import { expect, test } from '@playwright/test';

import { registerBuyer } from './helpers';

// The seeded video of the channel orbital-kitchen (the plan's EA; tests/load/social.js likes the same one).
const VIDEO_ID = '00000000-0000-7000-8001-000000000011';
const TITLE = 'Sourdough in Zero Gravity';

test('a signed-in viewer likes a video, subscribes, and finds the video in Subscriptions', async ({ page }) => {
  // A new person every run: the like and the subscription below are theirs alone.
  await registerBuyer(page);
  await page.getByTestId('search').fill('sourdough');
  await page.getByTestId('video-card').getByRole('link', { name: TITLE }).click();

  // The quality menu lists the variants hls.js read from the sample's playlist, in a real browser (the design's "not proven"
  // row 6). The sample is H.264, so this spec runs in Chrome (playwright.config.ts). The menu shows once hls.js, a chunk of its
  // own, has loaded and read the playlist from the bucket, so it gets the 30 s the specs give data that crosses services.
  await expect(page.getByTestId('quality').locator('option')).toHaveText(['Auto', '360p', '720p'], { timeout: 30_000 });

  // Like: the button shows the click at once and the count moves by one. The reload waits for Community's 204, so the page
  // reads the like back from the server, not from the click still on its way.
  const like = page.getByTestId('like');
  const likes = Number(await page.getByTestId('like-count').textContent());
  expect(Number.isInteger(likes)).toBe(true);
  const liked = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === `/api/videos/${VIDEO_ID}/reaction`,
  );
  await like.click();
  expect((await liked).status()).toBe(204);
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('like-count')).toHaveText(String(likes + 1));
  await page.reload();
  await expect(page.getByTestId('like')).toHaveAttribute('aria-pressed', 'true');

  // Subscribe: the button says its state in its label ("Subscribed") and has no aria-pressed (SubscribeButton.tsx).
  const subscribed = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && /^\/api\/channels\/[^/]+\/subscription$/.test(new URL(r.url()).pathname),
  );
  await page.getByTestId('subscribe').click();
  expect((await subscribed).status()).toBe(204);
  await expect(page.getByTestId('subscribe')).toHaveText('Subscribed');

  // The feed: the new videos of the channels the viewer follows, with this one among them.
  await page.getByTestId('nav-subscriptions').click();
  await expect(page.getByTestId('feed').getByTestId('video-card').getByRole('link', { name: TITLE })).toBeVisible();

  // The like reached Catalog's card: Community's stats, Kafka, Catalog (A8). page.request sends the session cookie, so it
  // needs the X-CSRF header the page's own calls add (ADR 0015).
  await expect
    .poll(
      async () => {
        const response = await page.request.get(`/api/videos?ids=${VIDEO_ID}`, { headers: { 'X-CSRF': '1' } });
        const body = (await response.json()) as { items: { id: string; likes: number }[] };
        return body.items.find((v) => v.id === VIDEO_ID)?.likes ?? 0;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThanOrEqual(1);
});
