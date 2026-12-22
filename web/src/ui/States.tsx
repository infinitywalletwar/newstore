import type { ReactNode } from 'react';
import { Button } from './Button';
import { cx } from './cx';
import { AlertIcon, RefreshIcon } from './icons';

/**
 * What the title of a state is. Inside a page that has its own heading it is a paragraph (the default). When the state
 * is the whole page (an address that leads nowhere, a page that did not load), it is that page's `<h1>`.
 */
type StateTitle = 'p' | 'h1';

const TITLE = 'text-lg font-semibold text-ink';

export interface EmptyStateProps {
  /** An icon from src/ui/icons.tsx, at `size-6`. */
  icon?: ReactNode;
  title: string;
  /** `h1` when this state is the whole page. */
  titleAs?: StateTitle;
  description?: ReactNode;
  /** What to do next: a button or a link. */
  action?: ReactNode;
  className?: string;
}

/** A list with nothing in it: says so, and what to do next. */
export function EmptyState({ icon, title, titleAs: Title = 'p', description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cx(
        'flex animate-fade-in flex-col items-center rounded-lg border border-dashed border-line px-6 py-14 text-center',
        className,
      )}
    >
      {icon && <div className="mb-4 grid size-12 place-items-center rounded-full bg-raised text-ink-muted">{icon}</div>}
      <Title className={TITLE}>{title}</Title>
      {description && <p className="mt-1 max-w-md text-sm text-ink-muted">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  title: string;
  /** `h1` when this state is the whole page. */
  titleAs?: StateTitle;
  description?: ReactNode;
  /** Shows a "Try again" button. Usually the query's `refetch`. */
  onRetry?: () => void;
  /** The retry is on its way. */
  retrying?: boolean;
  className?: string;
}

/** A page or a list that could not load. It is announced (`role="alert"`). */
export function ErrorState({
  title,
  titleAs: Title = 'p',
  description,
  onRetry,
  retrying,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cx(
        'flex animate-fade-in flex-col items-center rounded-lg border border-danger/25 bg-danger/5 px-6 py-14 text-center',
        className,
      )}
    >
      <div className="mb-4 grid size-12 place-items-center rounded-full bg-danger/12 text-danger">
        <AlertIcon className="size-6" />
      </div>
      <Title className={TITLE}>{title}</Title>
      {description && <p className="mt-1 max-w-md text-sm text-ink-muted">{description}</p>}
      {onRetry && (
        <Button className="mt-5" onClick={onRetry} loading={retrying} leading={<RefreshIcon className="size-4" />}>
          Try again
        </Button>
      )}
    </div>
  );
}
