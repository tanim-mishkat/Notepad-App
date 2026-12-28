// @vitest-environment node
import { describe, expect, it } from 'vitest';
import mdToDocx from './mdToDocx';
import mdToHtml from './mdToHtml';
import mdToPdf from './mdToPdf';
import mdToTxt from './mdToTxt';
import { decodeEntities } from './shared';

describe('entities', () => {
  it('knows the common names and only those', () => {
    expect(decodeEntities('caf&eacute; 5 &euro; 20&deg; &alpha;&rarr;&frac12;&nbsp;')).toBe(
      'café 5 € 20° α→½\u00a0',
    );
    expect(decodeEntities('&constructor; &toString; &__proto__;')).toBe(
      '&constructor; &toString; &__proto__;',
    );
  });

  it('reads numbers as a browser would, without controls or half characters', () => {
    expect(decodeEntities('a&#9;b&#x1;c&#13;d')).toBe('a b c d');
    expect(decodeEntities('&#128;&#147;x&#xd800;&#xffff;y')).toBe('€“xy');
    expect(decodeEntities('&#x1F600;&#99999999;')).toBe('😀&#99999999;');
  });
});

describe('deep nesting', () => {
  const inputs = {
    quotes: `${'>'.repeat(2000)} deep`,
    'spaced quotes': `${'> '.repeat(2000)}deep`,
    'list markers': `${'- '.repeat(2000)}deep`,
    'indented lists': Array.from({ length: 300 }, (_, i) => `${'  '.repeat(i)}- n${i}`)
      .concat('', 'deep')
      .join('\n'),
  };
  const converters = { mdToTxt, mdToHtml, mdToDocx, mdToPdf };

  it.each(Object.entries(inputs))('does not overflow on %s', { timeout: 60_000 }, async (_, md) => {
    for (const convert of Object.values(converters)) {
      expect((await convert(new Blob([md]), 'n')).size).toBeGreaterThan(0);
    }
    expect(await (await mdToTxt(new Blob([md]), 'n')).text()).toContain('deep');
  });
});
