import { describe, expect, it } from 'vitest';
import { requireSignedIn } from '../auth/require-signed-in';
import { routes } from './routes';

const pages = routes[0]?.children ?? [];
const route = (path: string) => pages.find((r) => r.path === path);

describe('routes', () => {
  it('A_videos_management_page_is_guarded_and_lazy', async () => {
    const manage = route('studio/videos/:id');

    expect(manage?.loader).toBe(requireSignedIn);
    expect(typeof manage?.lazy).toBe('function');
    const loaded = await (manage?.lazy as () => Promise<{ Component: unknown }>)();
    expect(typeof loaded.Component).toBe('function');
  });

  it('A_channels_page_is_public_and_lazy', async () => {
    const channel = route('channels/:slug');

    expect(channel?.loader).toBeUndefined();
    const loaded = await (channel?.lazy as () => Promise<{ Component: unknown }>)();
    expect(typeof loaded.Component).toBe('function');
  });

  it('The_subscriptions_feed_is_guarded_and_lazy', async () => {
    const feed = route('feed/subscriptions');

    expect(feed?.loader).toBe(requireSignedIn);
    const loaded = await (feed?.lazy as () => Promise<{ Component: unknown }>)();
    expect(typeof loaded.Component).toBe('function');
  });

  it('No_path_starts_with_what_the_front_door_sends_to_the_gateway', () => {
    for (const { path } of pages) {
      expect(path ?? '', path).not.toMatch(/^(api|auth|health)(\/|$)/);
    }
  });
});
