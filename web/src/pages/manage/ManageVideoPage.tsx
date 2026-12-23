import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { isStatus } from '../../api/http';
import { queries } from '../../api/queries';
import { session, useSession } from '../../auth/session';
import { Button, buttonClass } from '../../ui/Button';
import { FilmIcon, UploadIcon } from '../../ui/icons';
import { NARROW_PAGE } from '../../ui/layout';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../ui/States';
import { Editions } from './Editions';
import { EditionRowSkeleton } from './EditionRow';
import { PUBLISHED, StudioBackLink, VideoHeader, VideoHeaderSkeleton } from './VideoHeader';

/**
 * One of the creator's videos, managed: its status and its editions (create, change, end the sale, the sold copies).
 *
 * There is no call for one of my videos, so the page finds it in `GET /api/me/videos`, which the studio has usually
 * cached. A video that is not there is not the creator's to manage, and nothing else is asked. A draft cannot be sold,
 * so its page asks nothing more either (Catalog would answer 404 for its editions) and says what to do instead.
 */
export function ManageVideoPage() {
  const { id = '' } = useParams();
  const videos = useQuery(queries.myVideos());
  const video = videos.data?.find((v) => v.id === id);

  if (videos.isPending) {
    return (
      <div className={NARROW_PAGE}>
        <title>Manage video · newstore</title>
        <StudioBackLink />
        <div role="status" aria-label="Loading the video">
          <VideoHeaderSkeleton />
          <div className="mt-10 flex flex-col gap-3">
            <Skeleton className="mb-2 h-6 w-28" />
            <EditionRowSkeleton />
            <EditionRowSkeleton />
          </div>
        </div>
      </div>
    );
  }
  // Only a first read that failed: a later one keeps the list it had.
  if (videos.data === undefined) {
    return (
      <div className={NARROW_PAGE}>
        <title>Manage video · newstore</title>
        <NotLoaded error={videos.error} onRetry={() => void videos.refetch()} retrying={videos.isFetching} />
      </div>
    );
  }
  if (!video) {
    return (
      <div data-testid="manage-not-found" className={NARROW_PAGE}>
        <title>No such video · newstore</title>
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="No such video in your studio."
          titleAs="h1"
          description="There is no video of yours at this address. Your videos are all listed in the studio."
          action={
            <Link to="/studio" className={buttonClass()}>
              Back to the studio
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className={NARROW_PAGE}>
      <title>{`Manage ${video.title} · newstore`}</title>
      <VideoHeader video={video} />
      {video.status === PUBLISHED ? (
        <Editions video={video} />
      ) : (
        <div data-testid="manage-draft" className="mt-10">
          <EmptyState
            icon={<UploadIcon className="size-6" />}
            title="Publish this video to sell copies of it."
            description="A draft cannot be sold. The video is published once its file is uploaded and processed; then you can create its editions here."
            action={
              <Link to="/studio" className={buttonClass()}>
                Upload it in the studio
              </Link>
            }
          />
        </div>
      )}
    </div>
  );
}

/** Why there is no video to show: the session is gone, or the studio's list did not load. */
function NotLoaded({ error, onRetry, retrying }: { error: Error; onRetry: () => void; retrying: boolean }) {
  const { notice } = useSession();
  if (isStatus(error, 401)) {
    return (
      <EmptyState
        icon={<FilmIcon className="size-6" />}
        title="Sign in to manage your videos."
        titleAs="h1"
        description="A video is managed by the account that created it."
        // When the session ended, the shell's notice says so and has its own Sign in; the page adds neither.
        action={notice ? undefined : <Button onClick={() => session.signIn()}>Sign in</Button>}
      />
    );
  }
  return (
    <ErrorState
      title="Could not load your videos."
      titleAs="h1"
      description="The studio did not answer. It is usually back in a moment."
      onRetry={onRetry}
      retrying={retrying}
    />
  );
}
