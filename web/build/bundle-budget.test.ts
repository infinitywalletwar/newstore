import { describe, expect, it } from 'vitest';
import { checkBudget, type BundleChunk } from './bundle-budget.ts';

const chunk = (fileName: string, over: Partial<BundleChunk> = {}): BundleChunk => ({
  fileName,
  bytes: 100,
  isEntry: false,
  imports: [],
  css: [],
  moduleIds: [],
  ...over,
});

const options = { maxInitialBytes: 1000, lazyOnly: ['leaflet'] };

describe('bundle budget', () => {
  it('First_load_follows_static_imports_and_skips_lazy_chunks', () => {
    const report = checkBudget(
      [
        chunk('index.js', { isEntry: true, imports: ['vendor.js'], css: ['index.css'] }),
        chunk('vendor.js', { bytes: 300 }),
        // Reached only by import(): nothing lists it in `imports`.
        chunk('tracking.js', { bytes: 5000, css: ['tracking.css'] }),
      ],
      { 'index.css': 50, 'tracking.css': 70 },
      options,
    );

    expect(report.initial.map((f) => f.fileName)).toEqual(['index.js', 'vendor.js', 'index.css']);
    expect(report.initialBytes).toBe(450);
    expect(report.violations).toEqual([]);
  });

  it('Chunks_that_import_each_other_are_counted_once', () => {
    const report = checkBudget(
      [chunk('index.js', { isEntry: true, imports: ['a.js'] }), chunk('a.js', { imports: ['index.js'] })],
      {},
      options,
    );

    expect(report.initialBytes).toBe(200);
  });

  it('A_first_load_over_the_budget_is_a_violation', () => {
    const report = checkBudget([chunk('index.js', { isEntry: true, bytes: 1001 })], {}, options);

    expect(report.violations).toEqual(['The first load is 1001 bytes; the budget is 1000.']);
  });

  it('A_lazy_only_package_in_the_first_load_is_a_violation', () => {
    const report = checkBudget(
      [
        chunk('index.js', { isEntry: true, imports: ['shared.js'] }),
        chunk('shared.js', { moduleIds: ['/web/node_modules/leaflet/dist/leaflet-src.js'] }),
        chunk('player.js', { moduleIds: ['/web/node_modules/leaflet-draw/x.js'] }),
      ],
      {},
      options,
    );

    expect(report.violations).toEqual(['leaflet must stay lazy, but shared.js is part of the first load.']);
  });
});
