import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { browserLocation } from '../../api/browser-location';
import { api } from '../../api/endpoints';
import { isStatus } from '../../api/http';
import type { MyCopy, ShipmentSummary } from '../../api/models';
import { problemTitle } from '../../api/problem';
import { queries } from '../../api/queries';
import { session, useSession } from '../../auth/session';
import { Button, buttonClass } from '../../ui/Button';
import { DiscIcon } from '../../ui/icons';
import { PageHeader } from '../../ui/PageHeader';
import { EmptyState, ErrorState } from '../../ui/States';
import { CopyColumns, CopyRow, CopyRowSkeleton, type CopyVideo, type Delivery } from './CopyRow';

/** The page's column: a list of rows reads better narrower than the grid of videos. Every state uses it. */
const COLUMN = 'mx-auto w-full max-w-5xl';

/**
 * The buyer's collection: every numbered copy they own, newest first, with its video, where each DVD is and a
 * download for each digital copy.
 *
 * The copies and the shipments load side by side; only the copies decide what the page shows. The shipments fill in
 * the DVDs' delivery cells when they arrive, and a failed shipments call is no error: each DVD shows a dash, as one
 * without a shipment does. Once the copies are in, each distinct video is read from the catalog to give the rows a
 * cover and a title; a video that cannot be read is no error either.
 */
export function CopiesPage() {
  const copies = useQuery(queries.myCopies());
  const shipments = useQuery(queries.myShipments());

  // One download at a time on the page: while a link is on its way no other row can ask for one (the mutation follows
  // only its last call, so the first row's busy state and error would be lost). A new attempt clears the last error.
  const download = useMutation({
    mutationFn: (copy: MyCopy) => api.downloads.create(copy.videoId),
    // A full-page navigation to the presigned link: the browser downloads the original and stays on this page.
    onSuccess: (link) => {
      browserLocation().href = link.url;
    },
  });
  // A 401 needs no message here: the shell already says that the session ended.
  const downloadError = download.isError && !isStatus(download.error, 401) ? problemTitle(download.error) : null;

  const byOrder = new Map((shipments.data ?? []).map((s): [string, ShipmentSummary] => [s.orderId, s]));
  const deliveryOf = (copy: MyCopy): Delivery => {
    if (shipments.isPending) {
      return { state: 'loading' };
    }
    const shipment = byOrder.get(copy.orderId);
    return shipment ? { state: 'found', shipment } : { state: 'none' };
  };

  // The copies name a video only by its id, so each distinct video is read from the catalog, once, by the key the
  // video page uses: a video seen there is already in the cache. Each read stands alone, so one that fails only
  // leaves its own rows without a title.
  const videoIds = [...new Set((copies.data ?? []).map((c) => c.videoId))];
  const videos = useQueries({ queries: videoIds.map((id) => queries.video(id)) });
  const byVideo = new Map(videoIds.map((id, i) => [id, videos[i]]));
  const videoOf = (copy: MyCopy): CopyVideo => {
    const read = byVideo.get(copy.videoId);
    if (read?.data) {
      return { state: 'found', video: read.data };
    }
    return read?.isError ? { state: 'unavailable' } : { state: 'loading' };
  };

  return (
    <div className={COLUMN}>
      <title>My copies · newstore</title>
      <PageHeader
        title="My copies"
        description="Every copy you bought, with its number. Follow a DVD on its way, or download a digital copy."
        actions={
          copies.data &&
          copies.data.length > 0 && (
            <p className="tabular text-sm text-ink-muted">
              {copies.data.length} {copies.data.length === 1 ? 'copy' : 'copies'}
            </p>
          )
        }
      />

      {copies.isPending ? (
        <div role="status" aria-label="Loading your copies">
          <CopyColumns />
          <ul className="flex flex-col gap-3">
            {[1, 2, 3].map((i) => (
              <CopyRowSkeleton key={i} />
            ))}
          </ul>
        </div>
      ) : copies.isError ? (
        <NotLoaded
          error={copies.error}
          onRetry={() => {
            void copies.refetch();
            void shipments.refetch();
          }}
          retrying={copies.isFetching}
        />
      ) : copies.data.length === 0 ? (
        <EmptyState
          icon={<DiscIcon className="size-6" />}
          title="You have no copies yet."
          description="Every video is free to watch. Buy a numbered copy of one you love, on DVD, on USB or as a download, and it is listed here."
          action={
            <Link to="/" className={buttonClass({ variant: 'primary' })}>
              Browse videos
            </Link>
          }
        />
      ) : (
        <>
          <CopyColumns />
          <ul className="flex animate-fade-in flex-col gap-3">
            {copies.data.map((copy) => {
              const mine = download.variables?.orderId === copy.orderId;
              return (
                <CopyRow
                  key={copy.orderId}
                  copy={copy}
                  video={videoOf(copy)}
                  delivery={deliveryOf(copy)}
                  downloading={mine && download.isPending}
                  downloadBlocked={!mine && download.isPending}
                  downloadError={mine ? downloadError : null}
                  onDownload={() => download.mutate(copy)}
                />
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** Why there is no list: the session is gone, or the read failed. */
function NotLoaded({ error, onRetry, retrying }: { error: Error; onRetry: () => void; retrying: boolean }) {
  const { notice } = useSession();
  if (isStatus(error, 401)) {
    return (
      <EmptyState
        icon={<DiscIcon className="size-6" />}
        title="Sign in to see your copies."
        description="Your copies are listed for the account that bought them."
        // When the session ended, the shell's notice says so and has its own Sign in; the page adds neither.
        action={notice ? undefined : <Button onClick={() => session.signIn()}>Sign in</Button>}
      />
    );
  }
  return (
    <ErrorState
      title="Could not load your copies."
      description={problemTitle(error)}
      onRetry={onRetry}
      retrying={retrying}
    />
  );
}
