import { useRouteError } from 'react-router';
import { buttonClass } from '../ui/Button';
import { AlertIcon } from '../ui/icons';

/**
 * The root route's error boundary: a page threw while rendering, or its code could not be fetched (offline, or a
 * deploy replaced the chunk this tab still asks for). A failed API call never gets here: a page shows that itself.
 * The way out is a full reload, which fetches the current build; the link is a plain `<a>` for that reason.
 */
export function RouteError() {
  const error = useRouteError();
  console.error(error);
  return (
    <div role="alert" className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center px-6 text-center">
      <div className="mb-5 grid size-14 place-items-center rounded-full bg-danger/12 text-danger">
        <AlertIcon className="size-7" />
      </div>
      <h1 className="text-2xl font-bold tracking-tight text-ink">This page did not load.</h1>
      <p className="mt-2 text-base text-ink-muted">
        Something broke on our side, or the app was updated while this tab was open. Reloading usually fixes it.
      </p>
      <a href="/" className={`${buttonClass({ variant: 'primary' })} mt-6`}>
        Reload newstore
      </a>
    </div>
  );
}
