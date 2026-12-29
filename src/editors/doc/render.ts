// A document read and drawn: the library's work, let no further than this file lets it.
import type JSZip from 'jszip';
import { BLANK, factoryFor, placeholder, placeholderIndex, settle, type DocLink } from './contain';
import { DocError, toDocError } from './errors';
import { MAX_FILE_BYTES, MAX_PICTURE_BYTES, openPackage, readBounded } from './package';
import { imageType } from './sniff';

/** What the library makes of a file: the few things of it this file touches. */
export interface Parsed {
  documentPart?: object;
  numberingPart?: object;
  _package: {
    get: (path: string) => JSZip.JSZipObject | undefined;
    load: (path: string, type?: string) => Promise<unknown>;
  };
  getPathById: (part: object | undefined, id: string) => string | null;
  loadDocumentImage: (id: string, part?: object) => Promise<string | null>;
  loadNumberingImage: (id: string) => Promise<string | null>;
  blobToURL: (blob: Blob | null) => string | null;
}

const OPTIONS = {
  // The sheets come bare: the frame's own stage holds them.
  inWrapper: false,
  // HTML a document carries inside it is a page of its own. It is not shown.
  renderAltChunks: false,
  // Where Word last broke a page is only a note in the file, and breaking a paragraph
  // there numbers it twice: pages end where the document says they must.
  ignoreLastRenderedPageBreak: true,
  renderChanges: false,
  renderComments: false,
};

/** Reads a `.docx`. Throws a `DocError` that says why it cannot be shown. */
export async function readDoc(blob: Blob): Promise<Parsed> {
  try {
    if (blob.size > MAX_FILE_BYTES) throw new DocError('too-large');
    const buffer = await blob.arrayBuffer();
    await openPackage(buffer);
    const { parseAsync } = await import('docx-preview');
    const model = (await parseAsync(buffer, OPTIONS)) as Parsed;
    // A zip of Office's that is not a text document: a sheet or slides under this name.
    if (!model.documentPart) throw new DocError('format');
    return model;
  } catch (error) {
    throw toDocError(error);
  }
}

export interface Drawn {
  styles: Element[];
  /** One for each stretch of the document that has a page size of its own. */
  sheets: HTMLElement[];
  links: WeakMap<Element, DocLink>;
  /** Nothing in it to read or to look at. */
  empty: boolean;
  /** The elements whose pictures are still in the file. */
  pictures: Element[];
  /** Reads a picture out of the file and into its element. */
  show: (picture: Element) => Promise<void>;
  /** Lets go of everything read out of the file. */
  close: () => void;
}

const addressOf = (picture: Element) => (picture.localName === 'img' ? 'src' : 'href');

/** Draws a document as elements of `frame`, not yet in it. */
export async function drawDoc(model: Parsed, frame: Document): Promise<Drawn> {
  const { renderDocument } = await import('docx-preview');
  const pack = model._package;
  const urls: string[] = [];
  let closed = false;

  const address = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return url;
  };
  const bytesAt = async (path: string) => {
    const entry = pack.get(path);
    return entry && !entry.dir ? readBounded(entry, MAX_PICTURE_BYTES) : null;
  };
  const read = new Map<string, Promise<string | null>>();
  /** A picture's address once read, or nothing: too large, or of no kind a browser draws. */
  const pictureAt = (path: string) => {
    if (!read.has(path)) {
      read.set(
        path,
        bytesAt(path).then((bytes) => {
          const type = bytes && imageType(bytes);
          return type && !closed ? address(new Blob([bytes], { type })) : null;
        }),
      );
    }
    return read.get(path)!;
  };

  // Everything the library takes out of the zip from here on is measured as it comes.
  pack.load = async (path, type) => {
    const bytes = await bytesAt(path);
    if (!bytes) return null;
    if (type === 'uint8array') return bytes;
    return type === 'blob' ? new Blob([bytes]) : new TextDecoder().decode(bytes);
  };
  model.blobToURL = (blob) => (blob ? address(blob) : null);
  // A picture is read when it is about to be seen. Until then its place is kept.
  const paths: string[] = [];
  model.loadDocumentImage = async (id, part) => {
    const path = model.getPathById(part ?? model.documentPart, id);
    return path ? placeholder(paths.push(path) - 1) : BLANK;
  };
  model.loadNumberingImage = async (id) => {
    const path = model.getPathById(model.numberingPart, id);
    return (path && (await pictureAt(path))) || BLANK;
  };

  const { make, links } = factoryFor(frame);
  const all = frame.createDocumentFragment();
  // The library measures its drawings on the next frame, before they are anywhere to be
  // measured, which throws. Whatever is asked of a frame meanwhile is let fail quietly;
  // `attach` measures them once they are on the stage.
  const real = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (callback) =>
    real((time) => {
      try {
        callback(time);
      } catch {
        // Nothing was lost: see above.
      }
    });
  try {
    all.append(...(await renderDocument(model, { ...OPTIONS, h: make as never })));
  } finally {
    globalThis.requestAnimationFrame = real;
  }
  settle(all);

  const pending = new Map<Element, string>();
  for (const picture of all.querySelectorAll('img, image')) {
    const path = paths[placeholderIndex(picture.getAttribute(addressOf(picture)))];
    if (path) pending.set(picture, path);
  }
  const sheets = [...all.children].filter(
    (node): node is HTMLElement => node.localName === 'section',
  );
  return {
    styles: [...all.children].filter((node) => node.localName === 'style'),
    sheets,
    links,
    empty: !sheets.some(
      (sheet) => sheet.textContent?.trim() || sheet.querySelector('img, svg, table'),
    ),
    pictures: [...pending.keys()],
    async show(picture) {
      const path = pending.get(picture);
      if (!path) return;
      pending.delete(picture);
      const url = await pictureAt(path).catch(() => null);
      if (url && !closed) picture.setAttribute(addressOf(picture), url);
    },
    close() {
      closed = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
    },
  };
}

/** Paragraphs put in before the screen is let draw: about a screenful, then some pages. */
const FIRST = 40;
const BATCH = 240;

/** A drawing made too early to be measured is given its size now. */
function sizeShapes(sheet: Element) {
  for (const shape of sheet.querySelectorAll('svg')) {
    try {
      const box = (shape.firstElementChild as SVGGraphicsElement).getBBox();
      shape.setAttribute('width', `${Math.ceil(box.x + box.width)}`);
      shape.setAttribute('height', `${Math.ceil(box.y + box.height)}`);
    } catch {
      // Not drawn, so it has no size to give.
    }
  }
}

/**
 * Puts the sheets on the stage a stretch at a time, so a long document shows its first
 * page at once and never holds the screen for long. Resolves false when it was stopped.
 */
export async function attach(
  stage: Element,
  sheets: Element[],
  signal: AbortSignal,
  onFirst: () => void,
): Promise<boolean> {
  let room = FIRST;
  for (const sheet of sheets) {
    const flows = [...sheet.children].filter((child) => child.localName === 'article');
    const held = flows.map((flow) => {
      const blocks = [...flow.childNodes];
      flow.replaceChildren();
      return blocks;
    });
    stage.append(sheet);
    for (const [index, flow] of flows.entries()) {
      const blocks = held[index]!;
      for (let at = 0; at < blocks.length;) {
        const some = blocks.slice(at, at + room);
        flow.append(...some);
        at += some.length;
        room -= some.length;
        if (room > 0) continue;
        onFirst();
        await new Promise((resolve) => setTimeout(resolve));
        if (signal.aborted) return false;
        room = BATCH;
      }
    }
    sizeShapes(sheet);
  }
  onFirst();
  return true;
}
