import { useState } from 'react';
import { Link } from 'react-router';
import type { MyVideoDetails } from '../../api/models';
import { Button, buttonClass } from '../../ui/Button';
import { cx } from '../../ui/cx';
import { formatDate } from '../../ui/format';
import { ArrowRightIcon } from '../../ui/icons';
import { BackLink } from '../../ui/PageHeader';
import { Skeleton } from '../../ui/Skeleton';
import { StatusChip, UPLOAD_STATUS } from '../../ui/StatusChip';
import { VideoCover } from '../../ui/VideoCover';
import { EditVideoDialog } from './EditVideoDialog';

/** Catalog's status of a video that can be watched and sold; any other is a draft (`MyVideoDetails.status`). */
export const PUBLISHED = 'Published';

/** The cover's width: the same in the header and in its skeleton. */
const COVER = 'w-28 shrink-0 sm:w-48 lg:w-56';
const BACK = { to: '/studio', label: 'Studio' };

/**
 * Which video this is: the way back to the studio, the cover, the title as the page's `<h1>`, Catalog's status in the
 * studio's colours and the description, with Edit for the title and the description. A published video also links to
 * its public page; a draft has none (Catalog answers 404).
 */
export function VideoHeader({ video }: { video: MyVideoDetails }) {
  const published = video.status === PUBLISHED;
  const [editing, setEditing] = useState(false);
  const { tone } = UPLOAD_STATUS[published ? 'Published' : 'Draft'];
  const date = published && video.publishedAt ? video.publishedAt : video.createdAt;
  return (
    <>
      <StudioBackLink />
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 items-start gap-4 sm:items-center sm:gap-6">
          <VideoCover src={video.thumbnailUrl} seed={video.id} className={COVER} />
          <div className="min-w-0">
            <StatusChip data-testid="manage-status" tone={tone}>
              {video.status}
            </StatusChip>
            <h1 className="mt-2 text-2xl font-bold tracking-tight [overflow-wrap:anywhere] text-ink sm:text-3xl">
              {video.title}
            </h1>
            <p className="mt-1.5 text-sm text-ink-muted">
              {published ? 'Published' : 'Created'}{' '}
              <time dateTime={date} className="tabular">
                {formatDate(date)}
              </time>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button data-testid="edit-video" className="flex-1 sm:flex-none" onClick={() => setEditing(true)}>
            Edit video
          </Button>
          {published && (
            <Link
              data-testid="view-video-link"
              to={`/videos/${video.id}`}
              className={cx(buttonClass(), 'flex-1 sm:flex-none')}
            >
              View public page
              <ArrowRightIcon className="size-4" />
            </Link>
          )}
        </div>
      </header>
      {editing && <EditVideoDialog video={video} published={published} onClose={() => setEditing(false)} />}
      {/* Three lines at most, so the editions stay near the top; the whole text is in Edit. */}
      {video.description && (
        <p
          data-testid="manage-description"
          className="mt-5 line-clamp-3 max-w-3xl text-sm whitespace-pre-line text-ink-muted sm:text-base"
        >
          {video.description}
        </p>
      )}
    </>
  );
}

/** The way back to the studio, above the header and above its skeleton. */
export const StudioBackLink = () => <BackLink {...BACK} className="mb-5" />;

/** The header's shape (without the way back) while the studio's list of videos loads. */
export function VideoHeaderSkeleton() {
  return (
    <div className="flex items-start gap-4 sm:items-center sm:gap-6">
      <Skeleton shape="lg" className={cx(COVER, 'aspect-video')} />
      <div className="flex flex-1 flex-col gap-3">
        <Skeleton shape="full" className="h-6 w-20" />
        <Skeleton className="h-8 w-full max-w-md" />
        <Skeleton className="h-4 w-32" />
      </div>
    </div>
  );
}
