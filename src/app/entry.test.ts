import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>('/src/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Imports that load with the importing file. `import()` and type imports do not. */
const STATIC =
  /^\s*(?:import|export)\s+(?!type\s)[^;'"]*?from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm;

/** The source without its comments, whose quotes and words are not code. */
const code = (file: string) =>
  sources[file]!.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

function resolve(from: string, specifier: string) {
  if (!specifier.startsWith('.')) return undefined;
  const path = new URL(specifier, `file://${from}`).pathname;
  return [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find((file) => file in sources);
}

/** Files and packages that load together with `file`. */
function loadedWith(file: string) {
  const files: string[] = [];
  const packages: string[] = [];
  for (const [, from, bare] of code(file).matchAll(STATIC)) {
    const specifier = (from ?? bare)!;
    const target = resolve(file, specifier);
    if (target) files.push(target);
    else if (!specifier.startsWith('.')) packages.push(specifier);
  }
  return { files, packages };
}

const IMAGE_TOOLS = '/src/editors/image/';
/** Loaded only on demand itself, and the one other place that may import the image engine. */
const PDF_TOOLS = '/src/editors/pdf/';
const isTest = (file: string) => /\.test\.tsx?$/.test(file);

describe('the image tools', () => {
  it('are found behind a comment with an apostrophe in an import', () => {
    sources['/probe.ts'] = [
      'import {',
      "  // The picture's own size.",
      "  a, /* isn't code */",
      "} from './src/main';",
      "// import './src/app/App';",
    ].join('\n');
    expect(loadedWith('/probe.ts')).toEqual({ files: ['/src/main.tsx'], packages: [] });
    delete sources['/probe.ts'];
  });

  it('are not in the first bundle, nor their engine or its encoders', () => {
    const files = new Set(['/src/main.tsx']);
    const packages = new Set<string>();
    for (const file of files) {
      const loaded = loadedWith(file);
      loaded.files.forEach((target) => files.add(target));
      loaded.packages.forEach((name) => packages.add(name));
    }
    // The walk is real: it reaches the app, and stops at what is loaded later.
    expect([...files]).toEqual(
      expect.arrayContaining(['/src/app/App.tsx', '/src/app/Home.tsx', '/src/db/items.ts']),
    );
    expect([...files].filter((file) => file.startsWith('/src/editors/'))).toEqual([]);
    expect([...files]).not.toContain('/src/convert/imageConvert.ts');
    expect([...packages].filter((name) => name.startsWith('@jsquash'))).toEqual([]);
  });

  it('are loaded with no other screen: everything outside reaches them through import()', () => {
    const outside = Object.keys(sources).filter(
      (file) =>
        !file.startsWith(IMAGE_TOOLS) &&
        !file.startsWith(PDF_TOOLS) &&
        !isTest(file) &&
        file !== '/src/convert/imageConvert.ts',
    );
    const leaks = outside.flatMap((file) =>
      loadedWith(file)
        .files.filter((target) => target.startsWith(IMAGE_TOOLS))
        .map((target) => `${file} -> ${target}`),
    );
    expect(leaks).toEqual([]);

    const lazy = (file: string, target: string) => sources[file]!.includes(`import('${target}')`);
    expect(lazy('/src/app/ItemScreen.tsx', '../editors/image/ImageScreen')).toBe(true);
    expect(lazy('/src/app/KindScreen.tsx', '../editors/image/BatchSheet')).toBe(true);
    expect(lazy('/src/files/FilesScreen.tsx', '../editors/image/BatchSheet')).toBe(true);
  });
});

describe('the PDF engine', () => {
  const LIBRARIES = /pdfjs-dist|@cantoo\/pdf-lib/;
  const CONVERTERS = ['imageToPdf', 'pdfToMd', 'pdfToTxt'].map((name) => `/src/convert/${name}.ts`);

  it('is reached from outside only by import()', () => {
    const outside = Object.keys(sources).filter(
      (file) => !file.startsWith(PDF_TOOLS) && !isTest(file) && !CONVERTERS.includes(file),
    );
    const leaks = outside.flatMap((file) => {
      const { files, packages } = loadedWith(file);
      return [
        ...files.filter((target) => target.startsWith(PDF_TOOLS) || CONVERTERS.includes(target)),
        ...packages.filter((name) => LIBRARIES.test(name)),
      ].map((target) => `${file} -> ${target}`);
    });
    expect(leaks).toEqual([]);

    // The screens that use it, each behind its own import().
    const lazy = (file: string, target: string) => sources[file]!.includes(`import('${target}')`);
    expect(lazy('/src/app/ItemScreen.tsx', '../editors/pdf/PdfScreen')).toBe(true);
    expect(lazy('/src/app/KindScreen.tsx', '../editors/pdf/CombineSheet')).toBe(true);
    expect(lazy('/src/files/FilesScreen.tsx', '../editors/pdf/CombineSheet')).toBe(true);
  });

  it('is caught when a screen outside imports it with the page', () => {
    const file = '/src/app/Probe.tsx';
    sources[file] = "import PdfScreen from '../editors/pdf/PdfScreen';";
    expect(loadedWith(file).files).toEqual(['/src/editors/pdf/PdfScreen.tsx']);
    // And the screen itself does load the engine, so such an import would bring it along.
    const files = new Set(['/src/editors/pdf/PdfScreen.tsx']);
    for (const next of files) loadedWith(next).files.forEach((target) => files.add(target));
    expect([...files]).toContain('/src/editors/pdf/engine/index.ts');
    delete sources[file];
  });

  it('loads no library until one is needed', () => {
    const files = new Set(['/src/editors/pdf/engine/index.ts']);
    const packages = new Set<string>();
    for (const file of files) {
      const loaded = loadedWith(file);
      loaded.files.forEach((target) => files.add(target));
      loaded.packages.forEach((name) => packages.add(name));
    }
    expect([...files]).toContain('/src/editors/pdf/engine/render.ts');
    expect([...packages].filter((name) => LIBRARIES.test(name))).toEqual([]);
  });
});
