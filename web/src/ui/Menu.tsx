import { DropdownMenu } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';

/**
 * A menu that opens from a button, on Radix's DropdownMenu: arrow keys move, typing a letter jumps, Escape closes and
 * focus returns to the trigger.
 *
 * <Menu>
 *   <MenuTrigger><button>…</button></MenuTrigger>
 *   <MenuContent>
 *     <MenuLabel>Signed in as Ann</MenuLabel>
 *     <MenuItem onSelect={signOut}>Sign out</MenuItem>
 *   </MenuContent>
 * </Menu>
 */
export const Menu = DropdownMenu.Root;

/** The button that opens the menu. Its one child is the button itself; Radix adds the ARIA attributes to it. */
export function MenuTrigger({ children }: { children: ReactNode }) {
  return <DropdownMenu.Trigger asChild>{children}</DropdownMenu.Trigger>;
}

export function MenuContent({
  className,
  align = 'end',
  sideOffset = 8,
  ...rest
}: ComponentProps<typeof DropdownMenu.Content>) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        align={align}
        sideOffset={sideOffset}
        className={cx(
          'z-50 min-w-52 origin-(--radix-dropdown-menu-content-transform-origin) animate-pop-in rounded-lg border border-line bg-raised p-1.5 shadow-pop',
          className,
        )}
        {...rest}
      />
    </DropdownMenu.Portal>
  );
}

/** One action. `onSelect` runs on a click, Enter or Space. Every other prop (`data-testid`) goes to the item. */
export function MenuItem({ className, ...rest }: ComponentProps<typeof DropdownMenu.Item>) {
  return (
    <DropdownMenu.Item
      className={cx(
        'flex h-9 cursor-pointer items-center gap-2.5 rounded-sm px-2.5 text-sm font-medium text-ink outline-none select-none',
        'data-highlighted:bg-hover data-disabled:pointer-events-none data-disabled:opacity-45',
        className,
      )}
      {...rest}
    />
  );
}

export function MenuLabel({ className, ...rest }: ComponentProps<typeof DropdownMenu.Label>) {
  return <DropdownMenu.Label className={cx('px-2.5 py-2 text-xs text-ink-muted', className)} {...rest} />;
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className="-mx-1.5 my-1.5 h-px bg-line" />;
}
