import { Link } from 'react-router';
import { buttonClass } from '../ui/Button';
import { FilmIcon } from '../ui/icons';
import { EmptyState } from '../ui/States';

/** An address that is no route of the app. */
export function NotFoundPage() {
  return (
    <>
      <title>Not found · newstore</title>
      <EmptyState
        icon={<FilmIcon className="size-6" />}
        title="There is no such page."
        titleAs="h1"
        description="The address may be mistyped, or the page was moved."
        action={
          <Link to="/" className={buttonClass()}>
            Back to the videos
          </Link>
        }
      />
    </>
  );
}
