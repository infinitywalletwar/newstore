import { useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { filtersToParams, readFilters, type RowStatus, type StudioFilters, type StudioSort } from './filters';

/** What this page puts in a navigation's `state` when the search box changed the address. */
interface TypedState {
  typed?: boolean;
}

const NO_FILTERS: StudioFilters = { status: undefined, q: '', sort: 'newest' };

/**
 * The studio's filters, kept in the address: `/studio?status=Published&q=bread&sort=title` is a list anyone can reload
 * or share. Every change replaces the address instead of adding to it, so the back button leaves the studio and does
 * not undo a filter, and only what is not a default is written.
 *
 * The search box keeps its own text, as the home page's does: a controlled input cannot wait for a navigation, and the
 * address holds the search without the spaces around it, which the box must keep while the creator types. When the
 * address changes some other way (Clear filters), the box follows it.
 */
export function useStudioFilters() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const filters = readFilters(params);

  const [text, setText] = useState(filters.q);
  const [seenQ, setSeenQ] = useState(filters.q);
  if (filters.q !== seenQ) {
    setSeenQ(filters.q);
    if (!(location.state as TypedState | null)?.typed) {
      setText(filters.q);
    }
  }

  const write = (next: StudioFilters, state?: TypedState) =>
    setParams(filtersToParams(next), {
      replace: true,
      state,
      // The route's guard ran when the studio was entered. React Router runs a loader again when the search changes,
      // unless told otherwise; a filter is no new visit, and after a session ended it would send the creator to the
      // sign-in in the middle of an upload.
      defaultShouldRevalidate: false,
    });

  return {
    filters,
    /** What the search box shows. */
    text,
    /** A status or a search hides rows; the sort only orders them. */
    filtered: filters.status !== undefined || filters.q !== '',
    search: (value: string) => {
      setText(value);
      write({ ...filters, q: value }, { typed: true });
    },
    setStatus: (status: RowStatus | undefined) => write({ ...filters, status }),
    setSort: (sort: StudioSort) => write({ ...filters, sort }),
    /** Back to `/studio`: every video, newest first. */
    clear: () => {
      setText('');
      write(NO_FILTERS);
    },
  };
}
