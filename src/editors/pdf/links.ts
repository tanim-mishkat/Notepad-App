// Links in a page: which are followed, and where to. Pure.
import type { PdfLink } from './engine';

export type LinkTarget = { type: 'url'; href: string } | { type: 'page'; page: number };

const SCHEMES = ['http:', 'https:', 'mailto:'];

/**
 * Where a link leads, or nothing: only the web, mail and pages of this document. The
 * address is whatever the file says, so nothing else is ever followed.
 */
export function linkTarget(link: PdfLink, pageCount: number): LinkTarget | null {
  if (link.url !== undefined) {
    try {
      // No base: an address without a scheme of its own is not followed.
      const url = new URL(link.url.trim());
      return SCHEMES.includes(url.protocol) ? { type: 'url', href: url.href } : null;
    } catch {
      return null;
    }
  }
  const { page } = link;
  return Number.isInteger(page) && page! >= 0 && page! < pageCount
    ? { type: 'page', page: page! }
    : null;
}

/** What a link says of itself before it is followed: the site, or the address written to. */
export function linkLabel(target: LinkTarget): string {
  if (target.type === 'page') return `Page ${target.page + 1}`;
  const url = new URL(target.href);
  return url.protocol === 'mailto:' ? decodeURIComponent(url.pathname) : url.host;
}
