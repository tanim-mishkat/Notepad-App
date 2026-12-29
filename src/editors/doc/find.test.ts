import { describe, expect, it } from 'vitest';
import { findIn, fold } from '../pdf/find';
import { indexText, rangesOf } from './find';

async function indexOf(html: string) {
  const inside = document.implementation.createHTMLDocument('');
  inside.body.innerHTML = html;
  return indexText(inside.body);
}

/** What each match of `query` covers in the document, as the document has it. */
async function found(html: string, query: string) {
  const index = await indexOf(html);
  return findIn(index, fold(query).trim()).map((hit) =>
    rangesOf(index, hit)
      .map((range) => range.toString())
      .join('|'),
  );
}

describe('indexText', () => {
  it('reads paragraphs apart and runs together', async () => {
    const index = await indexOf(
      '<section><article><p><span>Hel</span><span>lo</span></p><p><span>World</span></p></article></section>',
    );
    expect(index.text).toBe('hello world');
    expect(index.nodes.map((node) => node.data)).toEqual(['Hel', 'lo', 'World']);
    expect([...index.starts]).toEqual([0, 3, 6]);
  });

  it('keeps cells, lines and notes apart', async () => {
    const index = await indexOf(
      '<table><tr><td><p>a</p></td><td><p>b</p></td></tr></table><p>c<br>d</p><ol><li><p>e</p></li></ol>',
    );
    expect(index.text).toBe('a b c d e');
  });

  it('folds as the search bar folds, and keeps one space for any', async () => {
    const index = await indexOf(
      '<p><span>  Café\u00a0 \t RÉSUMÉ </span><span> ﬁne\u2003x</span></p>',
    );
    expect(index.text).toBe('cafe resume fine x');
  });

  it('pauses on a long document and comes to the same end', async () => {
    const html = Array.from({ length: 3000 }, (_, i) => `<p><span>word${i}</span></p>`).join('');
    let pauses = 0;
    const inside = document.implementation.createHTMLDocument('');
    inside.body.innerHTML = html;
    const now = performance.now;
    let clock = 0;
    performance.now = () => (clock += 1);
    try {
      const index = await indexText(inside.body, async () => void pauses++);
      expect(pauses).toBeGreaterThan(0);
      expect(index.nodes).toHaveLength(3000);
      expect(index.text.startsWith('word0 word1 word2 ')).toBe(true);
      expect(index.text.endsWith(' word2999')).toBe(true);
    } finally {
      performance.now = now;
    }
  });

  it('is empty for an empty document', async () => {
    const index = await indexOf('<section><article><p></p></article></section>');
    expect(index).toEqual({ text: '', nodes: [], starts: new Int32Array() });
    expect(rangesOf(index, { start: 0, end: 1 })).toEqual([]);
  });
});

describe('a match', () => {
  it('is led back to the text it stands in', async () => {
    expect(await found('<p><span>The quick brown fox</span></p>', 'quick')).toEqual(['quick']);
    expect(await found('<p><span>one two one</span></p>', 'ONE')).toEqual(['one', 'one']);
  });

  it('runs through as many nodes as it takes', async () => {
    expect(
      await found(
        '<p><span>Hel</span><b><span>lo wo</span></b><span>rld</span></p>',
        'hello world',
      ),
    ).toEqual(['Hel|lo wo|rld']);
    expect(await found('<p><span>end</span></p><p><span>start</span></p>', 'end start')).toEqual([
      'end|start',
    ]);
  });

  it('covers what was folded away: accents, ligatures and runs of spaces', async () => {
    expect(await found('<p><span>Un café</span></p>', 'cafe')).toEqual(['café']);
    expect(await found('<p><span>the ﬁnal ofﬁce</span></p>', 'fi')).toEqual(['ﬁ', 'ﬁ']);
    expect(await found('<p><span>a   \t b</span></p>', 'a b')).toEqual(['a   \t b']);
    expect(await found('<p><span>  lead</span></p>', 'lead')).toEqual(['lead']);
    expect(await found('<p><span>x </span><span> y</span></p>', 'x y')).toEqual(['x |y']);
  });

  it('is found in scripts written from the right, and in marks that join', async () => {
    expect(await found('<p><span>مرحبا بالعالم</span></p>', 'بالعالم')).toEqual(['بالعالم']);
    expect(await found('<p><span>שָׁלוֹם עולם</span></p>', 'שלום')).toEqual(['שָׁלוֹם']);
    expect(await found('<p><span>বাংলা লেখা</span></p>', 'লেখা')).toEqual(['লেখা']);
    expect(await found('<p><span>日本語のテキスト</span></p>', 'テキスト')).toEqual(['テキスト']);
  });

  it('is not found across what is not there', async () => {
    expect(await found('<p><span>abc</span></p>', 'abd')).toEqual([]);
    expect(await found('<p><span>ab</span></p><p><span>cd</span></p>', 'abcd')).toEqual([]);
  });
});
