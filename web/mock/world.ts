import type {
  Author,
  Channel,
  Comment,
  CreatorEdition,
  Edition,
  EditionCopy,
  EditionFormat,
  EditionOnSale,
  MyCopy,
  MyEdition,
  MyEditions,
  MyVideo,
  MyVideoDetails,
  Order,
  Position,
  Reaction,
  ShipmentDetails,
  ShipmentStatus,
  ShipmentSummary,
  UploadState,
  UploadSummary,
  VideoCategory,
  VideoDetails,
  VideoSummary,
  Warehouse,
} from '../src/api/models.ts';
import { EDITION_FORMATS } from '../src/api/models.ts';

// The mock API's data: what `npm run start:mock` serves instead of the services. It lives in memory, so restarting the
// dev server puts everything back. The types are the app's own (src/api/models.ts): a fixture that drifts from them
// fails `npm run build`.

const DAY = 24 * 3600 * 1000;
const PART_SIZE = 5 * 1024 * 1024;

export const WAREHOUSE: Warehouse = { name: 'newstore warehouse', latitude: 52.4836, longitude: 13.3897 };
const DESTINATION = { latitude: 52.5219, longitude: 13.4132 };

/** A public HLS test stream (it needs the internet), so the player has something real to play. */
const TEST_STREAM = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

/** The signed-in visitor's user id: the creator of their own editions (Inventory's `creatorId`). */
export const MOCK_USER_ID = 'mock-user';

export interface MockChannel extends Channel {
  description: string;
  /** Only `GET /api/me/channel` sends it (Catalog's `MyChannel`). */
  createdAt: string;
}

/** A fixed day for the fixture channels' `createdAt`: nothing on a page depends on it. */
const OPENED = '2026-10-01T09:00:00.000Z';

const CHANNELS: MockChannel[] = [
  {
    id: 'c-orbital',
    name: 'Orbital Kitchen',
    slug: 'orbital-kitchen',
    description: 'Cooking experiments for people who float.',
    createdAt: OPENED,
  },
  {
    id: 'c-tape',
    name: 'Tape Garden',
    slug: 'tape-garden',
    description: 'Tape machines, lathes and what they sound like.',
    createdAt: OPENED,
  },
  {
    id: 'c-north',
    name: 'North Window',
    slug: 'north-window',
    description: 'Slow films from cold places.',
    createdAt: OPENED,
  },
  // No description: Catalog stores an empty one when the creator gave none.
  { id: 'c-slow', name: 'Slow Machines', slug: 'slow-machines', description: '', createdAt: OPENED },
];
/** A channel with more videos than one page holds (Catalog's page is 20): `/channels/long-take`. */
const ARCHIVE: MockChannel = {
  id: 'c-long',
  name: 'Long Take Archive',
  slug: 'long-take',
  description:
    'Single takes, uncut and unnumbered until now. Every reel in the archive is one camera, one room and no edit, published in the order they were found.',
  createdAt: OPENED,
};
const ARCHIVE_SIZE = 24;
/** A channel that has published nothing: `/channels/quiet-room`. */
const QUIET: MockChannel = {
  id: 'c-quiet',
  name: 'Quiet Room',
  slug: 'quiet-room',
  description: 'Opening soon.',
  createdAt: OPENED,
};
/** The signed-in visitor's own channel: what they publish in the studio is listed at `/channels/ada-workshop`. */
const OWN_CHANNEL: MockChannel = {
  id: 'c-ada',
  name: 'Ada’s Workshop',
  slug: 'ada-workshop',
  description: 'Bread, benches and things that take all night.',
  createdAt: OPENED,
};

const channelRef = ({ id, name, slug }: Channel): Channel => ({ id, name, slug });

/** Each fixture channel's category and tags: a video takes its channel's, so five of Catalog's ten are in use. */
const TOPICS: Record<string, { category: VideoCategory; tags: string[] }> = {
  'c-orbital': { category: 'Food', tags: ['cooking', 'space'] },
  'c-tape': { category: 'Music', tags: ['tape', 'analog'] },
  'c-north': { category: 'Travel', tags: ['winter', 'slow film'] },
  'c-slow': { category: 'Technology', tags: ['repair', 'electronics'] },
  'c-long': { category: 'Film and animation', tags: ['one take'] },
  'c-ada': { category: 'Food', tags: ['bread'] },
};

/** Community's subscriber counts at the start; the visitor's own (un)subscribing moves them. */
const SUBSCRIBERS: Record<string, number> = {
  'c-orbital': 12_400,
  'c-tape': 3_180,
  'c-north': 860,
  'c-slow': 41,
  'c-long': 1_250,
  'c-quiet': 0,
  'c-ada': 37,
};

/** The channels the signed-in visitor follows at the start: the left menu lists them, by name. */
const FOLLOWING = ['c-orbital', 'c-north', 'c-long'];

const TITLES = [
  'Sourdough in Zero Gravity',
  'Hot Sauce for Dulled Taste',
  'A Winter in the Darkroom',
  'Restoring a 1974 Mixing Desk',
  'Twelve Minutes of Rain on Tin',
  'How a Vinyl Lathe Cuts a Groove',
  'Fermenting at 400 Kilometres',
  'The Last Projectionist in Town',
  'Hand-Binding a Hundred Books',
  'Night Train Through the Fjords',
  'Building a Synth From Scrap',
  'Coffee Without Gravity',
  'One Roll of Film, One City',
  'Tuning a Piano Nobody Plays',
  'Slow Bread, Fast Orbit',
  'The Sound of an Empty Studio',
  'Letterpress for Beginners',
  'Field Notes From a Lighthouse',
  'Soldering Under a Microscope',
  'Dumplings at the Edge of Space',
  'A Camera Made of Cardboard',
  'What Tape Hiss Is Made Of',
  'Glassblowing After Midnight',
  'Repairing a Reel-to-Reel',
  'The Shortest Day of the Year',
  'Pickles, Pressure and Patience',
];

export interface MockUpload extends UploadState {
  /** When `complete` was called: Processing ends a few seconds later. */
  completedAt?: number;
}

export interface MockOrder extends Order {
  /** When the mock checkout was paid: the order completes a few seconds later. */
  paidAt?: number;
  /** A fixture's status never moves by itself. */
  frozen?: boolean;
}

/** One of the visitor's videos as Catalog stores it: `GET /api/me/videos` lists it without its description. */
export interface MockMyVideo extends MyVideo {
  description: string;
}

/**
 * Inventory's row of one of the visitor's editions: what a write answers (`CreatorEdition`), and what only
 * `GET /api/me/editions` shows. Held copies are counted, not worked out: after a sale ended they are not a difference.
 */
export interface MockEdition extends CreatorEdition {
  copiesHeld: number;
  createdAt: string;
}

/** Phase 8a's counts: a video does not keep them, they are worked out when it is read (`catalogVideo`). */
type CountFields = 'views' | 'likes' | 'rating' | 'ratingCount';

/** A card as the mock sends it: Catalog's, counts included. */
export type MockCard = VideoSummary;

/** A video's page as the mock sends it: Catalog's, with the counts and the channel's subscribers, and no edition. */
export type MockVideoDetails = VideoDetails;

/** A published video as Catalog reads it to answer: its page, and the two editions its card names. */
export type CatalogVideo = MockVideoDetails & Pick<VideoSummary, 'cheapestEdition' | 'scarcestEdition'>;

/**
 * A published video of another creator as the mock keeps it. What changes while the mock runs is worked out when it
 * is read (`catalogVideos`): its channel's name and subscribers, its editions on sale and its counts.
 */
export interface MockVideo extends Omit<MockVideoDetails, 'channel' | CountFields> {
  channel: Channel;
}

/** Community's counts of one video, as Catalog keeps them. A video with none has zeros and is not in `sort=popular`. */
export interface VideoStats {
  views: number;
  likes: number;
  /** What `sort=popular` orders by (Catalog's `video_stats`); not on the card, whose `views` counts every day. */
  viewsLast7Days: number;
}

/** The counts of a video Community has never reported. */
export const NO_STATS: VideoStats = { views: 0, likes: 0, viewsLast7Days: 0 };

export interface World {
  now: () => number;
  /** Every channel, the fixtures' and those opened since the start: a slug is taken once. */
  channels: MockChannel[];
  /** The visitor's own channel: Ada's, until a visitor with the `no-channel` flag opens one. */
  myChannelId: string;
  /** Other creators' published videos. The visitor's own are `myVideos`; `catalogVideos` is both. */
  videos: MockVideo[];
  /** Catalog's copy of the editions of `videos`, by video. The visitor's own editions are in `inventory`. */
  editions: Map<string, Edition[]>;
  /** Inventory's rows of the visitor's own editions, by edition id: what the creator pages read and change. */
  inventory: Map<string, MockEdition>;
  orders: Map<string, MockOrder>;
  copies: MyCopy[];
  myVideos: MockMyVideo[];
  uploads: Map<string, MockUpload>;
  nextId: number;
  // --- Community (Phase 8a) ---
  /** Views and likes by video id. */
  stats: Map<string, VideoStats>;
  /** Subscribers by channel id. */
  subscribers: Map<string, number>;
  /** The channel ids the signed-in visitor follows. */
  following: Set<string>;
  /** The signed-in visitor's like or dislike, by video id. */
  reactions: Map<string, Reaction>;
  // --- Community (Phase 8b) ---
  /** Every comment and reply, of every video, but the deleted ones. */
  comments: MockComment[];
  /** The ids of deleted comments and of the replies they took with them: a second delete is a 204 that does nothing. */
  deletedComments: Set<string>;
  /** The videos whose creator turned their comments off. */
  commentsOff: Set<string>;
  /** When the visitor's last new comments passed the gateway, for its limit of 10 a minute. */
  commentTimes: number[];
}

/** A comment as Community keeps it: the count of its replies and the viewer's like are worked out when it is read. */
export type MockComment = Omit<Comment, 'replies' | 'likedByMe'>;

const iso = (time: number) => new Date(time).toISOString();

function videoFixtures(now: number): MockVideo[] {
  const titles = [...TITLES, ...Array.from({ length: ARCHIVE_SIZE }, (_, i) => `Long Take No. ${i + 1}`)];
  return titles.map((title, index) => {
    const id = `v${index + 1}`;
    const channel = channelRef(index < TITLES.length ? CHANNELS[index % CHANNELS.length]! : ARCHIVE);
    return {
      id,
      title,
      description:
        'Filmed over one long week with a single camera. No narration and no music that was not in the room: only the work, start to finish. ' +
        'Numbered copies come with a printed insert signed by the crew.',
      durationSeconds: 95 + ((index * 337) % 2400),
      publishedAt: iso(now - (index * 1.7 + 0.2) * DAY),
      channel,
      ...TOPICS[channel.id]!,
      // v5 and v11 are still without a picture; v8's picture is a broken link. The rest get a generated cover.
      thumbnailUrl:
        id === 'v5' || id === 'v11' ? null : id === 'v8' ? '/mock-media/missing.jpg' : `/mock-media/covers/${id}.svg`,
      // v5 is still being processed (no player); v8's playlist is missing (the player's error).
      playbackUrl: id === 'v5' ? null : id === 'v8' ? '/mock-media/missing/master.m3u8' : TEST_STREAM,
    };
  });
}

/**
 * Views and likes that differ from video to video, and none at all for `s-unsold`: a card without counts shows zeros.
 * The last seven days' views follow another order than all the views, so "Popular this week" is not "most viewed".
 */
function statsFixtures(videos: MockVideo[]): Map<string, VideoStats> {
  const stats = videos.map((video, index): [string, VideoStats] => {
    const views = (((index + 1) * 7_919) % 120_000) + 40;
    return [
      video.id,
      { views, likes: Math.floor(views / 31), viewsLast7Days: ((index + 1) * 4_271) % Math.min(views, 9_000) },
    ];
  });
  return new Map([...stats, ['s-published', { views: 1_204, likes: 87, viewsLast7Days: 96 }]]);
}

/** Which editions a video has follows its number, so every case is one click away. */
function editionFixtures(videos: MockVideo[]): Map<string, Edition[]> {
  const edition = (
    videoId: string,
    format: string,
    price: number,
    copiesTotal: number,
    copiesLeft: number,
  ): Edition => ({
    id: `${videoId}-${format.toLowerCase()}`,
    format,
    price,
    copiesTotal,
    copiesLeft,
    onSale: copiesLeft > 0,
  });
  return new Map(
    videos.map((video, index) => {
      const cases: Edition[][] = [
        // Everything on sale, and a USB run that is sold out.
        [
          edition(video.id, 'Digital', 4.99, 1000, 962),
          edition(video.id, 'Dvd', 19.99, 100, 37),
          edition(video.id, 'Usb', 24.5, 25, 0),
        ],
        // The last copies of a small run.
        [edition(video.id, 'Digital', 4.99, 1000, 1000), edition(video.id, 'Dvd', 29, 10, 2)],
        // Digital only.
        [edition(video.id, 'Digital', 6.5, 500, 120)],
        // Nothing for sale.
        [],
      ];
      return [video.id, cases[index % cases.length]!];
    }),
  );
}

function orderFixtures(now: number): Map<string, MockOrder> {
  const order = (id: string, status: Order['status'], over: Partial<MockOrder> = {}): MockOrder => ({
    id,
    editionId: 'v1-digital',
    videoId: 'v1',
    format: 'Digital',
    price: 4.99,
    status,
    reservedUntil: iso(now + 10 * 60 * 1000),
    checkoutUrl: null,
    copyNumber: null,
    frozen: true,
    ...over,
  });
  const dvd = { editionId: 'v1-dvd', format: 'Dvd', price: 19.99 };
  // One order in every status, by a name you can type: /orders/reserved, /orders/paying, ...
  return new Map(
    [
      order('reserved', 'Reserved'),
      order('paying', 'Paying', { checkoutUrl: '/mock-checkout?order=paying' }),
      order('completed-digital', 'Completed', { copyNumber: 38 }),
      order('completed-dvd', 'Completed', { ...dvd, copyNumber: 63 }),
      // A DVD whose shipment never appears: the order page's "isn't listed yet" line, after its minute of looking.
      order('completed-dvd-late', 'Completed', { ...dvd, copyNumber: 64 }),
      order('expired', 'Expired', { reservedUntil: iso(now - 60 * 60 * 1000) }),
      order('failed', 'Failed'),
      order('refunding', 'Refunding'),
      order('refunded', 'Refunded'),
    ].map((o) => [o.id, o]),
  );
}

function copyFixtures(now: number): MyCopy[] {
  const copy = (
    orderId: string,
    videoId: string,
    format: string,
    copyNumber: number,
    price: number,
    daysAgo: number,
  ): MyCopy => ({
    orderId,
    editionId: `${videoId}-${format.toLowerCase()}`,
    videoId,
    format,
    copyNumber,
    price,
    completedAt: iso(now - daysAgo * DAY),
  });
  return [
    copy('completed-dvd', 'v1', 'Dvd', 63, 19.99, 0.01),
    copy('completed-digital', 'v1', 'Digital', 38, 4.99, 2),
    copy('delivered-dvd', 'v2', 'Dvd', 9, 29, 12),
    copy('usb-order', 'v9', 'Usb', 4, 24.5, 30),
  ];
}

function studioFixtures(now: number): { myVideos: MockMyVideo[]; uploads: Map<string, MockUpload> } {
  // `daysAgo`: when it was created. Each row has its own day, so sorting the studio by date has something to do.
  const video = (
    id: string,
    title: string,
    status: string,
    published: boolean,
    daysAgo: number,
    description = 'Recorded at the workshop bench, one take, no music.',
  ): MockMyVideo => ({
    id,
    title,
    description,
    status,
    createdAt: iso(now - daysAgo * DAY),
    publishedAt: published ? iso(now - (daysAgo - 0.5) * DAY) : null,
    thumbnailUrl: published ? `/mock-media/covers/${id}.svg` : null,
  });
  const upload = (videoId: string, status: UploadState['status'], over: Partial<MockUpload> = {}): MockUpload => ({
    id: `upload-${videoId}`,
    videoId,
    fileName: `${videoId}.mp4`,
    sizeBytes: 3 * PART_SIZE,
    status,
    failureReason: null,
    partSize: PART_SIZE,
    partCount: 3,
    uploadedParts: [],
    partUrls: [],
    partUrlsExpireAt: null,
    createdAt: iso(now - DAY),
    updatedAt: iso(now - DAY),
    ...over,
  });
  // One row in every state the studio shows, newest first as Catalog lists them, and two published ones: `s-published`
  // sells an edition in every state (inventoryFixtures), `s-unsold` has none yet.
  const myVideos = [
    // No description: Catalog stores an empty one when the creator gave none.
    video('s-draft', 'A Draft Without a File', 'Draft', false, 1, ''),
    video('s-uploading', 'Half an Upload (resume it with any 15 MB file named s-uploading.mp4)', 'Draft', false, 2),
    video('s-processing', 'Being Converted Forever', 'Draft', false, 3),
    video(
      's-published',
      'Bread Proofing on the Night Shift',
      'Published',
      true,
      4,
      'Dough that rises while the bakery sleeps: eight hours of a night shift, from the first fold to the first loaf.',
    ),
    video('s-failed', 'Not Really a Video', 'Draft', false, 5),
    video('s-expired', 'An Upload That Was Cancelled', 'Draft', false, 6),
    video('s-unsold', 'A Workbench Built in One Take', 'Published', true, 9),
  ];
  const uploads = [
    upload('s-uploading', 'Uploading', { uploadedParts: [{ partNumber: 1, eTag: '"mock-1"', size: PART_SIZE }] }),
    // No completedAt, so it never leaves Processing: the studio's polling can be watched.
    upload('s-processing', 'Processing'),
    upload('s-published', 'Published'),
    upload('s-unsold', 'Published'),
    upload('s-failed', 'Failed', { failureReason: 'unsupported-format' }),
    upload('s-expired', 'Expired'),
  ];
  return { myVideos, uploads: new Map(uploads.map((u) => [u.id, u])) };
}

/** The visitor's own editions of `s-published`: one in every state of src/editions/edition-state.ts. */
function inventoryFixtures(now: number): Map<string, MockEdition> {
  const edition = (
    suffix: string,
    format: string,
    price: number,
    [copiesTotal, copiesLeft, copiesHeld, copiesSold]: [number, number, number, number],
    createdDaysAgo: number,
    endedAt: string | null = null,
  ): MockEdition => ({
    id: `s-published-${suffix}`,
    videoId: 's-published',
    creatorId: MOCK_USER_ID,
    format,
    price,
    copiesTotal,
    copiesLeft,
    copiesHeld,
    copiesSold,
    createdAt: iso(now - createdDaysAgo * DAY),
    // Locked by the first reserve: any edition that has sold or holds a copy.
    lockedAt: copiesSold > 0 || copiesHeld > 0 ? iso(now - 3 * DAY) : null,
    endedAt,
  });
  // Total, left, held, sold; Inventory lists them newest first, so the order here is the page's.
  return new Map(
    [
      // Open: nobody reserved a copy, so the price and the copies can change.
      edition('digital', 'Digital', 4.99, [1000, 1000, 0, 0], 2),
      // Locked: 37 sold and 3 held by buyers who have not paid yet.
      edition('dvd', 'Dvd', 19.99, [100, 60, 3, 37], 3.5),
      // Sold out while the sale still runs.
      edition('box', 'Dvd', 49, [10, 0, 0, 10], 3.6),
      // Ended by the creator after 12 of 50: 37 were withdrawn, and one buyer who reserved before the end still pays.
      edition('early', 'Digital', 2.5, [50, 0, 1, 12], 3.7, iso(now - DAY)),
    ].map((e) => [e.id, e]),
  );
}

const COMMENT_TEXTS = [
  'The light at 3:10 is unreal.',
  'Does the starter survive the launch?\nAsking for a friend, who is also a starter.',
  // Markup a viewer typed is text: the page shows these characters as they are.
  'Is it <b>really</b> zero gravity? Asking for <script>science</script>.',
  'Ordered the DVD. Numbered copies are such a good idea.',
  'Watched it twice. The quiet part in the middle is the best.',
  'What flour do you use up there?',
];
const VIEWERS = ['Mira', 'Theo', 'Ana', 'Jonas', 'Lea'];

const ANSWERS = [
  'Rye, mostly.',
  'Whatever is left in the jar.',
  'Spelt: the bag is on screen at 7:40.',
  'Same question.',
];

/**
 * `v1`'s comments, all newer than the video: its creator's pinned comment with three replies, then 23 more top
 * comments, so "top" and "newest" differ and there is a second page (Community's is 20). "What flour do you use up
 * there?" (`cm-6`) has 23 answers, a second page of replies. `v2` has one by the visitor from before its comments were
 * turned off (`cm-v2`), so a reply to it, its edit and its replies answer 409. Other videos have none.
 */
function commentFixtures(now: number): MockComment[] {
  const minutesAgo = (minutes: number) => iso(now - minutes * 60_000);
  const viewer = (name: string): Author => ({ id: `u-${name}`, name, avatarPath: null, channelSlug: null });
  const channel = ({ id, name, slug }: Channel): Author => ({
    id: `u-${id}`,
    name,
    avatarPath: null,
    channelSlug: slug,
  });
  const plain = { videoId: 'v1', byCreator: false, likes: 0, pinned: false, edited: false };
  const pinned: MockComment = {
    ...plain,
    id: 'cm-pinned',
    parentId: null,
    text: 'Thanks for watching! The DVDs ship this week.',
    author: channel(CHANNELS[0]!),
    byCreator: true,
    likes: 14,
    pinned: true,
    createdAt: minutesAgo(270),
  };
  const replies = ['Mira', 'Theo', 'Ana'].map((name, i): MockComment => ({
    ...plain,
    id: `cm-reply-${i + 1}`,
    parentId: pinned.id,
    text: ['Can’t wait for mine.', 'Is there a USB run too?', 'Copy 12 here!'][i]!,
    author: viewer(name),
    likes: 2 - i,
    createdAt: minutesAgo(240 - i * 40),
  }));
  const others = Array.from({ length: 23 }, (_, i): MockComment => ({
    ...plain,
    id: `cm-${i + 1}`,
    parentId: null,
    text: COMMENT_TEXTS[i % COMMENT_TEXTS.length]!,
    // Every sixth by a viewer who has a channel: their name leads to it.
    author: i % 6 === 5 ? channel(CHANNELS[1]!) : viewer(VIEWERS[i % VIEWERS.length]!),
    likes: (i * 7) % 11,
    edited: i === 1,
    createdAt: minutesAgo(3 + i * 11),
  }));
  // `cm-6` was written 58 minutes ago; its answers came after it.
  const answers = Array.from({ length: 23 }, (_, i): MockComment => ({
    ...plain,
    id: `cm-6-reply-${i + 1}`,
    parentId: 'cm-6',
    text: ANSWERS[i % ANSWERS.length]!,
    author: viewer(VIEWERS[i % VIEWERS.length]!),
    createdAt: minutesAgo(56 - i * 2),
  }));
  const beforeOff: MockComment = {
    ...plain,
    id: 'cm-v2',
    videoId: 'v2',
    parentId: null,
    text: 'Is the last DVD still there?',
    author: { ...channel(OWN_CHANNEL), id: MOCK_USER_ID },
    createdAt: minutesAgo(30),
  };
  return [pinned, ...replies, ...others, ...answers, beforeOff];
}

export function createWorld(now: () => number = Date.now): World {
  const start = now();
  const videos = videoFixtures(start);
  return {
    now,
    channels: [...CHANNELS, ARCHIVE, QUIET, OWN_CHANNEL].map((c) => ({ ...c })),
    myChannelId: OWN_CHANNEL.id,
    videos,
    editions: editionFixtures(videos),
    inventory: inventoryFixtures(start),
    orders: orderFixtures(start),
    copies: copyFixtures(start),
    ...studioFixtures(start),
    nextId: 1,
    stats: statsFixtures(videos),
    subscribers: new Map(Object.entries(SUBSCRIBERS)),
    following: new Set(FOLLOWING),
    reactions: new Map(),
    comments: commentFixtures(start),
    deletedComments: new Set(),
    // `/videos/v2`: its creator turned the comments off.
    commentsOff: new Set(['v2']),
    commentTimes: [],
  };
}

// --- Catalog: the public side. What the visitor published in the studio is part of it. ---

/** Every published video, newest first: the other creators' and the visitor's own published ones. */
export function catalogVideos(world: World): CatalogVideo[] {
  const own = world.myVideos.flatMap((video): MockVideo[] =>
    video.status === 'Published' && video.publishedAt
      ? [
          {
            id: video.id,
            title: video.title,
            description: video.description,
            durationSeconds: 754,
            publishedAt: video.publishedAt,
            channel: channelRef(OWN_CHANNEL),
            thumbnailUrl: video.thumbnailUrl,
            playbackUrl: TEST_STREAM,
            ...TOPICS[OWN_CHANNEL.id]!,
          },
        ]
      : [],
  );
  return [...world.videos, ...own]
    .map((video) => catalogVideo(world, video))
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

/** A video as Catalog answers it now: its channel as it is (Edit channel can rename Ada's), its editions, its counts. */
function catalogVideo(world: World, video: MockVideo): CatalogVideo {
  const channel = world.channels.find((c) => c.id === video.channel.id) ?? video.channel;
  const { views, likes } = world.stats.get(video.id) ?? NO_STATS;
  const onSale = editionsOnSale(world, video.id);
  return {
    ...video,
    channel: { ...channelRef(channel), subscribers: world.subscribers.get(channel.id) ?? 0 },
    cheapestEdition: onSale[0] ?? null,
    // The fewest copies left, then the cheaper (Catalog's `VideoQueries.WithEditionsAsync`).
    scarcestEdition: [...onSale].sort((a, b) => a.copiesLeft - b.copiesLeft || a.price - b.price)[0] ?? null,
    views,
    likes,
    // No reviews before Phase 8b.
    rating: null,
    ratingCount: 0,
  };
}

/** A card: no description, playlist or tags, and the channel without its subscribers (Catalog's `VideoSummary`). */
export const videoSummary = ({
  description: _description,
  playbackUrl: _playbackUrl,
  tags: _tags,
  channel,
  ...summary
}: CatalogVideo): MockCard => ({ ...summary, channel: channelRef(channel) });

/** A video's page: no edition, which the page reads from `/editions` (Catalog's `VideoDetails`). */
export const videoDetails = ({
  cheapestEdition: _cheapest,
  scarcestEdition: _scarcest,
  ...details
}: CatalogVideo): MockVideoDetails => details;

const isEditionFormat = (format: string): format is EditionFormat =>
  (EDITION_FORMATS as readonly string[]).includes(format);

/** A video's editions on sale as a card names them, among the formats Inventory sells, cheapest first. */
function editionsOnSale(world: World, videoId: string): EditionOnSale[] {
  return editionsOf(world, videoId).flatMap(({ onSale, format, price, copiesLeft }) =>
    onSale && isEditionFormat(format) ? [{ format, price, copiesLeft }] : [],
  );
}

/** Catalog's copy of an Inventory edition (`EditionView`): on sale while the sale has not ended and a copy is left. */
const catalogEdition = (e: CreatorEdition): Edition => ({
  id: e.id,
  format: e.format,
  price: e.price,
  copiesTotal: e.copiesTotal,
  copiesLeft: e.copiesLeft,
  onSale: e.endedAt === null && e.copiesLeft > 0,
});

/**
 * `GET /api/videos/{id}/editions`: Catalog's list, cheapest first, or undefined for a video that is not published (a
 * 404, the creator's own draft included). In the mock Catalog's copy never lags behind Inventory.
 */
export function catalogEditions(world: World, videoId: string): Edition[] | undefined {
  return catalogVideos(world).some((v) => v.id === videoId) ? editionsOf(world, videoId) : undefined;
}

/** Catalog's copy of a video's editions, cheapest first, whether or not the video is published. */
function editionsOf(world: World, videoId: string): Edition[] {
  const own = [...world.inventory.values()].filter((e) => e.videoId === videoId).map(catalogEdition);
  return [...(world.editions.get(videoId) ?? []), ...own].sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
}

/** The fewest copies left in any edition on sale: what `sort=scarce` orders by. Infinity when nothing is on sale. */
export const fewestCopiesLeft = (world: World, videoId: string): number =>
  Math.min(
    ...editionsOf(world, videoId)
      .filter((e) => e.onSale)
      .map((e) => e.copiesLeft),
  );

// --- Inventory: the creator's side of an edition. ---

/** An edition of another creator's video: Inventory refuses a write to it with `not-your-edition`, not a 404. */
export const isAnotherCreatorsEdition = (world: World, id: string): boolean =>
  [...world.editions.values()].some((editions) => editions.some((e) => e.id === id));

/** `GET /api/editions/{id}/copies`: one row per sold copy, by number, the first sold three days ago and one every hour. */
export function editionCopies(world: World, edition: CreatorEdition): EditionCopy[] {
  const first = Date.parse(edition.lockedAt ?? iso(world.now()));
  return Array.from({ length: edition.copiesSold }, (_, i) => ({
    number: i + 1,
    ownerId: `buyer-${String(i + 1).padStart(4, '0')}`,
    assignedAt: iso(first + i * 3600 * 1000),
  }));
}

/** A buyer reserves one copy, as Inventory's reserve does: one copy fewer, held, and the first reserve locks the edition. */
export function reserveCopy(world: World, edition: MockEdition): void {
  edition.copiesLeft--;
  edition.copiesHeld++;
  edition.lockedAt ??= iso(world.now());
}

/** A write's answer, Inventory's `EditionResponse`: the row without what only `GET /api/me/editions` shows. */
export const editionResponse = ({ copiesHeld: _held, createdAt: _created, ...edition }: MockEdition): CreatorEdition =>
  edition;

/** Inventory's sum of money: `decimal` there, so the mock rounds to cents where floating point would not. */
const cents = (amount: number) => Math.round(amount * 100) / 100;

/**
 * `GET /api/me/editions?videoId=`: the visitor's editions (of one video when `videoId` is given) with Inventory's
 * figures (`MyEditionResponse`), newest first, and their totals. Another creator's video matches nothing.
 */
export function myEditions(world: World, videoId?: string): MyEditions {
  const editions = [...world.inventory.values()]
    .filter((e) => videoId === undefined || e.videoId === videoId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id))
    .map((e): MyEdition => ({
      id: e.id,
      videoId: e.videoId,
      format: e.format,
      price: e.price,
      copiesTotal: e.copiesTotal,
      copiesLeft: e.copiesLeft,
      copiesHeld: e.copiesHeld,
      copiesSold: e.copiesSold,
      revenue: cents(e.copiesSold * e.price),
      state: e.endedAt !== null ? 'SaleEnded' : e.copiesLeft === 0 ? 'SoldOut' : 'OnSale',
      canChange: e.lockedAt === null && e.endedAt === null,
      createdAt: e.createdAt,
      lockedAt: e.lockedAt,
      endedAt: e.endedAt,
    }));
  return {
    editions,
    totals: {
      copiesSold: editions.reduce((sum, e) => sum + e.copiesSold, 0),
      revenue: cents(editions.reduce((sum, e) => sum + e.revenue, 0)),
    },
  };
}

/** `GET /api/me/videos` lists a video without its description (Catalog's `MyVideo`). */
export const myVideoSummary = ({ description: _description, ...video }: MockMyVideo): MyVideo => video;

/** `GET /api/me/videos/{id}` (Catalog's `MyVideoDetails`): a draft has no duration and no playlist yet. */
export function myVideoDetails(video: MockMyVideo): MyVideoDetails {
  const published = video.status === 'Published';
  return {
    ...video,
    durationSeconds: published ? 754 : 0,
    playbackUrl: published ? TEST_STREAM : null,
  };
}

// --- Orders: a paid order completes by itself, as the saga would complete it. ---

const PAYMENT_TAKES_MS = 3000;
const SHIPMENT_APPEARS_AFTER_MS = 4000;

/** The order as it is now: `Paying` becomes `Completed` three seconds after the mock checkout was paid. */
export function currentOrder(world: World, id: string): MockOrder | undefined {
  const order = world.orders.get(id);
  if (
    order &&
    !order.frozen &&
    order.status === 'Paying' &&
    order.paidAt &&
    world.now() - order.paidAt >= PAYMENT_TAKES_MS
  ) {
    order.status = 'Completed';
    order.copyNumber = 100 + world.nextId++;
    // A copy of the visitor's own edition: Inventory's confirm counts it as sold.
    const own = world.inventory.get(order.editionId);
    if (own) {
      own.copiesSold++;
      own.copiesHeld = Math.max(0, own.copiesHeld - 1);
    }
    world.copies.unshift({
      orderId: order.id,
      editionId: order.editionId,
      videoId: order.videoId,
      format: order.format,
      copyNumber: order.copyNumber,
      price: order.price,
      completedAt: iso(world.now()),
    });
  }
  return order;
}

// --- Shipments: the courier's trip is a function of the clock, so it needs no timer and never ends. ---

const TICK_MS = 2000;
const PREPARING_TICKS = 3;
const DRIVING_TICKS = 20;
const RESTING_TICKS = 6;
const TRIP_TICKS = PREPARING_TICKS + DRIVING_TICKS + RESTING_TICKS;

/** The courier's position at one tick of a trip: at the warehouse, on the straight line to the door, or at the door. */
function positionAt(tick: number, startedAt: number): Position {
  const driven = Math.min(1, Math.max(0, (tick - PREPARING_TICKS) / DRIVING_TICKS));
  const status: ShipmentStatus =
    tick < PREPARING_TICKS
      ? 'Preparing'
      : tick === PREPARING_TICKS
        ? 'PickedUp'
        : driven < 1
          ? 'InTransit'
          : 'Delivered';
  return {
    seq: tick,
    status,
    latitude: WAREHOUSE.latitude + (DESTINATION.latitude - WAREHOUSE.latitude) * driven,
    longitude: WAREHOUSE.longitude + (DESTINATION.longitude - WAREHOUSE.longitude) * driven,
    recordedAt: iso(startedAt + tick * TICK_MS),
  };
}

/** Where the looping trip is now: which tick, and when this round began. About a minute per round. */
function movingTrip(world: World): { tick: number; startedAt: number } {
  const elapsed = world.now();
  const round = TRIP_TICKS * TICK_MS;
  return { tick: Math.floor((elapsed % round) / TICK_MS), startedAt: elapsed - (elapsed % round) };
}

function shipment(
  id: string,
  orderId: string,
  copyNumber: number,
  videoId: string,
  path: Position[],
  createdAt: number,
): ShipmentDetails {
  const last = path.at(-1) ?? null;
  return {
    id,
    orderId,
    copyNumber,
    videoId,
    status: last?.status ?? 'Preparing',
    address: 'Alexanderplatz 1, 10178 Berlin',
    destination: DESTINATION,
    warehouse: WAREHOUSE,
    lastPosition: last,
    path,
    createdAt: iso(createdAt),
    pickedUpAt: path.find((p) => p.status === 'PickedUp')?.recordedAt ?? null,
    deliveredAt: path.find((p) => p.status === 'Delivered')?.recordedAt ?? null,
  };
}

/** Every shipment of the signed-in buyer, as it is now. */
export function shipments(world: World): ShipmentDetails[] {
  const { tick, startedAt } = movingTrip(world);
  const moving = Array.from({ length: tick + 1 }, (_, i) => positionAt(i, startedAt));
  const done = Array.from({ length: PREPARING_TICKS + DRIVING_TICKS + 1 }, (_, i) =>
    positionAt(i, world.now() - 12 * DAY),
  );
  const list = [
    // The courier that drives the same minute for ever: /shipments/moving.
    shipment('moving', 'completed-dvd', 63, 'v1', moving, startedAt),
    shipment('delivered', 'delivered-dvd', 9, 'v2', done, world.now() - 12 * DAY),
  ];
  // A DVD bought in this session gets a shipment a few seconds after it completes, as Delivery would create it.
  for (const order of world.orders.values()) {
    if (!order.frozen && order.format === 'Dvd' && order.status === 'Completed' && order.paidAt) {
      const since = world.now() - order.paidAt - PAYMENT_TAKES_MS - SHIPMENT_APPEARS_AFTER_MS;
      if (since >= 0) {
        const ticks = Math.min(PREPARING_TICKS + DRIVING_TICKS, Math.floor(since / TICK_MS));
        const createdAt = world.now() - since;
        const path = Array.from({ length: ticks + 1 }, (_, i) => positionAt(i, createdAt));
        list.unshift(shipment(`shipment-${order.id}`, order.id, order.copyNumber ?? 0, order.videoId, path, createdAt));
      }
    }
  }
  return list;
}

export const shipmentSummary = (s: ShipmentDetails): ShipmentSummary => ({
  id: s.id,
  orderId: s.orderId,
  copyNumber: s.copyNumber,
  videoId: s.videoId,
  status: s.status,
  createdAt: s.createdAt,
  deliveredAt: s.deliveredAt,
});

/** How often the hub looks for a new position to push. */
export const HUB_TICK_MS = TICK_MS;

// --- Uploads: Media's part of the studio. ---

const PROCESSING_TAKES_MS = 6000;

/** The upload as it is now: `Processing` ends six seconds after `complete`, as Published, or as Failed for a file named "broken". */
export function currentUpload(world: World, upload: MockUpload): MockUpload {
  if (upload.status === 'Processing' && upload.completedAt && world.now() - upload.completedAt >= PROCESSING_TAKES_MS) {
    const broken = upload.fileName.toLowerCase().includes('broken');
    upload.status = broken ? 'Failed' : 'Published';
    upload.failureReason = broken ? 'unreadable' : null;
    upload.updatedAt = iso(world.now());
    const video = world.myVideos.find((v) => v.id === upload.videoId);
    if (video && !broken) {
      video.status = 'Published';
      video.publishedAt = iso(world.now());
      video.thumbnailUrl = `/mock-media/covers/${video.id}.svg`;
    }
  }
  // Like Media: URLs for the parts S3 does not have yet, and only while the upload is still open.
  const have = new Set(upload.uploadedParts.map((p) => p.partNumber));
  upload.partUrls =
    upload.status === 'Uploading'
      ? Array.from({ length: upload.partCount }, (_, i) => i + 1)
          .filter((n) => !have.has(n))
          .map((n) => ({
            partNumber: n,
            url: `/mock-s3/${upload.id}/${n}`,
            size: Math.min(upload.partSize, upload.sizeBytes - (n - 1) * upload.partSize),
          }))
      : [];
  upload.partUrlsExpireAt = upload.status === 'Uploading' ? iso(world.now() + 15 * 60 * 1000) : null;
  return upload;
}

export function newUpload(world: World, videoId: string, fileName: string, sizeBytes: number): MockUpload {
  const upload: MockUpload = {
    id: `upload-${world.nextId++}`,
    videoId,
    fileName,
    sizeBytes,
    status: 'Uploading',
    failureReason: null,
    partSize: PART_SIZE,
    partCount: Math.max(1, Math.ceil(sizeBytes / PART_SIZE)),
    uploadedParts: [],
    partUrls: [],
    partUrlsExpireAt: null,
    createdAt: iso(world.now()),
    updatedAt: iso(world.now()),
  };
  // The latest upload of a video replaces the one before it, as `GET /api/me/uploads` lists one per video.
  for (const [id, old] of world.uploads) {
    if (old.videoId === videoId) {
      world.uploads.delete(id);
    }
  }
  world.uploads.set(upload.id, upload);
  return currentUpload(world, upload);
}

export const uploadSummary = (u: MockUpload): UploadSummary => ({
  id: u.id,
  videoId: u.videoId,
  fileName: u.fileName,
  sizeBytes: u.sizeBytes,
  status: u.status,
  failureReason: u.failureReason,
  createdAt: u.createdAt,
  updatedAt: u.updatedAt,
});
