import { ApiError } from '../../api/http';
import { fieldErrors, isProblem } from '../../api/problem';

/** Catalog's slug rule (`ChannelEndpoints.SlugPattern`): 3 to 40 lower-case letters, digits and hyphens. */
const SLUG_MAX = 40;

/**
 * A slug from a channel's name that Catalog accepts when the name has enough letters: "Café Über Clay!" is
 * "cafe-uber-clay". Accents come off (Unicode NFKD splits "é" into "e" and a combining mark, which is dropped), every
 * other run of characters becomes one hyphen, and the result is cut to 40 characters with no hyphen at either end.
 */
export function suggestSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

/** What the channel step says after `POST /api/channels` failed: at a field, or for the whole step. */
export interface ChannelErrors {
  name?: string;
  slug?: string;
  step?: string;
}

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Catalog's answers (`ChannelEndpoints.CreateAsync`), each where the creator can act on it: a validation problem's
 * messages at their fields, `slug-taken` at the slug, any other 4xx's title for the step. A 401 (the shell says the
 * session ended), a 5xx and no answer get the step's own sentence. `channel-exists` never comes here: the page goes on.
 */
export function channelErrors(error: unknown): ChannelErrors {
  if (isProblem(error, 'slug-taken')) {
    return { slug: error.problem?.title ?? 'This slug is taken.' };
  }
  const { name, slug, ...others } = fieldErrors(error);
  if (name || slug) {
    return {
      ...(name && { name: upperFirst(name) }),
      ...(slug && { slug: upperFirst(slug) }),
      // A field the step does not show (none today) still gets said.
      ...(Object.keys(others).length > 0 && { step: Object.values(others).map(upperFirst).join(' ') }),
    };
  }
  const title = error instanceof ApiError && error.status < 500 && error.status !== 401 ? error.problem?.title : null;
  return { step: title || 'Could not open the channel. Try again.' };
}
