import { useQuery } from '@tanstack/react-query';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { FilmIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { PageHeader } from '../../ui/PageHeader';
import { EmptyState, ErrorState } from '../../ui/States';
import { CreateVideoForm } from './CreateVideoForm';
import { StudioRow, StudioRowSkeleton } from './StudioRow';
import { useMyUploads } from './useMyUploads';
import { useUploadRuns } from './useUploadRuns';

/**
 * The creator's studio: a form that creates a video as a draft, and the creator's videos, each with its latest upload.
 * A file goes straight to S3 in parts (`uploader.ts`) and picks up where it stopped after a reload (`resume`). The
 * worker then converts it; the page reads the uploads again while one is `Processing` (`useMyUploads`).
 */
export function StudioPage() {
  const videos = useQuery(queries.myVideos());
  const uploads = useMyUploads();
  const runs = useUploadRuns();
  // The latest upload of each video, joined by `videoId`. A failed read after the first keeps the last list (the query
  // keeps its data); a failed first read shows no rows at all (below).
  const uploadOf = new Map(uploads.data?.map((u) => [u.videoId, u]));
  const count = videos.data?.length;

  return (
    <>
      <title>Studio · newstore</title>
      <PageHeader
        title="Studio"
        description="Create a video, then upload its file. A large file goes up in parts, and an upload that stopped goes on from where it was."
      />
      <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)] lg:gap-8 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <CreateVideoForm className="lg:sticky lg:top-24" />

        <section aria-labelledby="your-videos-heading" className="min-w-0">
          <div className="mb-4 flex items-baseline justify-between gap-4">
            <h2 id="your-videos-heading" className="text-xl font-semibold text-ink">
              Your videos
            </h2>
            {count !== undefined && count > 0 && (
              <p className="tabular text-sm text-ink-muted">
                {count} {count === 1 ? 'video' : 'videos'}
              </p>
            )}
          </div>

          {/* Both lists before the rows: a row without its upload would offer a file it may already have. */}
          {videos.isPending || uploads.isPending ? (
            <div role="status" aria-label="Loading your videos" className="flex flex-col gap-3">
              {Array.from({ length: 3 }, (_, i) => (
                <StudioRowSkeleton key={i} />
              ))}
            </div>
          ) : videos.data === undefined || uploads.data === undefined ? (
            // Either list missing is no list: without the uploads every row would say Draft and offer a file.
            <ErrorState
              title="Could not load your videos."
              description="The studio did not answer. It is usually back in a moment."
              onRetry={() => {
                // Only what failed is read again.
                if (videos.data === undefined) {
                  void videos.refetch();
                }
                if (uploads.data === undefined) {
                  void uploads.refetch();
                }
              }}
              retrying={videos.isFetching || uploads.isFetching}
            />
          ) : videos.data.length === 0 ? (
            <EmptyState
              icon={<FilmIcon className="size-6" />}
              title="You have no videos yet."
              description="Create one with the form, then upload its file: MP4, MOV or WebM."
            />
          ) : (
            <>
              {/* A read after the first one failed: the list shown is the last one that arrived. */}
              {videos.isRefetchError && (
                <Notice
                  tone="warning"
                  className="mb-3"
                  action={
                    <Button size="sm" variant="ghost" onClick={() => void videos.refetch()} loading={videos.isFetching}>
                      Try again
                    </Button>
                  }
                >
                  Could not load your videos.
                </Notice>
              )}
              <ul className="flex flex-col gap-3">
                {videos.data.map((video) => (
                  <StudioRow
                    key={video.id}
                    video={video}
                    upload={uploadOf.get(video.id)}
                    run={runs.rows[video.id]}
                    onUpload={(file) => runs.upload(video.id, file)}
                    onResume={runs.resume}
                    onCancel={runs.cancel}
                  />
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
    </>
  );
}
