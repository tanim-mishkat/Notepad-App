// A document is a stranger's markup. It is drawn in a frame of its own that can run
// nothing and fetch nothing, from elements this file makes: only kinds it knows, carrying
// only what it lets through.
import { linkLabel, linkTarget } from '../pdf/links';

/**
 * What the frame may load: styles written into it, and pictures and fonts out of the file
 * itself. No script of any kind, no address on the network.
 */
export const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src blob: data:; font-src blob: data:";

/** No scripts, forms, pop-ups or navigation: only this app reaches in. */
export const SANDBOX = 'allow-same-origin';
/**
 * Safari runs no listener, this app's included, on a frame that may not run scripts. There
 * the frame is allowed them, and the policy above still refuses every script there is.
 */
export const SANDBOX_LISTENING = 'allow-same-origin allow-scripts';

/**
 * No sandbox stops a frame from walking itself to another address, by a link or a refresh,
 * and its own policy has no say in it: only the page that holds it has. This app shows no
 * other frame, so the page forbids them all a second address. Once given, it stays.
 */
export function holdFrames(page: Document = document) {
  if (page.querySelector('meta[data-frames]')) return;
  const meta = page.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = "frame-src 'none'";
  meta.dataset.frames = '';
  page.head.append(meta);
}

/** Between the sheets and around them, in pixels of the screen whatever the zoom. */
export const GAP = 12;

// A sheet with no size of its own is A4 with Word's margins. Whatever the document says
// comes after this and wins.
const FRAME_CSS = `
:root { color-scheme: light; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
html { background: var(--desk); overflow: hidden; touch-action: pan-x pan-y; }
body { margin: 0; }
::selection { background: color-mix(in srgb, var(--accent) 35%, transparent); }
.stage { position: relative; display: flex; flex-direction: column; align-items: center;
  box-sizing: border-box; width: max-content; gap: calc(${GAP}px / var(--scale));
  padding: calc(${GAP}px / var(--scale)) 0; font: 11pt/1.15 sans-serif;
  transform: scale(var(--scale)); transform-origin: 0 0; }
.stage > section { flex: none; box-sizing: border-box; width: 210mm; min-height: 297mm;
  padding: 25.4mm; background: var(--paper); color: black;
  box-shadow: 0 0 0 calc(1px / var(--scale)) var(--line); }
a[role=link] { cursor: pointer; }
a[role=link]:focus-visible { outline: calc(2px / var(--scale)) solid var(--accent);
  outline-offset: calc(1px / var(--scale)); }
.marks { position: absolute; inset: 0; z-index: 2; pointer-events: none;
  mix-blend-mode: multiply; }
.marks > i { position: absolute; border-radius: 2px;
  background: color-mix(in srgb, var(--accent) 28%, transparent); }
.marks > i[data-current] { background: color-mix(in srgb, var(--accent) 55%, transparent);
  outline: calc(1.5px / var(--scale)) solid var(--accent); }
`;

/** The empty frame: its policy first, so nothing after it is read without it. */
export const FRAME_HTML =
  `<!doctype html><html><head><meta charset="utf-8">` +
  `<meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
  `<style>${FRAME_CSS}</style></head><body><div class="stage"></div></body></html>`;

/** Whether this app's listeners run on the frame's document. */
export function hears(frame: Document): boolean {
  let heard = false;
  const listen = () => (heard = true);
  frame.addEventListener('doc-probe', listen);
  frame.dispatchEvent(new Event('doc-probe'));
  frame.removeEventListener('doc-probe', listen);
  return heard;
}

export type DocLink = { type: 'url'; href: string } | { type: 'bookmark'; name: string };

/**
 * Where a link of the document leads, or nothing: the web and mail by the same list the
 * PDF viewer keeps, or a place in this document.
 */
export function docLink(href: string): DocLink | null {
  if (href.startsWith('#')) {
    return href.length > 1 ? { type: 'bookmark', name: href.slice(1) } : null;
  }
  const target = linkTarget({ url: href, rect: { x: 0, y: 0, width: 0, height: 0 } }, 0);
  return target?.type === 'url' ? target : null;
}

/** What a link says of itself before it is followed. Never throws, whatever the address. */
export function docLinkLabel(link: DocLink): string {
  if (link.type === 'bookmark') return 'In this document';
  try {
    return linkLabel(link);
  } catch {
    const url = new URL(link.href);
    return url.host || url.pathname;
  }
}

const SVG = 'http://www.w3.org/2000/svg';
const MATH = 'http://www.w3.org/1998/Math/MathML';

/** Every element a document is drawn with. Anything else becomes a `span`. */
const TAGS: Record<string, Set<string>> = {
  '': new Set(
    (
      'section article header footer p span a table colgroup col tr td ol li sup sub br wbr ' +
      'div img ins del style'
    ).split(' '),
  ),
  [SVG]: new Set('svg g rect ellipse line image foreignObject'.split(' ')),
  [MATH]: new Set(
    (
      'math mfrac mrow mtd munder mover mtable mtr msup msub mn ms mo msqrt mroot munderover ' +
      'msubsup'
    ).split(' '),
  ),
};

/** The properties an element may be given as they come. */
const PROPS = new Set(['id', 'lang', 'colSpan', 'rowSpan', 'dateTime']);

const SERIF =
  /times|cambria|georgia|garamond|palatino|antiqua|baskerville|bodoni|didot|century|roman|mincho|song|ming|(?<!sans[- ]?)serif/i;
const MONO = /courier|consol|mono|menlo|typewriter/i;

/**
 * A font a device may not have is followed by one of its kind that every device has, so
 * the text keeps its character and nothing is fetched for it.
 */
export function withFallback(family: string): string {
  if (/(^|,)\s*(serif|sans-serif|monospace)\s*$/i.test(family)) return family;
  const generic = MONO.test(family) ? 'monospace' : SERIF.test(family) ? 'serif' : 'sans-serif';
  return `${family}, ${generic}`;
}

const FONT_RULE = /(font-family\s*:\s*)([^;}]+)/gi;
const IMPORT = /@import[^;]*;?/gi;
const ELSEWHERE = /url\(\s*['"]?(?!blob:|data:)[^)]*\)/gi;

/**
 * A style sheet made of the document's own words: fonts get their fallbacks, and what
 * would send for anything outside the file is taken out. The frame's policy refuses those
 * whatever is written here; this only spares it the asking.
 */
export const tidyCss = (css: string) =>
  css
    .replace(IMPORT, '')
    .replace(ELSEWHERE, 'none')
    .replace(FONT_RULE, (_, name: string, family: string) => name + withFallback(family.trim()));

/** What the library asks an element to be: a tag, and whatever else it thought of. */
export interface Wanted {
  ns?: string;
  tagName: string;
  className?: string;
  style?: Record<string, string> | string;
  children?: (Wanted | Node | string)[];
  [prop: string]: unknown;
}

export interface Factory {
  make: (wanted: Wanted | Node | string) => Node;
  /** Where each link leads. An element that is not here leads nowhere. */
  links: WeakMap<Element, DocLink>;
}

/** Makes a document's elements in `frame`, which is where they stay. */
export function factoryFor(frame: Document): Factory {
  const links = new WeakMap<Element, DocLink>();

  function make(wanted: Wanted | Node | string): Node {
    if (typeof wanted === 'string') return frame.createTextNode(wanted);
    if (wanted instanceof Node || 'nodeType' in wanted) return wanted as Node;
    const { ns, tagName, className, style, children, ...props } = wanted;
    const nodes = (children ?? []).filter((child) => child != null).map(make);
    if (tagName === '#fragment') {
      const fragment = frame.createDocumentFragment();
      fragment.append(...nodes);
      return fragment;
    }
    // The library's notes to itself.
    if (tagName === '#comment') return frame.createComment('');

    const space = ns === SVG || ns === MATH ? ns : '';
    const known = TAGS[space]!.has(tagName);
    const element = !known
      ? frame.createElement('span')
      : space
        ? frame.createElementNS(space, tagName)
        : frame.createElement(tagName);
    if (className) element.setAttribute('class', className);
    if (typeof style === 'string') element.setAttribute('style', tidyCss(style));
    else if (style && 'style' in element) {
      const { fontFamily, 'font-family': family = fontFamily, ...rest } = style;
      Object.assign((element as HTMLElement).style, rest);
      if (family) (element as HTMLElement).style.fontFamily = withFallback(family);
    }
    for (const [name, value] of Object.entries(props)) {
      if (PROPS.has(name) && value != null) Reflect.set(element, name, value);
    }

    if (tagName === 'style' && known) {
      element.textContent = tidyCss(nodes.map((node) => node.textContent).join(''));
      return element;
    }
    if (tagName === 'a' && known) {
      const link = typeof props.href === 'string' ? docLink(props.href) : null;
      if (link) {
        links.set(element, link);
        element.setAttribute('role', 'link');
        element.setAttribute('tabindex', '0');
        element.setAttribute('title', docLinkLabel(link));
      }
    }
    element.append(...nodes);
    return element;
  }

  return { make, links };
}

/** A picture's address until the picture is wanted: nothing, drawn as nothing. */
export const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
export const placeholder = (index: number) => `${BLANK}#${index}`;
/** Which picture a placeholder stands for. */
export const placeholderIndex = (address: string | null): number =>
  address?.startsWith(`${BLANK}#`) ? Number(address.slice(BLANK.length + 1)) : -1;

const LOCAL = /^(blob:|data:image\/)/i;

/**
 * The last look at what was made, before it is shown: a picture or shape that points
 * anywhere but into the file loses its address, and nothing keeps a handler or a link.
 */
export function settle(root: ParentNode) {
  for (const element of root.querySelectorAll('*')) {
    for (const { name } of [...element.attributes]) {
      const link = name === 'href' && element.localName !== 'image';
      if (/^on/i.test(name) || name === 'srcdoc' || link) element.removeAttribute(name);
    }
    if (element.localName === 'img') {
      if (!LOCAL.test(element.getAttribute('src') ?? '')) element.removeAttribute('src');
      element.setAttribute('alt', '');
      element.setAttribute('decoding', 'async');
    }
    if (element.localName === 'image' && !LOCAL.test(element.getAttribute('href') ?? '')) {
      element.removeAttribute('href');
    }
    for (const name of ['fill', 'stroke']) {
      if (/url\(/i.test(element.getAttribute(name) ?? '')) element.removeAttribute(name);
    }
  }
}
