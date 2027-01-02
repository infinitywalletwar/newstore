import { useMutation, useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../../api/endpoints';
import { isStatus } from '../../api/http';
import type { DeliveryDetails, Edition, VideoDetails } from '../../api/models';
import { problemTitle } from '../../api/problem';
import { queries } from '../../api/queries';
import { useSession } from '../../auth/session';
import { buttonClass } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { cx } from '../../ui/cx';
import { Dialog } from '../../ui/Dialog';
import { formatCount, formatDate, formatPrice } from '../../ui/format';
import { FilmIcon, InfoIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { BackLink } from '../../ui/PageHeader';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../ui/States';
import { ChannelRow } from './ChannelRow';
import { Editions } from './Editions';
import { Reactions } from './Reactions';
import type { Social } from './social';
import { UpNext } from './UpNext';
import { useViewReport } from './useViewReport';
import { VideoPlayer } from './VideoPlayer';
import { VideoTabs } from './VideoTabs';

// The form brings Leaflet, which this page's own chunk must not contain: it is fetched when a DVD is first bought.
const DeliveryForm = lazy(() => import('../../delivery/DeliveryForm').then((m) => ({ default: m.DeliveryForm })));

interface OrderRequest {
  edition: Edition;
  /** A DVD's address and pin; any other format has none. */
  delivery?: DeliveryDetails;
}

/**
 * A video: the player, what it is with its channel, likes and description, the tabs Comments and Reviews, its editions
 * with Buy, and "Up next". A DVD asks where to send it first, in a dialog; any other format is ordered at once. Either
 * way a new order opens its own page, where it is paid.
 *
 * Community's part (the viewer's like and subscription, the view, the comments) can fail while Catalog answers: its
 * controls turn off with a note, the Comments tab shows its own notice, and the player, the editions and buying go on
 * as before.
 */
export function VideoPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { ready, isSignedIn } = useSession();
  // Side by side: no read waits for another.
  const video = useQuery(queries.video(id));
  const editions = useQuery(queries.editions(id));
  const related = useQuery(queries.related(id));
  // Only for a signed-in viewer: a 401 here would sign out the page.
  const me = useQuery({ ...queries.videoMe(id), enabled: isSignedIn });
  const mine = useQuery({ ...queries.myChannel(), enabled: isSignedIn });
  const viewReport = useViewReport(id);
  /** The DVD edition whose delivery form is open. */
  const [deliveryFor, setDeliveryFor] = useState<Edition | null>(null);
  /** The player over both columns, the editions and "Up next" under it. */
  const [wide, setWide] = useState(false);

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

  const social: Social = !ready
    ? { state: 'waiting' }
    : !isSignedIn
      ? { state: 'signed-out' }
      : me.isError
        ? { state: 'off' }
        : me.isPending
          ? { state: 'waiting' }
          : { state: 'on', me: me.data };
  // No next video while a purchase is on its way: the page never leaves the delivery form or an order being placed.
  const next = deliveryFor === null && !order.isPending ? related.data?.[0] : undefined;

  return (
    <>
      <title>{video.data ? `${video.data.title} · newstore` : 'newstore'}</title>
      <BackLink to="/" label="All videos" className="mb-5" />
      {/* From `lg` the player, what it is and the tabs fill the first column; the editions and "Up next" the second,
          beside all three. Below `lg` one column, in the tree's order: the editions with Buy come before the tabs, so
          the conversation never pushes buying down. Wide mode moves only the classes: the player keeps its place in
          the tree, so the video plays on. */}
      <div className="grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_auto_1fr] lg:gap-x-8 xl:grid-cols-[minmax(0,1fr)_24rem] xl:gap-x-10">
        <div className={cx('min-w-0 lg:row-start-1', wide ? 'lg:col-[1/-1]' : 'lg:col-start-1')}>
          {!video.data ? (
            <AboutSkeleton />
          ) : video.data.playbackUrl ? (
            <VideoPlayer
              src={video.data.playbackUrl}
              title={video.data.title}
              poster={video.data.thumbnailUrl}
              wide={wide}
              onWideChange={setWide}
              next={next ? { title: next.title, open: () => void navigate(`/videos/${next.id}`) } : null}
              {...viewReport}
            />
          ) : (
            <EmptyState
              icon={<FilmIcon className="size-6" />}
              title="Still being processed."
              description="The video plays here as soon as it is ready."
              className="aspect-video animate-fade-in justify-center"
            />
          )}
        </div>
        {video.data && (
          // A new video (Up next) starts its own row and description: their messages and folds were the last one's.
          <About
            key={video.data.id}
            video={video.data}
            // Not known while a signed-in viewer's channel is on its way: Subscribe waits, disabled.
            own={!isSignedIn ? false : mine.isPending ? undefined : mine.data?.id === video.data.channel.id}
            social={social}
          />
        )}
        <div
          className={cx(
            'mt-10 flex min-w-0 flex-col gap-10 lg:col-start-2',
            wide ? 'lg:row-[2/span_2] lg:mt-6' : 'lg:row-[1/span_3] lg:mt-0',
          )}
        >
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
          <UpNext query={related} />
        </div>
        {/* By the address's id, not the video's answer, so the comments are read side by side with the video. Keyed
            by it, with a prefix because `About` beside it has the bare id: the last video's comments must not stay on
            screen while the next one's load. A failed list waits for the video before it says so: an address with no
            video turns into "No such video." instead. */}
        <VideoTabs
          key={`tabs-${id}`}
          videoId={id}
          videoLoaded={video.data !== undefined}
          className="mt-10 min-w-0 lg:col-start-1 lg:row-start-3"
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

/** What the video is: its title, its channel and likes, and its description. */
function About({ video, own, social }: { video: VideoDetails; own: boolean | undefined; social: Social }) {
  return (
    <article className="min-w-0 animate-fade-in lg:col-start-1 lg:row-start-2">
      <h1 className="mt-6 text-2xl font-bold tracking-tight text-ink sm:text-3xl">{video.title}</h1>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <ChannelRow videoId={video.id} channel={video.channel} own={own} social={social} />
        <Reactions videoId={video.id} likes={video.likes} social={social} />
      </div>
      {social.state === 'off' && (
        <p data-testid="social-off" role="status" className="mt-3 flex items-center gap-2 text-sm text-ink-muted">
          <InfoIcon className="size-4 shrink-0" />
          Likes and subscriptions are not available right now.
        </p>
      )}
      <Description video={video} />
    </article>
  );
}

/**
 * A description longer than this many characters or lines folds to three lines, with a toggle. A shorter one is shown
 * whole, so no text is ever cut off without a way to open it.
 */
const FOLD_AFTER = { characters: 240, lines: 3 };

/** The views, the date, the category and the tags, then the description. */
function Description({ video }: { video: VideoDetails }) {
  const [open, setOpen] = useState(false);
  const textId = useId();
  const { views, category, description } = video;
  // Catalog caches a video's details for up to 60 s, so just after a deployment an answer can come from an entry
  // written before the field existed, with `"tags": null`. A default in the destructuring would let null through.
  const tags = video.tags ?? [];
  const long = description.length > FOLD_AFTER.characters || description.split('\n').length > FOLD_AFTER.lines;
  return (
    <Card className="mt-6">
      <p className="tabular text-sm font-semibold text-ink">
        {`${formatCount(views)} ${views === 1 ? 'view' : 'views'} · `}
        <time dateTime={video.publishedAt}>{formatDate(video.publishedAt)}</time>
        {category && ` · ${category}`}
      </p>
      {tags.length > 0 && <p className="mt-1 text-sm text-ink-muted">{tags.map((tag) => `#${tag}`).join(' ')}</p>}
      {description && (
        <p
          id={textId}
          className={cx('mt-3 max-w-3xl whitespace-pre-line text-ink-muted', long && !open && 'line-clamp-3')}
        >
          {description}
        </p>
      )}
      {long && (
        <button
          type="button"
          data-testid="description-toggle"
          aria-expanded={open}
          aria-controls={textId}
          onClick={() => setOpen(!open)}
          className="mt-1 inline-flex min-h-10 items-center rounded-sm text-sm font-semibold text-ink hover:underline"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </Card>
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
