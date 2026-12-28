// Random notes for the tests: the text and shapes that have broken Markdown before.
import type { JSONContent } from '@tiptap/core';

export function randomness(seed: number) {
  // Seeded, so a failure repeats.
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const below = (n: number) => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]) => list[below(list.length)]!;
  const chance = (p: number) => random() < p;
  const times = <T>(n: number, make: () => T) => Array.from({ length: n }, make);
  return { random, below, pick, chance, times };
}

export type Randomness = ReturnType<typeof randomness>;

export const WORDS = [
  ...['word', 'two words', 'a', 'B', '5', 'a_b', '_x_', '__init__', 'R&D', '&amp;', '&nbsp;'],
  ...['&copy;', '<x>', '<', '>', '# x', '#', '- y', '1. z', '2) w', '> q', '---', '===', '***'],
  ...['[1]', '[x]', '[ ]', '[a](b)', '![a](b)', '!', '`', '``', '*', '**', '~', '~~', '|', 'a\\|b'],
  ...['\\', '\\|', ' ', '  ', '\t', '\u00a0', '🙂', '👨‍👩‍👧', 'é', 'テ', '。', '.', ':', '(', ')'],
  ...[
    '"',
    '-',
    '+',
    '=',
    '^',
    '$5',
    '$10',
    '$$',
    '$a_1$',
    '{',
    '}',
    'J. K. Rowling',
    'p. 45',
    'a)',
  ],
  ...['iv.', 'D.', '[[x]]', '[^1]', '[!note]', '[r]: https://a.io', '</body>', '<head>', '<tr>'],
  ...['<?php', '<!DOCTYPE html>', '<![CDATA[', '<br>', '<!-- c -->', 'http://a.io', 'www.a.io'],
  ...['a@b.io', 'https://x.io/~me', 'https://x.io/_next/a', 'https://x.io/Foo_(bar)'],
  ...[
    '\u2028',
    '\u2029',
    '€',
    '✅',
    '★★',
    '、',
    '\\(x\\)',
    '\\.',
    'H~2~O',
    '![a ![b](c) [d](e)](f)',
  ],
];

export const HREFS = [
  'https://a.io',
  'https://a.io/b_c',
  'https://a.io/x_(y)',
  'https://a.io/?q=a|b&c=1',
  'https://a.io/a)b',
  'https://a.io/a b',
  'https://x.io/~me',
  'mailto:a@b.io',
  './rel.md',
];

export function documents({ below, pick, chance, times }: Randomness) {
  const node = (type: string, content?: JSONContent[], attrs?: object): JSONContent => ({
    type,
    ...(attrs && { attrs }),
    ...(content?.length && { content }),
  });
  const words = () => times(1 + below(3), () => pick(WORDS)).join(pick([' ', ' ', '']));

  const inline = (): JSONContent[] =>
    times(1 + below(4), () => {
      if (chance(0.06)) return node('hardBreak');
      if (chance(0.04)) return node('image', undefined, { src: 'a.png', alt: pick(WORDS) });
      const marks: JSONContent['marks'] = ['bold', 'italic', 'strike', 'code']
        .filter(() => chance(0.15))
        .map((type) => ({ type }));
      if (chance(0.12)) marks.push({ type: 'link', attrs: { href: pick(HREFS) } });
      return { type: 'text', text: words(), marks };
    });

  const paragraph = () => node('paragraph', chance(0.2) ? [] : inline());
  const heading = () => node('heading', chance(0.2) ? [] : inline(), { level: 1 + below(4) });
  const code = () => {
    const text = pick([
      ...['', 'x = 1', '```\nfenced\n```', '- [ ] not a task\n\n', 'a < b & [c]', '\n'],
      ...['\tindented\n\t\ttwice', '    four\n\n\n  two  ', '  \n x', '</body>'],
    ]);
    return node('codeBlock', text ? [{ type: 'text', text }] : [], {
      language: pick(['', '', 'ts', 'c++']),
    });
  };

  const table = (): JSONContent => {
    const columns = 1 + below(3);
    const row = (cell: string) =>
      node(
        'tableRow',
        times(columns, () => node(cell, [paragraph()])),
      );
    return node('table', [row('tableHeader'), ...times(below(3), () => row('tableCell'))]);
  };

  function list(depth: number): JSONContent {
    const type = pick(['bulletList', 'orderedList', 'taskList']);
    const items = times(1 + below(3), () => {
      const rest = depth < 3 ? times(chance(0.3) ? 1 + below(2) : 0, () => block(depth + 1)) : [];
      const content = [paragraph(), ...rest];
      return type === 'taskList'
        ? node('taskItem', content, { checked: chance(0.5) })
        : node('listItem', content);
    });
    const start = type === 'orderedList' && chance(0.3) ? pick([0, 4, 9, 99]) : undefined;
    return node(type, items, start === undefined ? undefined : { start });
  }

  const quote = (depth: number) =>
    node(
      'blockquote',
      times(1 + below(2), () => (depth < 3 ? block(depth + 1) : paragraph())),
    );

  function block(depth = 0): JSONContent {
    const make = pick([
      paragraph,
      paragraph,
      paragraph,
      heading,
      () => list(depth),
      () => list(depth),
      () => quote(depth),
      code,
      table,
      () => node('horizontalRule'),
    ]);
    return make();
  }

  const document = () =>
    node(
      'doc',
      times(1 + below(5), () => block()),
    );

  return { node, inline, paragraph, list, table, code, block, document };
}

/** Lines of Markdown as other tools write it, broken or not. */
export function markdown({ below, pick, chance, times }: Randomness) {
  const line = () => {
    const text = times(1 + below(4), () => pick(WORDS)).join(pick([' ', ' ', '']));
    const start = pick([
      ...[
        '',
        '',
        '',
        '# ',
        '## ',
        '- ',
        '* ',
        '1. ',
        '3) ',
        '> ',
        '- [ ] ',
        '- [x] ',
        '    ',
        '  ',
      ],
      ...['| ', '```', '~~~', '<div>', '<p', '[r]: ', '[^1]: ', '\t', '> - ', '- > ', '1. - '],
    ]);
    const end = start === '| ' ? ` | ${pick(WORDS)} |` : pick(['', '', '', '  ', '\\', ' |']);
    return start + text + end;
  };
  return () =>
    times(1 + below(6), () => {
      if (chance(0.12))
        return `| a | b |\n| --- | --- |\n| ${line()} | 2 |${pick(['', ' extra |'])}`;
      if (chance(0.05)) return `<!DOCTYPE html>\n<html>\n<head>\n<script>\n${line()}\n</script>`;
      return line();
    }).join(pick(['\n', '\n\n']));
}
