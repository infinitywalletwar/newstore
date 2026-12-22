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

/** The top of a page: where you are, and what you can do here. */
export function PageHeader({ title, description, back, actions, className }: PageHeaderProps) {
  return (
    <header className={cx('mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between', className)}>
      <div className="min-w-0">
        {back && (
          <Link
            to={back.to}
            className="mb-3 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-ink-muted transition-colors duration-(--duration-fast) hover:text-ink"
          >
            <ChevronLeftIcon className="size-4" />
            {back.label}
          </Link>
        )}
        <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">{title}</h1>
        {description && <p className="mt-2 max-w-2xl text-base text-ink-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
