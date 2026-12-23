import { session } from '../auth/session';
import { Avatar } from '../ui/Avatar';
import { ChevronDownIcon, SignOutIcon } from '../ui/icons';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/Menu';

/**
 * The signed-in user's button in the header and its menu. A file of its own because the shell loads it lazily: the
 * menu brings Radix's dropdown and its positioning code, which a signed-out visitor never needs (src/app/AppShell.tsx).
 */
export function UserMenu({ name }: { name: string }) {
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
        <MenuItem data-testid="sign-out" onSelect={() => session.signOut()}>
          <SignOutIcon className="size-4 text-ink-muted" />
          Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
