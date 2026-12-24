import type { ReactNode, SVGProps } from 'react';

type IconProps = Omit<SVGProps<SVGSVGElement>, 'children'>;

/**
 * The app's icons: 24 by 24, drawn with the text colour, 1.75 px lines. An icon is decoration (`aria-hidden`): the
 * control it sits in carries the name, as text or as `aria-label`. Size one with a class: `<SearchIcon className="size-4" />`.
 */
function icon(path: ReactNode) {
  return function Icon({ className = 'size-5', ...rest }: IconProps) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        className={className}
        {...rest}
      >
        {path}
      </svg>
    );
  };
}

export const SearchIcon = icon(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </>,
);
export const CloseIcon = icon(<path d="M6 6l12 12M18 6 6 18" />);
export const CheckIcon = icon(<path d="m5 12.5 4.5 4.5L19 7.5" />);
export const ChevronDownIcon = icon(<path d="m6 9 6 6 6-6" />);
export const ChevronLeftIcon = icon(<path d="m15 6-6 6 6 6" />);
export const ChevronRightIcon = icon(<path d="m9 6 6 6-6 6" />);
export const ArrowRightIcon = icon(<path d="M5 12h14M13 6l6 6-6 6" />);
export const AlertIcon = icon(
  <>
    <path d="M12 3.5 2.5 20h19L12 3.5Z" />
    <path d="M12 10v4.5M12 17.25v.01" />
  </>,
);
export const InfoIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5.5M12 7.75v.01" />
  </>,
);
export const HomeIcon = icon(
  <>
    <path d="M4 11 12 4l8 7" />
    <path d="M6 9.5V20h12V9.5" />
  </>,
);
/** A film frame: a video, the studio. */
export const FilmIcon = icon(
  <>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <path d="M7.5 4.5v15M16.5 4.5v15M3 9.5h4.5M3 14.5h4.5M16.5 9.5H21M16.5 14.5H21" />
  </>,
);
/** A disc: a copy, an edition. */
export const DiscIcon = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="2.5" />
    <path d="M12 6.5a5.5 5.5 0 0 1 5.5 5.5" />
  </>,
);
/** Three lines: the button that folds the menu. */
export const MenuIcon = icon(<path d="M4 7h16M4 12h16M4 17h16" />);
/** Stacked frames with a play mark: the subscriptions feed. */
export const SubscriptionsIcon = icon(
  <>
    <rect x="3" y="8" width="18" height="12.5" rx="2.5" />
    <path d="M6 5h12M8.5 2.25h7M10.5 11.5l4 2.75-4 2.75z" />
  </>,
);
export const UploadIcon = icon(
  <path d="M12 16V4M7 9l5-5 5 5M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16" />,
);
export const DownloadIcon = icon(
  <path d="M12 4v12M7 11l5 5 5-5M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16" />,
);
export const MapPinIcon = icon(
  <>
    <path d="M12 21s7-6.2 7-11.5a7 7 0 1 0-14 0C5 14.8 12 21 12 21Z" />
    <circle cx="12" cy="9.5" r="2.5" />
  </>,
);
export const TruckIcon = icon(
  <>
    <path d="M2.5 6.5h11v10h-11zM13.5 10h4l3 3v3.5h-7" />
    <circle cx="7" cy="17.5" r="2" />
    <circle cx="17" cy="17.5" r="2" />
  </>,
);
export const SignOutIcon = icon(
  <path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14M10 8l-4 4 4 4M6 12h10" />,
);
export const RefreshIcon = icon(<path d="M20 5v5h-5M4 19v-5h5M19.5 10A8 8 0 0 0 5.3 7.5M4.5 14a8 8 0 0 0 14.2 2.5" />);

/** A filled play triangle, for covers. */
export function PlayIcon({ className = 'size-5', ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" className={className} {...rest}>
      <path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.2-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14Z" />
    </svg>
  );
}

/** The brand's mark: the accent tile with a play triangle cut out of it. */
export function LogoMark({ className = 'size-7', ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" className={className} {...rest}>
      <rect width="32" height="32" rx="9" fill="var(--color-accent)" />
      <path
        d="M12.5 9.8v12.4a1 1 0 0 0 1.52.85l10.1-6.2a1 1 0 0 0 0-1.7l-10.1-6.2a1 1 0 0 0-1.52.85Z"
        fill="var(--color-accent-ink)"
      />
    </svg>
  );
}

/** A turning ring: something is on its way. Give the control `aria-busy`; the spinner itself says nothing. */
export function Spinner({ className = 'size-4', ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false" className={cxSpin(className)} {...rest}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

const cxSpin = (className: string) => `animate-spin ${className}`;
