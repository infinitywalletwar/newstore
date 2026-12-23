import { describe, expect, it } from 'vitest';
import type { MyVideo, UploadSummary } from '../../api/models';
import { filterRows, filtersToParams, readFilters, rowStatus, type RowStatus, type StudioFilters } from './filters';

const upload = (status: UploadSummary['status']): UploadSummary => ({
  id: 'u1',
  videoId: 'v1',
  fileName: 'a.mp4',
  sizeBytes: 25,
  status,
  failureReason: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

/** A row as the page builds it: the video and its one status. The list is in the API's order, newest first. */
const row = (id: string, title: string, status: RowStatus) => ({
  video: { id, title, status: 'Draft', createdAt: '', publishedAt: null, thumbnailUrl: null } satisfies MyVideo,
  status,
});
const ROWS = [
  row('v5', 'Rye at dawn', 'Published'),
  row('v4', 'BREAD FOR TWO', 'Draft'),
  row('v3', 'Apple Pie', 'Failed'),
  row('v2', 'Bread Proofing', 'Published'),
  row('v1', 'bread for two', 'Processing'),
];
const ids = (rows: readonly { video: MyVideo }[]) => rows.map((r) => r.video.id);
const NONE: StudioFilters = { status: undefined, q: '', sort: 'newest' };

describe('studio filters', () => {
  it('A_rows_status_is_the_run_then_the_upload_then_draft', () => {
    // A run of this page is on its way: Uploading, whatever the list says.
    expect(rowStatus(upload('Failed'), true)).toBe('Uploading');
    expect(rowStatus(undefined, true)).toBe('Uploading');
    // Otherwise the latest upload's status.
    expect(rowStatus(upload('Processing'), false)).toBe('Processing');
    expect(rowStatus(upload('Expired'), false)).toBe('Expired');
    // No upload at all: a draft without a file.
    expect(rowStatus(undefined, false)).toBe('Draft');
  });

  it('Reads_the_filters_from_the_address_and_ignores_unknown_values', () => {
    const read = (search: string) => readFilters(new URLSearchParams(search));

    expect(read('')).toEqual(NONE);
    expect(read('status=Published&q=bread&sort=title')).toEqual({ status: 'Published', q: 'bread', sort: 'title' });
    // The spaces around the search are not part of it; only spaces is no search.
    expect(read('q=%20%20bread%20')).toEqual({ ...NONE, q: 'bread' });
    expect(read('q=%20%20')).toEqual(NONE);
    // A value the page does not know reads as absent, the case of a status included.
    expect(read('status=published&sort=oldest')).toEqual(NONE);
    expect(read('status=All&sort=newest')).toEqual(NONE);
  });

  it('Writes_only_what_is_not_a_default', () => {
    expect(filtersToParams(NONE)).toEqual({});
    expect(filtersToParams({ status: 'Failed', q: 'zzz', sort: 'title' })).toEqual({
      status: 'Failed',
      q: 'zzz',
      sort: 'title',
    });
    expect(filtersToParams({ ...NONE, q: '  rye ' })).toEqual({ q: 'rye' });
    expect(filtersToParams({ ...NONE, q: '   ' })).toEqual({});
  });

  it('Search_matches_the_title_whatever_the_case', () => {
    expect(ids(filterRows(ROWS, { ...NONE, q: 'bread' }).shown)).toEqual(['v4', 'v2', 'v1']);
    expect(ids(filterRows(ROWS, { ...NONE, q: 'FOR T' }).shown)).toEqual(['v4', 'v1']);
    expect(ids(filterRows(ROWS, { ...NONE, q: ' pie ' }).shown)).toEqual(['v3']);
    expect(filterRows(ROWS, { ...NONE, q: 'zeppelin' }).shown).toEqual([]);
  });

  it('Title_sort_is_a_to_z_and_newest_keeps_the_apis_order', () => {
    expect(ids(filterRows(ROWS, NONE).shown)).toEqual(['v5', 'v4', 'v3', 'v2', 'v1']);
    // A to Z whatever the case; the two titles that differ only in case keep the newest first.
    expect(ids(filterRows(ROWS, { ...NONE, sort: 'title' }).shown)).toEqual(['v3', 'v4', 'v1', 'v2', 'v5']);
    // The page's own list is never reordered in place.
    expect(ids(ROWS)).toEqual(['v5', 'v4', 'v3', 'v2', 'v1']);
  });

  it('Counts_follow_the_search_and_not_the_status_filter', () => {
    const all = filterRows(ROWS, { ...NONE, status: 'Published' });
    expect(ids(all.shown)).toEqual(['v5', 'v2']);
    // Each count is what choosing that status would show; a status with none is 0.
    expect(all.counts).toEqual({
      all: 5,
      Draft: 1,
      Uploading: 0,
      Processing: 1,
      Published: 2,
      Failed: 1,
      Expired: 0,
    });

    const searched = filterRows(ROWS, { ...NONE, status: 'Published', q: 'bread' });
    expect(ids(searched.shown)).toEqual(['v2']);
    expect(searched.counts).toEqual({
      all: 3,
      Draft: 1,
      Uploading: 0,
      Processing: 1,
      Published: 1,
      Failed: 0,
      Expired: 0,
    });
  });
});
