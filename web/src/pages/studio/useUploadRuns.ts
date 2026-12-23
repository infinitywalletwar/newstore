import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/endpoints';
import type { UploadSummary } from '../../api/models';
import { queries } from '../../api/queries';
import { uploadErrorMessage } from './messages';
import { resume, upload, type Progress } from './uploader';

/** What the page knows about a video's upload beyond the list: a run on its way here, its error, a cancel. */
export interface RowRun {
  /** A run is on its way in this page: the bytes sent so far and the file's size. */
  progress?: { sent: number; total: number };
  /** Why the last run or cancel of this row failed. */
  error?: string;
  /** The cancel's `DELETE` is on its way. */
  cancelling?: boolean;
}

type Send = (progress: Progress, signal: AbortSignal) => Promise<unknown>;

/**
 * The uploads this page runs: one at most per video, each with its own `AbortController`. A run's signal ends when the
 * creator cancels that upload or when the page goes away; the parts already on S3 stay, so the upload can be resumed
 * later. After the page has gone, nothing is shown or read again: an aborted run returns before its reload, and
 * invalidating a query nobody observes only marks it stale (`refetchType` is `'active'` by default).
 */
export function useUploadRuns() {
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<Record<string, RowRun>>({});
  const controllers = useRef(new Map<string, AbortController>());

  useEffect(() => {
    const running = controllers.current;
    return () => {
      for (const controller of running.values()) {
        controller.abort();
      }
      running.clear();
    };
  }, []);

  const patch = (videoId: string, change: RowRun) =>
    setRows((all) => ({ ...all, [videoId]: { ...all[videoId], ...change } }));
  const reloadUploads = () => queryClient.invalidateQueries({ queryKey: queries.myUploads().queryKey });

  /**
   * `listed` says whether the list already has this run's upload. A resumed one is there. A new one is not: Media
   * creates it when the run starts, and the uploader's first report comes right after that. The list is read again
   * then, so the row learns the upload's id and offers Cancel while the file is still going up.
   */
  async function run(videoId: string, total: number, listed: boolean, send: Send): Promise<void> {
    const own = new AbortController();
    controllers.current.set(videoId, own);
    patch(videoId, { progress: { sent: 0, total }, error: undefined });
    try {
      await send((sent, size) => {
        if (!listed) {
          listed = true;
          void reloadUploads();
        }
        patch(videoId, { progress: { sent, total: size } });
      }, own.signal);
    } catch (error) {
      // A cancel or leaving the page is the creator's own choice, not a failure to show.
      if (!own.signal.aborted) {
        patch(videoId, { error: uploadErrorMessage(error) });
      }
    }
    if (controllers.current.get(videoId) === own) {
      controllers.current.delete(videoId);
    }
    if (own.signal.aborted) {
      return; // After a cancel, `cancel` reloads the uploads and clears the progress.
    }
    // The progress stays until the list has the upload's new status, so the row never offers a file in between.
    await reloadUploads();
    patch(videoId, { progress: undefined });
  }

  /**
   * Ends an upload the creator no longer wants (`DELETE /api/uploads/{id}`, which leaves it `Expired`: the status that
   * offers a new file). A run on its way is aborted first, so no part PUT goes on after the upload is gone.
   */
  async function cancel(current: UploadSummary): Promise<void> {
    const { videoId } = current;
    controllers.current.get(videoId)?.abort();
    patch(videoId, { error: undefined, cancelling: true });
    try {
      await api.uploads.cancel(current.id);
    } catch {
      patch(videoId, { error: 'Could not cancel this upload. Try again.' });
    }
    await reloadUploads();
    patch(videoId, { progress: undefined, cancelling: false });
  }

  return {
    rows,
    upload: (videoId: string, file: File) =>
      void run(videoId, file.size, false, (progress, signal) => upload(videoId, file, progress, signal)),
    resume: (current: UploadSummary, file: File) =>
      void run(current.videoId, file.size, true, (progress, signal) => resume(current, file, progress, signal)),
    cancel: (current: UploadSummary) => void cancel(current),
  };
}
