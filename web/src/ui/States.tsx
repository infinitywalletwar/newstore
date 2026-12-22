import type { ReactNode } from 'react';
import { Button } from './Button';
import { cx } from './cx';
import { AlertIcon, RefreshIcon } from './icons';

export interface EmptyStateProps {
  /** An icon from src/ui/icons.tsx, at `size-6`. */
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  /** What to do next: a button or a link. */
  action?: ReactNode;
  className?: string;
}

/** A list with nothing in it: says so, and what to do next. */
export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cx(
        'flex animate-fade-in flex-col items-center rounded-lg border border-dashed border-line px-6 py-14 text-center',
        className,
      )}
    >
      {icon && <div className="mb-4 grid size-12 place-items-center rounded-full bg-raised text-ink-muted">{icon}</div>}
      <p className="text-lg font-semibold text-ink">{title}</p>
      {description && <p className="mt-1 max-w-md text-sm text-ink-muted">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  title: string;
  description?: ReactNode;
  /** Shows a "Try again" button. Usually the query's `refetch`. */
  onRetry?: () => void;
  /** The retry is on its way. */
  retrying?: boolean;
  className?: string;
}

/** A page or a list that could not load. It is announced (`role="alert"`). */
export function ErrorState({ title, description, onRetry, retrying, className }: ErrorStateProps) {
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
      <p className="text-lg font-semibold text-ink">{title}</p>
      {description && <p className="mt-1 max-w-md text-sm text-ink-muted">{description}</p>}
      {onRetry && (
        <Button className="mt-5" onClick={onRetry} loading={retrying} leading={<RefreshIcon className="size-4" />}>
          Try again
        </Button>
      )}
    </div>
  );
}
