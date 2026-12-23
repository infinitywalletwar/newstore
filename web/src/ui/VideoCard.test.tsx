import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VideoSummary } from '../api/models';
import { CARD_DEFAULTS } from '../test/card-defaults';
import { renderPage } from '../test/render';
import { VideoCard } from './VideoCard';

const video: VideoSummary = {
  id: 'v1',
  title: 'Sourdough in Zero Gravity',
  durationSeconds: 65,
  publishedAt: '2026-01-01T00:00:00Z',
  channel: { id: 'c1', name: 'Orbital Kitchen', slug: 'orbital-kitchen' },
  thumbnailUrl: null,
  ...CARD_DEFAULTS,
};

describe('video card', () => {
  it('The_card_links_to_the_video_by_its_title_and_to_the_channel_by_its_name', () => {
    renderPage(
      <ul>
        <VideoCard video={video} />
      </ul>,
    );

    const card = screen.getByTestId('video-card');
    // tests/e2e opens a video with getByRole('link', { name: <title> }) inside the card: exactly one link may match.
    const byTitle = within(card).getAllByRole('link', { name: /Sourdough in Zero Gravity/i });
    expect(byTitle).toHaveLength(1);
    expect(byTitle[0]).toHaveAttribute('href', '/videos/v1');
    const channel = within(card).getByTestId('channel-link');
    expect(channel).toHaveAccessibleName('Orbital Kitchen');
    expect(channel).toHaveAttribute('href', '/channels/orbital-kitchen');
    expect(within(card).getAllByRole('link')).toHaveLength(2);
  });

  it('On_the_channels_own_page_the_name_is_text_and_the_title_is_the_only_link', () => {
    renderPage(
      <ul>
        <VideoCard video={video} channelLink={false} />
      </ul>,
    );

    const card = screen.getByTestId('video-card');
    expect(within(card).getAllByRole('link')).toHaveLength(1);
    expect(within(card).queryByTestId('channel-link')).toBeNull();
    expect(card).toHaveTextContent('Orbital Kitchen');
  });
});
