import { cx } from './cx';
import { hueOf, initials } from './format';

// `lg` is for the header of a channel's page; `md` sits beside a title, `sm` in the user menu.
const SIZES = { sm: 'size-7 text-micro', md: 'size-9 text-xs', lg: 'size-16 text-xl' };

export interface AvatarProps {
  /** The channel's or the user's name: its initials are shown, and its colour is always the same. */
  name: string;
  size?: keyof typeof SIZES;
  className?: string;
}

/** A circle with initials. Decoration: the name is written next to it, so a screen reader skips it. */
export function Avatar({ name, size = 'md', className }: AvatarProps) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'grid shrink-0 place-items-center rounded-full font-bold text-ink select-none',
        SIZES[size],
        className,
      )}
      style={{ background: `hsl(${hueOf(name)} 42% 28%)` }}
    >
      {initials(name)}
    </span>
  );
}
