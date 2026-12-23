import { useMutation, useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../../api/endpoints';
import { isStatus } from '../../api/http';
import type { DeliveryDetails, Edition, VideoDetails } from '../../api/models';
import { problemTitle } from '../../api/problem';
import { queries } from '../../api/queries';
import { useSession } from '../../auth/session';
import { Avatar } from '../../ui/Avatar';
import { buttonClass } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Dialog } from '../../ui/Dialog';
import { formatDate, formatDuration, formatPrice } from '../../ui/format';
import { FilmIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { BackLink } from '../../ui/PageHeader';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../ui/States';
import { Editions } from './Editions';
import { VideoPlayer } from './VideoPlayer';

// The form brings Leaflet, which this page's own chunk must not contain: it is fetched when a DVD is first bought.
const DeliveryForm = lazy(() => import('../../delivery/DeliveryForm').then((m) => ({ default: m.DeliveryForm })));

interface OrderRequest {
  edition: Edition;
  /** A DVD's address and pin; any other format has none. */
  delivery?: DeliveryDetails;
}

/**
 * A video: the player, what it is, and its editions with Buy. A DVD asks where to send it first, in a dialog; any
 * other format is ordered at once. Either way a new order opens its own page, where it is paid.
 */
export function VideoPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { ready, isSignedIn } = useSession();
  // Side by side: neither read waits for the other.
  const video = useQuery(queries.video(id));
  const editions = useQuery(queries.editions(id));
  /** The DVD edition whose delivery form is open. */
  const [deliveryFor, setDeliveryFor] = useState<Edition | null>(null);

  const order = useMutation({
    mutationFn: ({ edition, delivery }: OrderRequest) => api.orders.create(edition.id, delivery),
    onSuccess: (created) => void navigate(`/orders/${created.id}`),
    onError: (error) => {
      // A 401 has already signed the user out (src/auth/session.ts): the editions now offer "Sign in to buy", so the
      // form has nothing left to confirm.
      if (isStatus(error, 401)) {
        setDeliveryFor(null);
      }
    },
  });
  // The failed order and the edition it was for. A 401 needs no message: the session store has signed the user out.
  const failure =
    order.isError && !isStatus(order.error, 401)
      ? { editionId: order.variables.edition.id, message: problemTitle(order.error) }
      : null;

  const buy = (edition: Edition) => {
    order.reset();
    if (edition.format === 'Dvd') {
      setDeliveryFor(edition);
    } else {
      order.mutate({ edition });
    }
  };
  const confirmDelivery = (delivery: DeliveryDetails) => {
    if (deliveryFor) {
      order.mutate({ edition: deliveryFor, delivery });
    }
  };
  const cancelDelivery = () => {
    setDeliveryFor(null);
    // Clears the error. An order already on its way is left to finish, and Buy stays disabled until it has.
    if (!order.isPending) {
      order.reset();
    }
  };

  if (isStatus(video.error, 404)) {
    return (
      <>
        <title>No such video · newstore</title>
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="No such video."
          titleAs="h1"
          description="There is no video at this address. Check the link, or find it among all videos."
          action={
            <Link to="/" className={buttonClass()}>
              See all videos
            </Link>
          }
        />
      </>
    );
  }
  if (video.isError) {
    return (
      <>
        <title>newstore</title>
        <ErrorState
          title="Could not load this video."
          titleAs="h1"
          description="The catalog did not answer. It is usually back in a moment."
          onRetry={() => void video.refetch()}
          retrying={video.isFetching}
        />
      </>
    );
  }

  return (
    <>
      <title>{video.data ? `${video.data.title} · newstore` : 'newstore'}</title>
      <BackLink to="/" label="All videos" className="mb-5" />
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-8 xl:grid-cols-[minmax(0,1fr)_24rem] xl:gap-10">
        {video.data ? <About video={video.data} /> : <AboutSkeleton />}
        <Editions
          query={editions}
          buy={{
            ready,
            signedIn: isSignedIn,
            buying: order.isPending ? order.variables.edition.id : null,
            // While the form is open, the error is shown there, where the buyer is looking.
            error: deliveryFor ? null : failure,
            onBuy: buy,
          }}
        />
      </div>

      <Dialog
        open={deliveryFor !== null}
        onOpenChange={(open) => {
          if (!open) {
            cancelDelivery();
          }
        }}
        title="Where should we send it?"
        description={
          deliveryFor && video.data && `The DVD of “${video.data.title}”, ${formatPrice(deliveryFor.price)}.`
        }
      >
        <Suspense fallback={<DeliveryFormSkeleton />}>
          <DeliveryForm busy={order.isPending} onConfirm={confirmDelivery} onCancel={cancelDelivery} />
        </Suspense>
        {failure && (
          <Notice tone="danger" data-testid="buy-error" className="mt-5">
            {failure.message}
          </Notice>
        )}
      </Dialog>
    </>
  );
}

/** The player, or why there is none yet, and what the video is. */
function About({ video }: { video: VideoDetails }) {
  return (
    <article className="min-w-0 animate-fade-in">
      {video.playbackUrl ? (
        <VideoPlayer src={video.playbackUrl} title={video.title} poster={video.thumbnailUrl} />
      ) : (
        <EmptyState
          icon={<FilmIcon className="size-6" />}
          title="Still being processed."
          description="The video plays here as soon as it is ready."
          className="aspect-video justify-center"
        />
      )}
      <h1 className="mt-6 text-2xl font-bold tracking-tight text-ink sm:text-3xl">{video.title}</h1>
      <div className="mt-4 flex items-center gap-3">
        <Avatar name={video.channel.name} />
        <div className="min-w-0">
          <p className="truncate text-base font-semibold text-ink">
            <Link
              to={`/channels/${video.channel.slug}`}
              data-testid="channel-link"
              className="rounded-sm underline-offset-2 hover:underline"
            >
              {video.channel.name}
            </Link>
          </p>
          <p className="tabular text-sm text-ink-muted">
            <time dateTime={video.publishedAt}>{formatDate(video.publishedAt)}</time>
            <span aria-hidden="true"> · </span>
            {formatDuration(video.durationSeconds)}
          </p>
        </div>
      </div>
      {video.description && (
        <Card className="mt-6">
          <p className="max-w-3xl whitespace-pre-line text-ink-muted">{video.description}</p>
        </Card>
      )}
    </article>
  );
}

/** The shape of `About`, so nothing jumps when the video arrives. */
function AboutSkeleton() {
  return (
    <div role="status" aria-label="Loading video" className="min-w-0">
      <Skeleton shape="lg" className="aspect-video" />
      <Skeleton className="mt-6 h-8 w-3/4" />
      <div className="mt-4 flex items-center gap-3">
        <Skeleton shape="full" className="size-9 shrink-0" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-24" />
        </div>
      </div>
      <Skeleton shape="lg" className="mt-6 h-24" />
    </div>
  );
}

/** The shape of the delivery form while its chunk (and Leaflet) loads. */
function DeliveryFormSkeleton() {
  return (
    <div role="status" aria-label="Loading the delivery form" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-10" />
      </div>
      <Skeleton shape="lg" className="h-56 sm:h-64" />
      {/* The form's buttons: stacked on a phone, side by side from `sm` up. */}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Skeleton className="h-10 sm:w-24" />
        <Skeleton className="h-10 sm:w-36" />
      </div>
    </div>
  );
}
