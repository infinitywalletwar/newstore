import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration, formatLabel, formatPrice, formatRelative, hueOf, initials } from './format';

describe('format', () => {
  it('A_price_has_two_decimals', () => {
    expect(formatPrice(9.5)).toBe('9.50');
    expect(formatPrice(1234)).toBe('1,234.00');
  });

  it('A_duration_reads_like_a_player_clock', () => {
    expect(formatDuration(5)).toBe('0:05');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3725)).toBe('1:02:05');
  });

  it('A_relative_date_picks_the_largest_unit', () => {
    const now = Date.parse('2026-12-22T12:00:00Z');
    expect(formatRelative('2026-12-22T11:59:40Z', now)).toBe('now');
    expect(formatRelative('2026-12-22T09:00:00Z', now)).toBe('3 hours ago');
    expect(formatRelative('2026-12-21T12:00:00Z', now)).toBe('yesterday');
    expect(formatRelative('2026-11-01T12:00:00Z', now)).toBe('2 months ago');
  });

  it('A_size_uses_the_largest_unit_that_fits', () => {
    expect(formatBytes(900)).toBe('900 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(64 * 1024 * 1024)).toBe('64 MB');
  });

  it('A_format_reads_as_its_label', () => {
    expect(formatLabel('Dvd')).toBe('DVD');
    expect(formatLabel('Usb')).toBe('USB');
    expect(formatLabel('Digital')).toBe('Digital');
    // A format the app does not know yet is shown as the API sent it.
    expect(formatLabel('BluRay')).toBe('BluRay');
  });

  it('Initials_and_hues_are_stable', () => {
    expect(initials('Orbital Kitchen')).toBe('OK');
    expect(initials('ann')).toBe('A');
    expect(initials('  ')).toBe('?');
    expect(hueOf('v1')).toBe(hueOf('v1'));
    expect(hueOf('v1')).toBeLessThan(360);
  });
});
