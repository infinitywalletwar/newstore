import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { queries } from '../api/queries';
import { session } from '../auth/session';
import { Avatar } from '../ui/Avatar';
import { ChevronDownIcon, FilmIcon, SignOutIcon } from '../ui/icons';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/Menu';

/**
 * The signed-in user's button in the header and its menu. A file of its own because the shell loads it lazily: the
 * menu brings Radix's dropdown and its positioning code, which a signed-out visitor never needs (src/app/AppShell.tsx).
 *
 * A user with a channel finds it here ("My channel"). The menu asks Catalog's `GET /api/me/channel` when it is first
 * shown, not when it opens, so the item is there by the time the menu is. A user without a channel (404 `no-channel`),
 * and a read that failed, get no item: the studio is where a channel is opened.
 */
export function UserMenu({ name }: { name: string }) {
  const channel = useQuery(queries.myChannel());
  return (
    <Menu>
      <MenuTrigger>
        <button
          type="button"
          className="flex h-10 items-center gap-2 rounded-full border border-line bg-surface pr-3 pl-1 text-sm font-semibold text-ink transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-raised max-sm:pr-1"
        >
          <Avatar name={name} size="sm" />
          <span data-testid="user-name" className="max-w-40 truncate max-sm:sr-only">
            {name}
          </span>
          <ChevronDownIcon className="size-4 text-ink-muted max-sm:hidden" />
        </button>
      </MenuTrigger>
      <MenuContent>
        <MenuLabel>
          Signed in as <span className="font-semibold text-ink">{name}</span>
        </MenuLabel>
        <MenuSeparator />
        {channel.data && (
          // A place, so a link: Radix renders the item as the <Link> (`asChild`) and keeps its keyboard handling.
          <MenuItem asChild>
            <Link data-testid="my-channel-link" to={`/channels/${channel.data.slug}`}>
              <FilmIcon className="size-4 text-ink-muted" />
              My channel
            </Link>
          </MenuItem>
        )}
        <MenuItem data-testid="sign-out" onSelect={() => session.signOut()}>
          <SignOutIcon className="size-4 text-ink-muted" />
          Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
