import { screen } from '@testing-library/react';
import type { CreatorEdition, MyEdition, MyVideoDetails, UploadStatus, UploadSummary } from '../../api/models';
import { fakeApi, json } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { ManageVideoPage } from './ManageVideoPage';

// What the tests of the management page share: the routes, an edition in every state, and the page rendered at
// `/studio/videos/v1` with the fake API answering for it. Imported by the tests only.

export const MY_VIDEO = (id = 'v1') => `GET /api/me/videos/${id}`;
/** Matched without its query string: a test reads `videoId` from the recorded call. */
export const MY_EDITIONS = 'GET /api/me/editions';
export const UPLOADS = 'GET /api/me/uploads';
export const PATCH_VIDEO = (id = 'v1') => `PATCH /api/videos/${id}`;
export const CREATE = 'POST /api/editions';
export const CHANGE = (id: string) => `PATCH /api/editions/${id}`;
export const END_SALE = (id: string) => `POST /api/editions/${id}/end-sale`;
export const COPIES = (id: string) => `GET /api/editions/${id}/copies`;

export const CREATED_AT = '2026-12-10T09:00:00Z';
export const LOCKED_AT = '2026-12-19T10:00:00Z';
export const ENDED_AT = '2026-12-21T16:30:00Z';

/** Catalog's `GET /api/me/videos/{id}`: one of the creator's videos, a draft included. */
export const myVideo = (over: Partial<MyVideoDetails> = {}): MyVideoDetails => ({
  id: 'v1',
  title: 'Bread Proofing on the Night Shift',
  description: 'Dough that rises while the bakery sleeps.',
  status: 'Published',
  createdAt: '2026-12-01T09:00:00Z',
  publishedAt: '2026-12-02T09:00:00Z',
  durationSeconds: 754,
  thumbnailUrl: null,
  playbackUrl: null,
  ...over,
});

/** The latest upload of `v1`, as Media lists it. */
export const upload = (status: UploadStatus): UploadSummary => ({
  id: 'up1',
  videoId: 'v1',
  fileName: 'bread.mp4',
  sizeBytes: 1024,
  status,
  failureReason: status === 'Failed' ? 'unreadable' : null,
  createdAt: '2026-12-01T09:05:00Z',
  updatedAt: '2026-12-01T09:06:00Z',
});

/** One edition as Inventory's `GET /api/me/editions` lists it. */
export const edition = (id: string, over: Partial<MyEdition> = {}): MyEdition => ({
  id,
  videoId: 'v1',
  format: 'Digital',
  price: 4.99,
  copiesTotal: 1000,
  copiesLeft: 1000,
  copiesHeld: 0,
  copiesSold: 0,
  revenue: 0,
  state: 'OnSale',
  canChange: true,
  createdAt: CREATED_AT,
  lockedAt: null,
  endedAt: null,
  ...over,
});

/** Nobody reserved a copy: the price and the copies can change. */
export const OPEN = edition('e-open');
/** 37 sold and 3 held by buyers who have not paid yet. */
export const LOCKED = edition('e-locked', {
  format: 'Dvd',
  price: 19.99,
  copiesTotal: 100,
  copiesLeft: 60,
  copiesHeld: 3,
  copiesSold: 37,
  revenue: 739.63,
  canChange: false,
  lockedAt: LOCKED_AT,
});
/** Every copy sold while the sale still runs. */
export const SOLD_OUT = edition('e-sold-out', {
  format: 'Dvd',
  price: 49,
  copiesTotal: 10,
  copiesLeft: 0,
  copiesSold: 10,
  revenue: 490,
  state: 'SoldOut',
  canChange: false,
  lockedAt: LOCKED_AT,
});
/** Ended by the creator after 12 of 50, with one buyer still paying for a copy reserved before the end. */
export const ENDED = edition('e-ended', {
  price: 2.5,
  copiesTotal: 50,
  copiesLeft: 0,
  copiesHeld: 1,
  copiesSold: 12,
  revenue: 30,
  state: 'SaleEnded',
  canChange: false,
  lockedAt: LOCKED_AT,
  endedAt: ENDED_AT,
});

/** Inventory's answer to `GET /api/me/editions`: the editions and their totals, summed as Inventory sums them. */
export const myEditions = (editions: MyEdition[]) =>
  json({
    editions,
    totals: {
      copiesSold: editions.reduce((sum, e) => sum + e.copiesSold, 0),
      revenue: Math.round(editions.reduce((sum, e) => sum + e.revenue, 0) * 100) / 100,
    },
  });

/** What Inventory answers to a write (`EditionResponse`): no held copies, no revenue, no state. */
export const writeAnswer = (e: MyEdition): CreatorEdition => ({
  id: e.id,
  videoId: e.videoId,
  creatorId: 'u1',
  format: e.format,
  price: e.price,
  copiesTotal: e.copiesTotal,
  copiesLeft: e.copiesLeft,
  copiesSold: e.copiesSold,
  lockedAt: e.lockedAt,
  endedAt: e.endedAt,
});

/** The fake API for the creator's published video `v1`: Catalog answers for the video, Inventory lists `editions`. */
export function fakeStudio(editions: MyEdition[] = [OPEN, LOCKED, SOLD_OUT, ENDED], video = myVideo()) {
  const api = fakeApi();
  api.on(MY_VIDEO(video.id), json(video));
  api.on(MY_EDITIONS, myEditions(editions));
  return api;
}

export const renderManage = (id = 'v1') =>
  renderPage(<ManageVideoPage />, { path: '/studio/videos/:id', route: `/studio/videos/${id}` });

/** The row of an edition, once it is on the page. */
export async function rowOf(id: string): Promise<HTMLElement> {
  const rows = await screen.findAllByTestId('creator-edition');
  const row = rows.find((r) => r.dataset.editionId === id);
  if (!row) {
    throw new Error(`No row for edition ${id}; the rows are ${rows.map((r) => r.dataset.editionId).join(', ')}.`);
  }
  return row;
}

/** Every method and path called so far, in order. */
export const callsOf = (api: ReturnType<typeof fakeApi>) => api.requests.map((r) => `${r.method} ${r.path}`);
