import type { Plugin } from 'vite';

/** One JavaScript file of the build, cut down to what the budget needs. */
export interface BundleChunk {
  fileName: string;
  bytes: number;
  isEntry: boolean;
  /** The chunks this one imports statically. A chunk reached only by `import()` is not here. */
  imports: string[];
  /** The style sheets the page loads together with this chunk. */
  css: string[];
  /** The source modules bundled into this chunk. */
  moduleIds: string[];
}

export interface BudgetOptions {
  /** The most the first load may weigh: JavaScript and CSS, not compressed. */
  maxInitialBytes: number;
  /** Packages that only a lazy chunk may contain. */
  lazyOnly: string[];
}

export interface BudgetReport {
  initial: { fileName: string; bytes: number }[];
  initialBytes: number;
  violations: string[];
}

/**
 * The first load is the entry chunk, every chunk it imports statically (and theirs), and their style sheets: what a
 * browser must fetch before the first page shows. A chunk behind `import()` is not part of it.
 */
export function checkBudget(
  chunks: BundleChunk[],
  cssBytes: Record<string, number>,
  options: BudgetOptions,
): BudgetReport {
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const reached = new Set<string>();
  const walk = (fileName: string): void => {
    const chunk = byName.get(fileName);
    if (!chunk || reached.has(fileName)) {
      return;
    }
    reached.add(fileName);
    chunk.imports.forEach(walk);
  };
  chunks.filter((c) => c.isEntry).forEach((c) => walk(c.fileName));

  const scripts = [...reached].map((name) => byName.get(name)!);
  const styles = [...new Set(scripts.flatMap((c) => c.css))];
  const initial = [
    ...scripts.map((c) => ({ fileName: c.fileName, bytes: c.bytes })),
    ...styles.map((fileName) => ({ fileName, bytes: cssBytes[fileName] ?? 0 })),
  ];
  const initialBytes = initial.reduce((sum, f) => sum + f.bytes, 0);

  const violations: string[] = [];
  if (initialBytes > options.maxInitialBytes) {
    violations.push(`The first load is ${initialBytes} bytes; the budget is ${options.maxInitialBytes}.`);
  }
  for (const name of options.lazyOnly) {
    const marker = `/node_modules/${name}/`;
    for (const chunk of scripts) {
      if (chunk.moduleIds.some((id) => id.includes(marker))) {
        violations.push(`${name} must stay lazy, but ${chunk.fileName} is part of the first load.`);
      }
    }
  }
  return { initial, initialBytes, violations };
}

/**
 * Fails `vite build` when the first load passes the budget or contains a package that must stay lazy, and prints
 * what the first load is made of. It runs in `writeBundle`, where the chunks are final (minified) and each one still
 * knows its source modules, which the files on disk no longer do.
 */
export function bundleBudget(options: BudgetOptions): Plugin {
  return {
    name: 'newstore:bundle-budget',
    apply: 'build',
    enforce: 'post',
    writeBundle(_outputOptions, bundle) {
      const chunks: BundleChunk[] = [];
      const cssBytes: Record<string, number> = {};
      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk') {
          chunks.push({
            fileName: file.fileName,
            bytes: Buffer.byteLength(file.code),
            isEntry: file.isEntry,
            imports: file.imports,
            css: [...(file.viteMetadata?.importedCss ?? [])],
            moduleIds: file.moduleIds,
          });
        } else if (file.fileName.endsWith('.css')) {
          cssBytes[file.fileName] = Buffer.byteLength(file.source);
        }
      }

      const report = checkBudget(chunks, cssBytes, options);
      const kB = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
      const lines = report.initial.map((f) => `  ${f.fileName.padEnd(44)} ${kB(f.bytes).padStart(10)}`);
      this.info(
        `first load: ${kB(report.initialBytes)} of ${kB(options.maxInitialBytes)} (JavaScript and CSS, not compressed)\n${lines.join('\n')}`,
      );
      if (report.violations.length > 0) {
        this.error(report.violations.join('\n'));
      }
    },
  };
}
