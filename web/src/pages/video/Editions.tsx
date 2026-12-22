import type { UseQueryResult } from '@tanstack/react-query';
import type { Edition } from '../../api/models';
import { session } from '../../auth/session';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { CopiesLeft } from '../../ui/CopiesLeft';
import { DiscIcon } from '../../ui/icons';
import { Notice } from '../../ui/Notice';
import { Price } from '../../ui/Price';
import { Skeleton } from '../../ui/Skeleton';
import { EmptyState, ErrorState } from '../../ui/States';
import { ClippedSkeleton } from './ClippedSkeleton';

/** How a format reads; the API sends `Dvd` and `Usb`. */
const FORMAT_LABELS: Record<string, string> = { Digital: 'Digital', Dvd: 'DVD', Usb: 'USB' };
const formatLabel = (format: string) => FORMAT_LABELS[format] ?? format;

/** What the page knows about buying, which every edition's control depends on. */
export interface BuyState {
  /** `/auth/user` has answered. Until then no control is shown: neither Buy nor "Sign in to buy". */
  ready: boolean;
  signedIn: boolean;
  /** The edition whose order is on its way. Every Buy is disabled meanwhile, so nothing is ordered twice. */
  buying: string | null;
  /** A failed order, shown in the card of the edition it was for. */
  error: { editionId: string; message: string } | null;
  onBuy: (edition: Edition) => void;
}

/** The video's editions, each with its price, its counter and its control, in every state the read can be in. */
export function Editions({ query, buy }: { query: UseQueryResult<Edition[]>; buy: BuyState }) {
  return (
    <section aria-labelledby="editions-heading" className="min-w-0">
      <h2 id="editions-heading" className="text-xl font-semibold text-ink">
        Own a copy
      </h2>
      <p className="mt-1 text-sm text-ink-muted">Limited runs. Every copy is numbered.</p>
      <div className="mt-5">
        {query.isPending ? (
          <div role="status" aria-label="Loading editions" className="flex flex-col gap-3">
            <EditionSkeleton />
            <EditionSkeleton />
          </div>
        ) : query.isError ? (
          <ErrorState
            title="Could not load the editions."
            description="They are usually back in a moment."
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        ) : query.data.length === 0 ? (
          <EmptyState
            icon={<DiscIcon className="size-6" />}
            title="Not for sale yet."
            description="No copies of this video are on sale."
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {query.data.map((edition) => (
              <EditionCard key={edition.id} edition={edition} buy={buy} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function EditionCard({ edition, buy }: { edition: Edition; buy: BuyState }) {
  const label = formatLabel(edition.format);
  // The accent is for an action that can happen: a sold-out edition's control is quiet.
  const variant = edition.onSale ? 'primary' : 'secondary';
  const error = buy.error?.editionId === edition.id ? buy.error.message : null;
  return (
    <li>
      <Card data-testid="edition" data-format={edition.format} className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <Badge>{label}</Badge>
          <Price value={edition.price} className="text-xl" />
        </div>
        <CopiesLeft left={edition.copiesLeft} total={edition.copiesTotal} />
        {!buy.ready ? (
          <Skeleton className="h-10" />
        ) : buy.signedIn ? (
          <Button
            variant={variant}
            block
            data-testid="buy"
            aria-label={`Buy ${label}`}
            loading={buy.buying === edition.id}
            disabled={buy.buying !== null || !edition.onSale}
            onClick={() => buy.onBuy(edition)}
          >
            Buy
          </Button>
        ) : (
          <Button
            variant={variant}
            block
            data-testid="sign-in-to-buy"
            aria-label={`Sign in to buy ${label}`}
            // Back to this page after the sign-in.
            onClick={() => session.signIn()}
          >
            Sign in to buy
          </Button>
        )}
        {error && (
          <Notice tone="danger" data-testid="buy-error">
            {error}
          </Notice>
        )}
      </Card>
    </li>
  );
}

/** The shape of an `EditionCard`, so the column does not jump when the editions arrive. */
function EditionSkeleton() {
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <ClippedSkeleton className="h-5.5 w-16 rounded-full" />
        <Skeleton className="h-6 w-20" />
      </div>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-1" />
      </div>
      <Skeleton className="h-10" />
    </Card>
  );
}
