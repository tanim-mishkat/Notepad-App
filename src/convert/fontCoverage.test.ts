// @vitest-environment node
import { createRequire } from 'node:module';
import roboto from 'pdfmake/build/fonts/Roboto';
import { expect, it } from 'vitest';
import { needsRenderedPages } from './fontCoverage';

// fontkit is what pdfmake's own PDF writer reads fonts with.
const fromPdfmake = createRequire(createRequire(import.meta.url).resolve('pdfmake/package.json'));
const fontkit = createRequire(fromPdfmake.resolve('pdfkit'))('fontkit') as {
  create(data: Uint8Array): { hasGlyphForCodePoint(code: number): boolean };
};

it('claims exactly the characters that all four Roboto faces can draw', () => {
  const faces = Object.values(roboto.vfs).map((file) =>
    fontkit.create(Buffer.from(file.data, 'base64')),
  );
  expect(faces).toHaveLength(4);
  const wrong: string[] = [];
  for (let code = 0x20; code <= 0x1ffff; code++) {
    // The font's few private-use glyphs mean nothing in a note.
    if (code >= 0xe000 && code <= 0xf8ff) continue;
    const covered = faces.every((face) => face.hasGlyphForCodePoint(code));
    if (needsRenderedPages(String.fromCodePoint(code)) === covered) wrong.push(code.toString(16));
  }
  expect(wrong).toEqual([]);
});
