// How the app writes numbers, dates and sizes. One place, so two pages never write the same value two ways.

const PRICE = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DATE = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });
const DATE_TIME = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const RELATIVE = new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' });
const COUNT = new Intl.NumberFormat('en-US', { notation: 'compact' });

/** `9.5` is "9.50". The services send a price as a number with no currency, so none is shown. */
export const formatPrice = (price: number): string => PRICE.format(price);

const FORMAT_LABELS: Record<string, string> = { Dvd: 'DVD', Usb: 'USB' };

/** How an edition's format reads: the API sends `Dvd` and `Usb`, a person reads "DVD" and "USB". Unknown ones as sent. */
export const formatLabel = (format: string): string => FORMAT_LABELS[format] ?? format;

/** A count as a card shows it: 999, 1.2K, 12K, 1.5M. */
export const formatCount = (count: number): string => COUNT.format(count);

/** "Dec 22, 2026". */
export const formatDate = (iso: string): string => DATE.format(new Date(iso));

/** "Dec 22, 2026, 3:04 PM". */
export const formatDateTime = (iso: string): string => DATE_TIME.format(new Date(iso));

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "3 days ago", "yesterday", "in 5 minutes"; "now" within a minute. */
export function formatRelative(iso: string, now = Date.now()): string {
  const seconds = (new Date(iso).getTime() - now) / 1000;
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) {
      return RELATIVE.format(Math.round(seconds / size), unit);
    }
  }
  return 'now';
}

/** A video's length: 65 is "1:05", 3725 is "1:02:05". */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}

/** A file's size: "640 KB", "1.2 GB". */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Up to two initials of a name: "Orbital Kitchen" is "OK". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '')).toUpperCase() || '?';
}

/** A hue (0 to 359) that is always the same for the same text: the colour of an avatar or of a cover without a picture. */
export function hueOf(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash % 360;
}
