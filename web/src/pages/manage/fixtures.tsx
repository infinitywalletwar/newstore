import { screen } from '@testing-library/react';
import type { CreatorEdition, Edition, MyVideo, UploadStatus, UploadSummary } from '../../api/models';
import { fakeApi, json } from '../../test/fake-api';
import { renderPage } from '../../test/render';
import { ManageVideoPage } from './ManageVideoPage';

// What the tests of the management page share: the routes, an edition in every state, and the page rendered at
// `/studio/videos/v1` with the fake API answering for it. Imported by the tests only.

export const VIDEOS = 'GET /api/me/videos';
export const UPLOADS = 'GET /api/me/uploads';
export const LIST = 'GET /api/videos/v1/editions';
export const CREATE = 'POST /api/editions';
export const EDITION = (id: string) => `GET /api/editions/${id}`;
export const CHANGE = (id: string) => `PATCH /api/editions/${id}`;
export const END_SALE = (id: string) => `POST /api/editions/${id}/end-sale`;
export const COPIES = (id: string) => `GET /api/editions/${id}/copies`;

export const LOCKED_AT = '2026-12-19T10:00:00Z';
export const ENDED_AT = '2026-12-21T16:30:00Z';

export const myVideo = (over: Partial<MyVideo> = {}): MyVideo => ({
  id: 'v1',
  title: 'Bread Proofing on the Night Shift',
  status: 'Published',
  createdAt: '2026-12-01T09:00:00Z',
  publishedAt: '2026-12-02T09:00:00Z',
  thumbnailUrl: null,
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

export const edition = (id: string, over: Partial<CreatorEdition> = {}): CreatorEdition => ({
  id,
  videoId: 'v1',
  creatorId: 'u1',
  format: 'Digital',
  price: 4.99,
  copiesTotal: 1000,
  copiesLeft: 1000,
  copiesSold: 0,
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
  copiesSold: 37,
  lockedAt: LOCKED_AT,
});
/** Every copy sold while the sale still runs. */
export const SOLD_OUT = edition('e-sold-out', {
  format: 'Dvd',
  price: 49,
  copiesTotal: 10,
  copiesLeft: 0,
  copiesSold: 10,
  lockedAt: LOCKED_AT,
});
/** Ended by the creator after 12 of 50. */
export const ENDED = edition('e-ended', {
  price: 2.5,
  copiesTotal: 50,
  copiesLeft: 0,
  copiesSold: 12,
  lockedAt: LOCKED_AT,
  endedAt: ENDED_AT,
});

/** Catalog's copy of an edition, as `GET /api/videos/{id}/editions` lists it (`EditionView`). */
export const listed = (e: CreatorEdition): Edition => ({
  id: e.id,
  format: e.format,
  price: e.price,
  copiesTotal: e.copiesTotal,
  copiesLeft: e.copiesLeft,
  onSale: e.endedAt === null && e.copiesLeft > 0,
});

/**
 * The fake API for the creator's published video `v1` (and a draft of theirs beside it): Catalog lists `editions` and
 * Inventory answers each of them.
 */
export function fakeStudio(editions: CreatorEdition[] = [OPEN, LOCKED, SOLD_OUT, ENDED], video = myVideo()) {
  const api = fakeApi();
  api.on(VIDEOS, json([myVideo({ id: 'v0', title: 'A Draft Without a File', status: 'Draft' }), video]));
  api.on(LIST, json(editions.map(listed)));
  for (const e of editions) {
    api.on(EDITION(e.id), json(e));
  }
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
