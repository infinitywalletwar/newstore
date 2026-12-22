import { Link, useParams } from 'react-router';
import { buttonClass } from '../ui/Button';
import { Card } from '../ui/Card';
import { FilmIcon } from '../ui/icons';
import { PageHeader } from '../ui/PageHeader';

/**
 * What a page shows until it is ported from web/_angular. The route, the guard and the lazy chunk are already real,
 * so the page's agent replaces only this component. The final agent deletes this file with the last placeholder.
 */
export function PagePlaceholder({ title, angularFile }: { title: string; angularFile: string }) {
  const { id } = useParams();
  return (
    <>
      <title>{`${title} · newstore`}</title>
      <PageHeader title={title} back={{ to: '/', label: 'All videos' }} />
      <Card padding="lg" className="flex flex-col items-start gap-4" data-testid="page-placeholder">
        <div className="grid size-12 place-items-center rounded-full bg-accent/12 text-accent">
          <FilmIcon className="size-6" />
        </div>
        <div>
          <p className="text-lg font-semibold text-ink">This page is being rebuilt in React.</p>
          <p className="mt-1 max-w-xl text-sm text-ink-muted">
            The route, its sign-in guard and its own bundle are in place. The page itself is ported next, from{' '}
            <code className="rounded-sm bg-raised px-1.5 py-0.5 font-mono text-xs text-ink">{angularFile}</code>.
            {id && (
              <>
                {' '}
                It was opened for{' '}
                <code className="rounded-sm bg-raised px-1.5 py-0.5 font-mono text-xs text-ink">{id}</code>.
              </>
            )}
          </p>
        </div>
        <Link to="/" className={buttonClass()}>
          Back to the videos
        </Link>
      </Card>
    </>
  );
}
