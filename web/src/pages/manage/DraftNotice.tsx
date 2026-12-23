import { useIsFetching, useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { MyVideo, UploadStatus } from '../../api/models';
import { queries } from '../../api/queries';
import { Button, buttonClass } from '../../ui/Button';
import { RefreshIcon, UploadIcon } from '../../ui/icons';
import { EmptyState } from '../../ui/States';

/** Inventory's rule, in every message: "Publish the video before you create editions of it: a draft cannot be sold." */
const RULE = 'A draft cannot be sold.';
const THEN = 'Then you can create its editions here.';

interface Message {
  title: string;
  description: string;
  /** What the studio's link says, or null when there is nothing to do there: the page offers to look again instead. */
  studio: string | null;
}

/** What stands between this draft and its first edition, by its latest upload (`undefined`: it has none). */
const MESSAGES: Record<UploadStatus | 'None', Message> = {
  None: {
    title: 'This video has no file yet.',
    description: `${RULE} Upload its file in the studio: the video is published once the file is processed. ${THEN}`,
    studio: 'Upload it in the studio',
  },
  Uploading: {
    title: 'Its upload stopped partway.',
    description: `${RULE} Choose the same file again in the studio to go on; the video is published once the file is processed. ${THEN}`,
    studio: 'Resume it in the studio',
  },
  Processing: {
    title: 'Its file is being converted.',
    description: `${RULE} The video is published by itself when the conversion is done. ${THEN}`,
    studio: null,
  },
  // Media has published the upload; Catalog publishes the video when it has consumed that event (ADR 0019).
  Published: {
    title: 'Its file is ready; the video is being published.',
    description: `${RULE} The catalog publishes the video a moment after its file is processed. ${THEN}`,
    studio: null,
  },
  Failed: {
    title: 'Its file could not be processed.',
    description: `${RULE} The studio says what was wrong with the file. Upload another one there; the video is published once it is processed.`,
    studio: 'Upload another in the studio',
  },
  Expired: {
    title: 'Its upload ended before it finished.',
    description: `${RULE} Upload the file again in the studio: the video is published once it is processed. ${THEN}`,
    studio: 'Upload it in the studio',
  },
};

/** Until the uploads are here, and when they did not load: true of every draft, and no error of its own. */
const GENERAL: Message = {
  title: 'Publish this video to sell copies of it.',
  description: `${RULE} The video is published once its file is uploaded and processed. ${THEN}`,
  studio: 'Open the studio',
};

/**
 * Why a draft has no editions, and what the creator does next. Catalog says only "Draft"; what the draft waits for is in
 * its latest upload, which Media lists (`GET /api/me/uploads`, usually cached by the studio the creator came from). So
 * a draft whose file is being converted is not told to upload it, and one whose file is ready, in the moment before
 * Catalog publishes it, is told to look again instead of being sent back to the studio.
 *
 * `onCheckAgain` reads the video again; this reads the uploads again with it.
 */
export function DraftNotice({ video, onCheckAgain }: { video: MyVideo; onCheckAgain: () => Promise<unknown> }) {
  const uploads = useQuery(queries.myUploads());
  const upload = uploads.data?.find((u) => u.videoId === video.id);
  const message = uploads.data ? MESSAGES[upload?.status ?? 'None'] : GENERAL;
  const checking = useIsFetching({ queryKey: queries.myVideo(video.id).queryKey }) > 0 || uploads.isFetching;

  const action: ReactNode =
    message.studio === null ? (
      <Button
        loading={checking}
        leading={<RefreshIcon className="size-4" />}
        onClick={() => void Promise.all([onCheckAgain(), uploads.refetch()])}
      >
        Check again
      </Button>
    ) : (
      <Link to="/studio" className={buttonClass()}>
        {message.studio}
      </Link>
    );

  return (
    <div data-testid="manage-draft" className="mt-10">
      <EmptyState
        icon={<UploadIcon className="size-6" />}
        title={message.title}
        description={message.description}
        action={action}
      />
    </div>
  );
}
