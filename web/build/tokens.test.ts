import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Vitest runs from web/ (the folder of vite.config.ts).
const css = readFileSync('src/styles/index.css', 'utf8');

/** The colour tokens of index.css by name, for the ones written as #rrggbb. */
const colors = Object.fromEntries(
  [...css.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
) as Record<string, string>;

/** WCAG 2.2 relative luminance and contrast ratio (https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio). */
function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(colors[foreground]!), luminance(colors[background]!)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

describe('design tokens', () => {
  it('Text_colours_pass_AA_on_every_surface', () => {
    for (const text of ['ink', 'ink-muted', 'ink-faint']) {
      for (const surface of ['canvas', 'surface', 'raised']) {
        expect(contrast(text, surface), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast('ink', 'hover'), 'ink on hover').toBeGreaterThanOrEqual(4.5);
  });

  it('The_accent_passes_AA_as_text_and_under_text', () => {
    for (const surface of ['canvas', 'surface', 'raised']) {
      expect(contrast('accent', surface), `accent on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast('accent-ink', 'accent')).toBeGreaterThanOrEqual(4.5);
    expect(contrast('accent-ink', 'accent-hover')).toBeGreaterThanOrEqual(4.5);
  });

  it('Status_colours_pass_AA_as_text', () => {
    for (const status of ['success', 'warning', 'danger', 'info']) {
      for (const surface of ['canvas', 'surface', 'raised']) {
        expect(contrast(status, surface), `${status} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('A_controls_edge_passes_3_to_1', () => {
    for (const surface of ['canvas', 'surface', 'raised']) {
      expect(contrast('line-strong', surface), `line-strong on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });
});
