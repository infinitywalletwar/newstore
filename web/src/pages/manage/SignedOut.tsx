import { session, useSession } from '../../auth/session';
import { Button } from '../../ui/Button';
import { FilmIcon } from '../../ui/icons';
import { EmptyState } from '../../ui/States';

/**
 * A read of this page answered 401: the session is gone. The route's guard ran when the page was entered, so this is a
 * session that ended since. The same state wherever it happens (my videos, the list of editions, one edition), and
 * never the ordinary "could not load" with a retry that would fail again.
 *
 * `titleAs="h1"` when it is the whole page; under the video's own heading it is a paragraph.
 */
export function SignedOut({ titleAs }: { titleAs?: 'h1' }) {
  const { notice } = useSession();
  return (
    <EmptyState
      icon={<FilmIcon className="size-6" />}
      title="Sign in to manage your videos."
      titleAs={titleAs}
      description="A video is managed by the account that created it."
      // When the session ended, the shell's notice says so and has its own Sign in; the page adds neither.
      action={notice ? undefined : <Button onClick={() => session.signIn()}>Sign in</Button>}
    />
  );
}
