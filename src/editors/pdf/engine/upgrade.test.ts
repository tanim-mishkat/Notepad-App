// @vitest-environment node
// What a pdf.js upgrade could change under this package with no other unit test noticing.
import { readdirSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { makePdf, useFakeWorker } from './fixture';
import { closeRaw, getPage, openRaw } from './pdfjs';

beforeAll(useFakeWorker);

const PACKAGE = 'node_modules/pdfjs-dist';
const source = (file: string) => readFileSync(`${PACKAGE}/legacy/build/${file}`, 'utf8');

describe('pdf.js', () => {
  // If this fails, `withoutFrames` in render.ts does nothing and pictures made in a hidden
  // tab stall. Find where the new version schedules a render task's next slice, and check
  // the hidden-tab browser case.
  it('still has the private switch for drawing without animation frames', async () => {
    const doc = await openRaw(await makePdf());
    const page = await getPage(doc, 0);
    const viewport = page.getViewport({ scale: 1 });
    const task = page.render({ canvas: {} as HTMLCanvasElement, viewport });
    task.promise.catch(() => {});
    expect(task).toHaveProperty('_internalRenderTask._useRequestAnimationFrame');
    task.cancel();
    expect(source('pdf.mjs')).toContain('if (this._useRequestAnimationFrame)');
    await closeRaw(doc);
  });

  // The app is used offline: whatever pdf.js asks for by URL has to be installed with it.
  it('asks only for character maps and fonts that are precached', () => {
    const config = readFileSync('vite.config.ts', 'utf8');
    expect(config).not.toContain('runtimeCaching');
    const patterns = /globPatterns: \[([^\]]*)\]/.exec(config)![1].match(/(?<=')[^'\n]+(?=')/g)!;
    const wanted = [
      ...readdirSync(`${PACKAGE}/cmaps`)
        .filter((file) => file.endsWith('.bcmap'))
        .map((file) => `cmaps/${file}`),
      'standard_fonts/FoxitSymbol.pfb',
      'standard_fonts/FoxitDingbats.pfb',
    ];
    const missed = wanted.filter(
      (file) => !patterns.some((pattern) => matchesGlob(`pdfjs/1.0.0/${file}`, pattern)),
    );
    expect(missed).toEqual([]);
    // The reason no other standard font is listed.
    expect(source('pdf.worker.mjs')).toContain(
      'this.options.useSystemFonts && name !== "Symbol" && name !== "ZapfDingbats"',
    );
  });
});
