import type { MyVideo, UploadStatus, UploadSummary } from '../../api/models';

/** What a studio row says it is: its upload's status, or Draft for a video with no upload. The keys of `UPLOAD_STATUS`. */
export type RowStatus = UploadStatus | 'Draft';

/** The statuses in the order the filter lists them: the way a video goes, then the two ways an upload stops. */
export const ROW_STATUSES: readonly RowStatus[] = [
  'Draft',
  'Uploading',
  'Processing',
  'Published',
  'Failed',
  'Expired',
];

/**
 * A row's one status, decided here and only here, so the chip, the filter and the counts never disagree: Uploading
 * while a run of this page is on its way (`running`), otherwise the latest upload's status, otherwise Draft.
 */
export function rowStatus(upload: UploadSummary | undefined, running: boolean): RowStatus {
  return running ? 'Uploading' : (upload?.status ?? 'Draft');
}

export type StudioSort = 'newest' | 'title';

/** The studio's list as the address asks for it: `/studio?status=Published&q=bread&sort=title`. */
export interface StudioFilters {
  /** One status, or `undefined` for every row. */
  status: RowStatus | undefined;
  /** What a title must contain, without the spaces around it; `''` is no search. */
  q: string;
  /** `newest` is the API's own order: created last, first. */
  sort: StudioSort;
}

/** The filters in `params`. A value the page does not know reads as absent, so a mistyped link shows every row. */
export function readFilters(params: URLSearchParams): StudioFilters {
  const status = params.get('status');
  return {
    status: ROW_STATUSES.find((known) => known === status),
    q: (params.get('q') ?? '').trim(),
    sort: params.get('sort') === 'title' ? 'title' : 'newest',
  };
}

/** The address of `filters`: only what is not a default, so `/studio` is every row, newest first. */
export function filtersToParams({ status, q, sort }: StudioFilters): Record<string, string> {
  const search = q.trim();
  return {
    ...(status && { status }),
    ...(search && { q: search }),
    ...(sort !== 'newest' && { sort }),
  };
}

/** A row of the list: the video and the status `rowStatus` gave it. */
export interface StatusedRow {
  video: MyVideo;
  status: RowStatus;
}

/** How many rows each choice of the status filter would show: counted after the search, before the status. */
export type StatusCounts = Record<RowStatus | 'all', number>;

export interface FilteredRows<T> {
  /** The rows to show, in the chosen order. */
  shown: T[];
  counts: StatusCounts;
}

/**
 * The rows `filters` asks for, and the count of each status. Both lists arrive whole from the API (no paging), so this
 * is the whole answer, not one page of it. `rows` is never reordered.
 */
export function filterRows<T extends StatusedRow>(
  rows: readonly T[],
  { status, q, sort }: StudioFilters,
): FilteredRows<T> {
  const search = q.trim().toLowerCase();
  const found = search ? rows.filter((row) => row.video.title.toLowerCase().includes(search)) : [...rows];

  const counts: StatusCounts = {
    all: found.length,
    Draft: 0,
    Uploading: 0,
    Processing: 0,
    Published: 0,
    Failed: 0,
    Expired: 0,
  };
  for (const row of found) {
    counts[row.status] += 1;
  }

  const chosen = status ? found.filter((row) => row.status === status) : found;
  // `toSorted` is `sort`'s copying version, and `sort` is stable since ECMAScript 2019, so titles that compare equal
  // keep the API's order: newest first.
  const shown =
    sort === 'title'
      ? chosen.toSorted((a, b) => a.video.title.localeCompare(b.video.title, undefined, { sensitivity: 'base' }))
      : chosen;
  return { shown, counts };
}
