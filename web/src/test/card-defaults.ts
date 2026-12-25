import type { VideoDetails, VideoSummary } from '../api/models';

/**
 * The fields a card and a video's page both carry from Phase 8a on, as Catalog sends them for a video in no chosen
 * category, with no counts and no reviews. A test's own fixture spreads them in, then sets what the test is about.
 */
export const VIDEO_DEFAULTS = {
  category: 'Other',
  views: 0,
  likes: 0,
  rating: null,
  ratingCount: 0,
} satisfies Pick<VideoDetails, 'category' | 'views' | 'likes' | 'rating' | 'ratingCount'>;

/** A card's, as Catalog sends them for a video with nothing on sale: both editions null. */
export const CARD_DEFAULTS = {
  ...VIDEO_DEFAULTS,
  cheapestEdition: null,
  scarcestEdition: null,
} satisfies Pick<VideoSummary, keyof typeof VIDEO_DEFAULTS | 'cheapestEdition' | 'scarcestEdition'>;
