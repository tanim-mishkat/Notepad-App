// Links in a page: which are followed, and where to. Pure. Everything here is read from
// the file, so nothing in it is trusted to be what its type says, and nothing throws.
import type { PdfLink } from './engine';

type Rect = PdfLink['rect'];

export type LinkTarget = { type: 'url'; href: string } | { type: 'page'; page: number };

const SCHEMES = ['http:', 'https:', 'mailto:'];
/** The most of an address that is shown: the rest tells a reader nothing. */
const MAX_LABEL = 80;

/**
 * Where a link leads, or nothing: only the web, mail and pages of this document. The
 * address is whatever the file says, so nothing else is ever followed.
 */
export function linkTarget(link: PdfLink, pageCount: number): LinkTarget | null {
  try {
    if (link.url !== undefined) {
      if (typeof link.url !== 'string') return null;
      // No base: an address without a scheme of its own is not followed.
      const url = new URL(link.url.trim());
      return SCHEMES.includes(url.protocol) ? { type: 'url', href: url.href } : null;
    }
    const { page } = link;
    return Number.isInteger(page) && page! >= 0 && page! < pageCount
      ? { type: 'page', page: page! }
      : null;
  } catch {
    return null;
  }
}

const short = (text: string) => (text.length > MAX_LABEL ? `${text.slice(0, MAX_LABEL)}…` : text);

/** What a link says of itself before it is followed: the site, or the address written to. */
export function linkLabel(target: LinkTarget): string {
  if (target.type === 'page') return `Page ${target.page + 1}`;
  try {
    const url = new URL(target.href);
    if (url.protocol !== 'mailto:') return short(url.host);
    try {
      return short(decodeURIComponent(url.pathname));
    } catch {
      // Not the escapes it looks like: shown as written.
      return short(url.pathname);
    }
  } catch {
    return short(String(target.href));
  }
}

export interface PageLink {
  rect: Rect;
  target: LinkTarget;
  label: string;
}

const finite = (rect: Rect | undefined): rect is Rect =>
  !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite);

/** The links of a page that can be followed, each with its place and what it says. */
export function pageLinks(links: readonly PdfLink[], pageCount: number): PageLink[] {
  const found: PageLink[] = [];
  for (const link of Array.isArray(links) ? links : []) {
    try {
      const target = linkTarget(link, pageCount);
      if (target && finite(link.rect)) {
        found.push({ rect: link.rect, target, label: linkLabel(target) });
      }
    } catch {
      // One link that is not what it should be does not take the page with it.
    }
  }
  return found;
}
