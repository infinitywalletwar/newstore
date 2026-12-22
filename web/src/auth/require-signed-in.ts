import { redirectDocument, type LoaderFunctionArgs } from 'react-router';
import { session, signInUrl } from './session';

/**
 * The guard of the signed-in routes (`loader: requireSignedIn`): a signed-out viewer is sent to the gateway's sign-in
 * and comes back to the page they asked for. `redirectDocument` makes React Router leave the app with a full-page
 * navigation, which the sign-in needs: it is a redirect to Keycloak, not a route of this app.
 *
 * A loader runs when the route is entered, not while it is shown. A session that ends later does not throw the viewer
 * out: the page's own call gets a 401, the header offers "Sign in" and the session notice says why.
 */
export async function requireSignedIn({ request }: Pick<LoaderFunctionArgs, 'request'>): Promise<null> {
  await session.load();
  if (session.getState().user.isAuthenticated) {
    return null;
  }
  const url = new URL(request.url);
  throw redirectDocument(signInUrl(url.pathname + url.search));
}
