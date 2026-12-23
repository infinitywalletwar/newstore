import type {
  Edition,
  MyCopy,
  MyVideo,
  Order,
  Position,
  ShipmentDetails,
  ShipmentStatus,
  ShipmentSummary,
  UploadState,
  UploadSummary,
  VideoDetails,
  Warehouse,
} from '../src/api/models';

// The mock API's data: what `npm run start:mock` serves instead of the services. It lives in memory, so restarting the
// dev server puts everything back. The types are the app's own (src/api/models.ts): a fixture that drifts from them
// fails `npm run build`.

const DAY = 24 * 3600 * 1000;
const PART_SIZE = 5 * 1024 * 1024;

export const WAREHOUSE: Warehouse = { name: 'newstore warehouse', latitude: 52.4836, longitude: 13.3897 };
const DESTINATION = { latitude: 52.5219, longitude: 13.4132 };

/** A public HLS test stream (it needs the internet), so the player has something real to play. */
const TEST_STREAM = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';

const CHANNELS = [
  { id: 'c-orbital', name: 'Orbital Kitchen', slug: 'orbital-kitchen' },
  { id: 'c-tape', name: 'Tape Garden', slug: 'tape-garden' },
  { id: 'c-north', name: 'North Window', slug: 'north-window' },
  { id: 'c-slow', name: 'Slow Machines', slug: 'slow-machines' },
];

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

export interface World {
  now: () => number;
  /** Every channel, the fixtures' and those opened since the start: a slug is taken once. */
  channels: { id: string; name: string; slug: string; description: string }[];
  videos: VideoDetails[];
  editions: Map<string, Edition[]>;
  orders: Map<string, MockOrder>;
  copies: MyCopy[];
  myVideos: MyVideo[];
  uploads: Map<string, MockUpload>;
  nextId: number;
}

const iso = (time: number) => new Date(time).toISOString();

function videoFixtures(now: number): VideoDetails[] {
  return TITLES.map((title, index) => {
    const id = `v${index + 1}`;
    return {
      id,
      title,
      description:
        'Filmed over one long week with a single camera. No narration and no music that was not in the room: only the work, start to finish. ' +
        'Numbered copies come with a printed insert signed by the crew.',
      durationSeconds: 95 + ((index * 337) % 2400),
      publishedAt: iso(now - (index * 1.7 + 0.2) * DAY),
      channel: CHANNELS[index % CHANNELS.length]!,
      // v5 and v11 are still without a picture; v8's picture is a broken link. The rest get a generated cover.
      thumbnailUrl:
        id === 'v5' || id === 'v11' ? null : id === 'v8' ? '/mock-media/missing.jpg' : `/mock-media/covers/${id}.svg`,
      // v5 is still being processed (no player); v8's playlist is missing (the player's error).
      playbackUrl: id === 'v5' ? null : id === 'v8' ? '/mock-media/missing/master.m3u8' : TEST_STREAM,
    };
  });
}

/** Which editions a video has follows its number, so every case is one click away. */
function editionFixtures(videos: VideoDetails[]): Map<string, Edition[]> {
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

function studioFixtures(now: number): { myVideos: MyVideo[]; uploads: Map<string, MockUpload> } {
  const video = (id: string, title: string, status: string, published: boolean): MyVideo => ({
    id,
    title,
    status,
    createdAt: iso(now - 3 * DAY),
    publishedAt: published ? iso(now - 2 * DAY) : null,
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
  // One row in every state the studio shows.
  const myVideos = [
    video('s-draft', 'A Draft Without a File', 'Draft', false),
    video('s-uploading', 'Half an Upload (resume it with any 15 MB file named s-uploading.mp4)', 'Draft', false),
    video('s-processing', 'Being Converted Forever', 'Draft', false),
    video('s-published', 'Sourdough in Zero Gravity', 'Published', true),
    video('s-failed', 'Not Really a Video', 'Draft', false),
    video('s-expired', 'An Upload That Was Cancelled', 'Draft', false),
  ];
  const uploads = [
    upload('s-uploading', 'Uploading', { uploadedParts: [{ partNumber: 1, eTag: '"mock-1"', size: PART_SIZE }] }),
    // No completedAt, so it never leaves Processing: the studio's polling can be watched.
    upload('s-processing', 'Processing'),
    upload('s-published', 'Published'),
    upload('s-failed', 'Failed', { failureReason: 'unsupported-format' }),
    upload('s-expired', 'Expired'),
  ];
  return { myVideos, uploads: new Map(uploads.map((u) => [u.id, u])) };
}

export function createWorld(now: () => number = Date.now): World {
  const start = now();
  const videos = videoFixtures(start);
  return {
    now,
    channels: CHANNELS.map((c) => ({ ...c, description: '' })),
    videos,
    editions: editionFixtures(videos),
    orders: orderFixtures(start),
    copies: copyFixtures(start),
    ...studioFixtures(start),
    nextId: 1,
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
