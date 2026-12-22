import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { api } from '../../api/endpoints';
import { queries } from '../../api/queries';
import { anyProcessing, leftProcessing, pollDelay } from './polling';

/**
 * The latest upload of each video (`GET /api/me/uploads`), read again while one of them is `Processing`.
 *
 * Polling is the query's `refetchInterval`, as a function of the query. TanStack Query calls it again whenever the
 * query's state changes (`onQueryUpdate` in its `QueryObserver`), so it decides after every answer, a failed one
 * included: a failed read keeps the last list (the query keeps its data) and the polling goes on. Leaving the page
 * stops it: the query loses its only observer, which clears the timer.
 */
export function useMyUploads() {
  const queryClient = useQueryClient();
  // When this page started waiting for the worker: the first answer in which an upload was Processing.
  const waitingSince = useRef<number | undefined>(undefined);
  return useQuery({
    ...queries.myUploads(),
    // The answer is where a status change shows, once per answer: an upload that leaves Processing for good gave its
    // video a new status and thumbnail in Catalog, so the videos are read again.
    queryFn: async ({ signal }) => {
      const before = queryClient.getQueryData(queries.myUploads().queryKey);
      const uploads = await api.me.uploads(signal);
      if (leftProcessing(before, uploads)) {
        void queryClient.invalidateQueries({ queryKey: queries.myVideos().queryKey });
      }
      return uploads;
    },
    refetchInterval: (query) => {
      if (!anyProcessing(query.state.data)) {
        waitingSince.current = undefined;
        return false;
      }
      // A success stamps `dataUpdatedAt` and a failure `errorUpdatedAt`: the larger one is the latest answer.
      const answeredAt = Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt);
      waitingSince.current ??= answeredAt;
      return pollDelay(answeredAt - waitingSince.current);
    },
    // The Angular page polled whatever the tab's visibility, and a creator often waits on another tab.
    refetchIntervalInBackground: true,
  });
}
