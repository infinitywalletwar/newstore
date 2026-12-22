import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { cx } from './cx';
import { ChevronLeftIcon } from './icons';

export interface PageHeaderProps {
  /** The page's `<h1>`: one per page. */
  title: ReactNode;
  description?: ReactNode;
  /** A link back to where this page hangs from, above the title. */
  back?: { to: string; label: string };
  /** Buttons at the end of the title's line. */
  actions?: ReactNode;
  className?: string;
}

/**
 * The quiet link back to where a page hangs from. `PageHeader` puts it above the title; a page whose `<h1>` is not at
 * the top (a video's is under the player) renders it by itself. `className` is for the margin under it.
 */
export function BackLink({ to, label, className }: { to: string; label: string; className?: string }) {
  return (
    <Link
      to={to}
      className={cx(
        'inline-flex items-center gap-1 rounded-sm text-sm font-medium text-ink-muted transition-colors duration-(--duration-fast) hover:text-ink',
        className,
      )}
    >
      <ChevronLeftIcon className="size-4" />
      {label}
    </Link>
  );
}

/** The top of a page: where you are, and what you can do here. */
export function PageHeader({ title, description, back, actions, className }: PageHeaderProps) {
  return (
    <header className={cx('mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between', className)}>
      <div className="min-w-0">
        {back && <BackLink to={back.to} label={back.label} className="mb-3" />}
        <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">{title}</h1>
        {description && <p className="mt-2 max-w-2xl text-base text-ink-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
