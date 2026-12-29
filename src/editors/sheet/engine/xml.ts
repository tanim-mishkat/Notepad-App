// Just enough XML for spreadsheet parts: workers have no `DOMParser`.

export interface Tag {
  name: string;
  attributes: Record<string, string>;
  /** `<a/>` */
  empty: boolean;
  closing: boolean;
}

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<(\/?)([^\s/<>]+)((?:\s+[^\s=/<>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTRIBUTE = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export const unescapeXml = (text: string) =>
  text.includes('&')
    ? text.replace(/&(#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (entity, name: string) => {
        if (name[0] !== '#') return NAMED[name]!;
        const code = Number(name[1] === 'x' ? `0${name.slice(1)}` : name.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
      })
    : text;

export const escapeXml = (text: string) =>
  text
    // XML has no way to hold these.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\r', '&#13;');

export function attributesOf(source: string): Record<string, string> {
  // No prototype: an attribute may be named anything.
  const attributes = Object.create(null) as Record<string, string>;
  for (const [, name, double, single] of source.matchAll(ATTRIBUTE)) {
    attributes[name!] = unescapeXml(double ?? single!);
  }
  return attributes;
}

/** Calls back for each tag and each run of text, in order. */
export function scanXml(xml: string, tag: (tag: Tag) => void, text?: (text: string) => void) {
  for (const match of xml.matchAll(TOKEN)) {
    const [, cdata, closing, name, attributes, empty, plain] = match;
    if (name) {
      tag({
        name,
        attributes: attributesOf(attributes!),
        empty: !!empty,
        closing: !!closing,
      });
    } else if (plain !== undefined) text?.(unescapeXml(plain));
    else if (cdata !== undefined) text?.(cdata);
  }
}
