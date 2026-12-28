import { decodeText } from '../db/text';

export const MIME = {
  md: 'text/markdown',
  txt: 'text/plain',
  html: 'text/html',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;

export const readText = async (input: Blob) => decodeText(await input.arrayBuffer());

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
};

export const decodeEntities = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] !== '#') return ENTITIES[name] ?? entity;
    const code = Number(name[1].toLowerCase() === 'x' ? `0${name.slice(1)}` : name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });

export const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/** A link with an allowed scheme or none; `undefined` for `javascript:` and the like. */
export function safeUrl(href: string): string | undefined {
  // Browsers ignore control characters inside a scheme.
  // eslint-disable-next-line no-control-regex
  const url = href.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const scheme = /^([^/?#]*?):/.exec(url)?.[1];
  if (scheme === undefined || /^(https?|mailto|tel)$/i.test(scheme)) return url;
}

/** A link that still works outside the app: exported documents have no base address. */
export const externalUrl = (href: string) =>
  /^(https?|mailto|tel):/i.test(href) ? safeUrl(href) : undefined;

const RTL =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;

/** Direction of a paragraph, from its first letter. */
export const textDirection = (text: string): 'ltr' | 'rtl' => {
  const letter = /\p{L}/u.exec(text)?.[0];
  return letter && RTL.test(letter) ? 'rtl' : 'ltr';
};
