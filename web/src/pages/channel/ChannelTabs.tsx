import { Link } from 'react-router';
import { cx } from '../../ui/cx';

const TABS = [
  { id: 'videos', label: 'Videos' },
  { id: 'on-sale', label: 'On sale' },
  { id: 'about', label: 'About' },
] as const;

export type ChannelTab = (typeof TABS)[number]['id'];

/** The address's `tab` when it is one of the three; none, or an unknown one (an old link, a typo), means Videos. */
export function channelTabOf(params: URLSearchParams): ChannelTab {
  return TABS.find((t) => t.id === params.get('tab'))?.id ?? 'videos';
}

/** The address of a tab's page: no `tab` for Videos and no `page` for the first, so each has one address. */
export function channelAddress(slug: string, tab: ChannelTab, page = 1): string {
  const params = new URLSearchParams();
  if (tab !== 'videos') {
    params.set('tab', tab);
  }
  if (page > 1) {
    params.set('page', String(page));
  }
  const search = params.toString();
  return `/channels/${slug}${search ? `?${search}` : ''}`;
}

/**
 * Videos, On sale and About. Each tab is a link to its address, as the home page's chips are: reload, share and Back
 * keep the tab. A tab opens at its first page.
 */
export function ChannelTabs({ slug, current }: { slug: string; current: ChannelTab }) {
  return (
    <nav aria-label="Channel" className="mb-8 flex gap-1 overflow-x-auto border-b border-line">
      {TABS.map((tab) => (
        <Link
          key={tab.id}
          to={channelAddress(slug, tab.id)}
          data-testid="channel-tab"
          data-tab={tab.id}
          aria-current={tab.id === current ? 'true' : undefined}
          className={cx(
            // 44 px high with its bar: a touch target of at least 40 px.
            '-mb-px inline-flex h-11 shrink-0 items-center border-b-2 px-4 text-sm font-semibold whitespace-nowrap',
            'transition-colors duration-(--duration-fast)',
            tab.id === current ? 'border-ink text-ink' : 'border-transparent text-ink-muted hover:text-ink',
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
