import { useQuery } from '@tanstack/react-query';
import { queries } from '../../api/queries';
import { Button } from '../../ui/Button';
import { FilmIcon, SearchIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { PageHeader } from '../../ui/PageHeader';
import { EmptyState, ErrorState } from '../../ui/States';
import { CreateVideoForm } from './CreateVideoForm';
import { filterRows, rowStatus, type StudioFilters as Filters } from './filters';
import { StudioFilters } from './StudioFilters';
import { StudioRow, StudioRowSkeleton } from './StudioRow';
import { useMyUploads } from './useMyUploads';
import { useStudioFilters } from './useStudioFilters';
import { useUploadRuns } from './useUploadRuns';

/**
 * The creator's studio: a form that creates a video as a draft, and the creator's videos, each with its latest upload.
 * A file goes straight to S3 in parts (`uploader.ts`) and picks up where it stopped after a reload (`resume`). The
 * worker then converts it; the page reads the uploads again while one is `Processing` (`useMyUploads`).
 *
 * The list is filtered, searched and sorted here, from the address (`useStudioFilters`): both lists arrive whole, so
 * that is the whole answer. The runs live in this page, not in a row, so a row the filters hide keeps uploading.
 */
export function StudioPage() {
  const videos = useQuery(queries.myVideos());
  const uploads = useMyUploads();
  const runs = useUploadRuns();
  const view = useStudioFilters();
  // The latest upload of each video, joined by `videoId`. A failed read after the first keeps the last list (the query
  // keeps its data); a failed first read shows no rows at all (below).
  const uploadOf = new Map(uploads.data?.map((u) => [u.videoId, u]));
  const rows = (videos.data ?? []).map((video) => {
    const upload = uploadOf.get(video.id);
    const run = runs.rows[video.id];
    return { video, upload, run, status: rowStatus(upload, run?.progress !== undefined) };
  });
  const { shown, counts } = filterRows(rows, view.filters);
  // Only once both lists are here: without the uploads, every row's status would be Draft.
  const total = uploads.data === undefined ? undefined : videos.data?.length;

  return (
    <>
      <title>Studio · newstore</title>
      <PageHeader
        title="Studio"
        description="Create a video, then upload its file. A large file goes up in parts, and an upload that stopped goes on from where it was."
      />
      <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)] lg:gap-8 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <CreateVideoForm />

        <section aria-labelledby="your-videos-heading" className="min-w-0">
          <div className="mb-4 flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <h2 id="your-videos-heading" className="text-xl font-semibold text-ink">
              Your videos
            </h2>
            {total !== undefined && total > 0 && (
              <div className="flex items-center gap-1">
                <p data-testid="studio-count" role="status" className="tabular text-sm text-ink-muted">
                  {view.filtered ? `${shown.length} of ${total}` : total} {total === 1 ? 'video' : 'videos'}
                </p>
                {/* A video the filters hide (one just created among them) is one click away. When nothing matches,
                    the empty list has this button instead. */}
                {view.filtered && shown.length > 0 && (
                  <Button variant="ghost" onClick={view.clear}>
                    Clear filters
                  </Button>
                )}
              </div>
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
              <StudioFilters
                filters={view.filters}
                text={view.text}
                counts={counts}
                onSearch={view.search}
                onStatus={view.setStatus}
                onSort={view.setSort}
                className="mb-5"
              />
              {shown.length === 0 ? (
                <div data-testid="studio-no-match">
                  <EmptyState
                    icon={<SearchIcon className="size-6" />}
                    title="No videos match."
                    description={noMatch(view.filters)}
                    action={
                      <Button data-testid="clear-filters" onClick={view.clear}>
                        Clear filters
                      </Button>
                    }
                  />
                </div>
              ) : (
                <ul className="flex flex-col gap-3">
                  {shown.map(({ video, upload, status, run }) => (
                    <StudioRow
                      key={video.id}
                      video={video}
                      upload={upload}
                      status={status}
                      run={run}
                      onUpload={(file) => runs.upload(video.id, file)}
                      onResume={runs.resume}
                      onCancel={runs.cancel}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      </div>
    </>
  );
}

/** What the creator asked for that matched nothing, in words. */
function noMatch({ status, q }: Filters): string {
  if (status && q) {
    return `No ${status} video has “${q}” in its title.`;
  }
  if (status) {
    return `None of your videos is ${status}.`;
  }
  return `No title contains “${q}”.`;
}
