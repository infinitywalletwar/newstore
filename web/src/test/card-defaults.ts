import type { VideoSummary } from '../api/models';

/**
 * The fields a card carries from Phase 8a on, as Catalog sends them for a video with no edition on sale, no counts
 * and no reviews. A test's own fixture spreads them in, then sets what the test is about.
 */
export const CARD_DEFAULTS = {
  category: 'Other',
  cheapestEdition: null,
  views: 0,
  likes: 0,
  rating: null,
  ratingCount: 0,
} satisfies Pick<VideoSummary, 'category' | 'cheapestEdition' | 'views' | 'likes' | 'rating' | 'ratingCount'>;
