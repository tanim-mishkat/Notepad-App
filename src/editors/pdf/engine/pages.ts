import {
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFObject,
  PDFObjectCopier,
  PDFPage,
  PDFRef,
  PDFStream,
  PDFString,
  concatTransformationMatrix,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
  type PDFPageLeaf,
} from '@cantoo/pdf-lib';
import { apply, isSideways, normalizeRotation, type Matrix } from './geometry';
import { breathe } from './queue';
import { MAX_WRITE_BYTES, PdfError, type PageRef, type PageSize, type Size } from './types';
import { geometry, load, ownContents, save } from './writer';

const name = PDFName.of;

/** The annotations of a page; anything else in the list is left out. */
function annotations(node: PDFPageLeaf): { ref: PDFObject; dict: PDFDict }[] {
  const list = node.Annots()?.asArray() ?? [];
  return list.flatMap((ref) => {
    const dict = node.context.lookup(ref);
    return dict instanceof PDFDict ? [{ ref, dict }] : [];
  });
}

/** A named destination, from the old dictionary or the name tree. */
function named(doc: PDFDocument, key: string): PDFObject | undefined {
  const old = doc.catalog.lookup(name('Dests'));
  if (old instanceof PDFDict) return old.lookup(name(key));
  const names = doc.catalog.lookup(name('Names'));
  if (!(names instanceof PDFDict)) return;
  const search = (node: PDFObject | undefined, depth: number): PDFObject | undefined => {
    if (!(node instanceof PDFDict) || depth > 20) return;
    const leaf = node.lookup(name('Names'));
    if (leaf instanceof PDFArray) {
      for (let i = 0; i + 1 < leaf.size(); i += 2) {
        const at = leaf.lookup(i);
        if ((at instanceof PDFString || at instanceof PDFHexString) && at.decodeText() === key) {
          return leaf.lookup(i + 1);
        }
      }
    }
    const kids = node.lookup(name('Kids'));
    if (!(kids instanceof PDFArray)) return;
    for (let i = 0; i < kids.size(); i++) {
      const found = search(kids.lookup(i), depth + 1);
      if (found) return found;
    }
  };
  return search(names.lookup(name('Dests')), 0);
}

/** The `[page, ...]` array that a link within the document leads to. */
function destination(doc: PDFDocument, annot: PDFDict): PDFArray | undefined {
  let target = annot.lookup(name('Dest'));
  const action = annot.lookup(name('A'));
  if (!target && action instanceof PDFDict && action.lookup(name('S')) === name('GoTo')) {
    target = action.lookup(name('D'));
  }
  if (target instanceof PDFName || target instanceof PDFString || target instanceof PDFHexString) {
    target = named(doc, target.decodeText());
  }
  if (target instanceof PDFDict) target = target.lookup(name('D'));
  return target instanceof PDFArray ? target : undefined;
}

interface Link {
  /** The source page and the place in its annotation list. */
  page: number;
  at: number;
  target: number;
  rest: PDFObject[];
}

interface Source {
  doc: PDFDocument;
  pages: PDFPage[];
  copier: PDFObjectCopier;
  wanted: Set<number>;
  links: Link[];
}

/**
 * Cuts every reference from a page to other pages before copying, which would otherwise
 * bring them along unseen: back-references, article threads and links. Links to pages that
 * are kept are noted, to be made again.
 */
function detach(source: Source) {
  const { doc, pages, wanted, links } = source;
  const index = new Map(pages.map((page, i) => [page.ref, i]));
  for (const { node } of pages) {
    for (const { dict } of annotations(node)) dict.delete(name('P'));
  }
  for (const page of wanted) {
    const { node } = pages[page];
    node.delete(name('B'));
    node.delete(name('AA'));
    const kept: PDFObject[] = [];
    for (const { ref, dict } of annotations(node)) {
      dict.delete(name('AA'));
      const array = destination(doc, dict);
      if (array) {
        const first = array.get(0);
        const target = first instanceof PDFRef ? index.get(first) : undefined;
        // A link to a page that is left out would lead nowhere.
        const gone = target === undefined || !wanted.has(target);
        if (gone && dict.lookup(name('Subtype')) === name('Link')) continue;
        dict.delete(name('Dest'));
        dict.delete(name('A'));
        if (!gone) {
          links.push({ page, at: kept.length, target, rest: array.asArray().slice(1) });
        }
      }
      kept.push(ref);
    }
    if (node.Annots()) node.set(name('Annots'), doc.context.obj(kept));
  }
}

/** Puts back the form that the copied widgets belong to; merged names are kept apart. */
function rebuildForm(out: PDFDocument, sources: Source[], pages: PDFPage[], owners: Source[]) {
  const present = new Set<PDFRef>();
  const roots = new Map<PDFRef, Source>();
  pages.forEach((page, i) => {
    for (const { ref, dict } of annotations(page.node)) {
      if (dict.lookup(name('Subtype')) !== name('Widget') || !(ref instanceof PDFRef)) continue;
      present.add(ref);
      let root = ref;
      for (let depth = 0; depth < 32; depth++) {
        const parent: PDFObject | undefined = out.context.lookup(root, PDFDict).get(name('Parent'));
        if (!(parent instanceof PDFRef)) break;
        root = parent;
      }
      if (!roots.has(root)) roots.set(root, owners[i]);
    }
  });
  if (!roots.size) return;

  // Widgets of this field on pages that were left out.
  const reaches = (ref: PDFObject, depth: number): boolean => {
    const dict = out.context.lookup(ref);
    const kids = dict instanceof PDFDict ? dict.lookup(name('Kids')) : undefined;
    if (!(kids instanceof PDFArray) || depth > 32) return present.has(ref as PDFRef);
    const kept = kids.asArray().filter((kid) => reaches(kid, depth + 1));
    (dict as PDFDict).set(name('Kids'), out.context.obj(kept));
    return kept.length > 0;
  };

  const taken = new Map<string, Source>();
  const fields = [...roots].filter(([ref]) => reaches(ref, 0));
  for (const [ref, source] of fields) {
    const dict = out.context.lookup(ref, PDFDict);
    const title = dict.lookup(name('T'));
    if (!(title instanceof PDFString || title instanceof PDFHexString)) continue;
    const text = title.decodeText();
    let unique = text;
    // Fields of one name are one field, which is right only within a document.
    for (let n = 2; taken.has(unique) && taken.get(unique) !== source; n++) unique = `${text}_${n}`;
    if (unique !== text) dict.set(name('T'), PDFHexString.fromText(unique));
    taken.set(unique, source);
  }

  const form = out.context.obj({ Fields: fields.map(([ref]) => ref) });
  for (const { doc, copier } of sources) {
    const from = doc.catalog.lookup(name('AcroForm'));
    if (!(from instanceof PDFDict)) continue;
    for (const key of ['DR', 'DA', 'Q', 'NeedAppearances']) {
      const value = from.get(name(key));
      if (value && !form.has(name(key))) form.set(name(key), copier.copy(value));
    }
  }
  out.catalog.set(name('AcroForm'), out.context.register(form));
}

/** Without this, layers that were hidden would show. */
function copyLayers(out: PDFDocument, sources: Source[]) {
  let layers: PDFDict | undefined;
  for (const { doc, copier } of sources) {
    const from = doc.catalog.get(name('OCProperties'));
    if (!from) continue;
    const copy = out.context.lookup(copier.copy(from));
    if (!(copy instanceof PDFDict)) continue;
    if (!layers) {
      layers = copy;
      out.catalog.set(name('OCProperties'), layers);
      continue;
    }
    const join = (to: PDFDict, more: PDFDict, key: string) => {
      const extra = more.lookup(name(key));
      if (!(extra instanceof PDFArray)) return;
      let list = to.lookup(name(key));
      if (!(list instanceof PDFArray)) to.set(name(key), (list = out.context.obj([])));
      for (const item of extra.asArray()) (list as PDFArray).push(item);
    };
    join(layers, copy, 'OCGs');
    const [to, more] = [layers.lookup(name('D')), copy.lookup(name('D'))];
    if (to instanceof PDFDict && more instanceof PDFDict) join(to, more, 'OFF');
  }
}

function copyMetadata(out: PDFDocument, from: PDFDocument) {
  try {
    const [title, author, subject] = [from.getTitle(), from.getAuthor(), from.getSubject()];
    if (title) out.setTitle(title);
    if (author) out.setAuthor(author);
    if (subject) out.setSubject(subject);
  } catch {
    // A field of the wrong type is not worth failing for.
  }
}

export async function assemble(
  blobs: Blob[],
  refs: PageRef[],
  signal?: AbortSignal,
): Promise<Blob> {
  if (!refs.length) throw new PdfError('empty');
  const used = new Set(refs.map((ref) => blobs[ref.source]));
  if (used.has(undefined!)) throw new PdfError('invalid');
  const bytes = [...used].reduce((total, blob) => total + blob.size, 0);
  if (bytes > MAX_WRITE_BYTES) throw new PdfError('too-large');

  const out = await PDFDocument.create();
  // The same file given twice is loaded, and its resources copied, once.
  const sources = new Map<Blob, Source>();
  for (const { source, page } of refs) {
    const blob = blobs[source];
    let entry = sources.get(blob);
    if (!entry) {
      await breathe(signal);
      const doc = await load(blob);
      await doc.flush();
      const copier = PDFObjectCopier.for(doc.context, out.context);
      entry = { doc, pages: doc.getPages(), copier, wanted: new Set(), links: [] };
      sources.set(blob, entry);
    }
    if (!entry.pages[page]) throw new PdfError('invalid');
    entry.wanted.add(page);
  }
  const all = [...sources.values()];
  all.forEach(detach);

  const copies: PDFPage[] = [];
  const owners: Source[] = [];
  const first = new Map<Source, Map<number, PDFPage>>(all.map((source) => [source, new Map()]));
  for (const { source, page, rotate } of refs) {
    await breathe(signal);
    const entry = sources.get(blobs[source])!;
    const node = entry.copier.copy(entry.pages[page].node) as PDFPageLeaf;
    ownContents(node);
    const annots = node.lookup(name('Annots'));
    if (annots instanceof PDFArray) node.set(name('Annots'), annots.clone());
    const copy = PDFPage.of(node, out.context.register(node), out);
    out.addPage(copy);
    if (rotate) {
      copy.setRotation(degrees(normalizeRotation(copy.getRotation().angle + rotate)));
    }
    copies.push(copy);
    owners.push(entry);
    if (!first.get(entry)!.has(page)) first.get(entry)!.set(page, copy);
  }

  for (const source of all) {
    const at = first.get(source)!;
    for (const link of source.links) {
      const annot = annotations(at.get(link.page)!.node)[link.at];
      const rest = link.rest.map((value) => value.clone(out.context));
      annot?.dict.set(name('Dest'), out.context.obj([at.get(link.target)!.ref, ...rest]));
    }
  }
  rebuildForm(out, all, copies, owners);
  copyLayers(out, all);
  copyMetadata(out, all[0].doc);
  return save(out);
}

const PAGE_SIZES = { a4: { width: 595.28, height: 841.89 }, letter: { width: 612, height: 792 } };

/** Annotation entries that hold points of the page. */
const POINTS = ['Rect', 'QuadPoints', 'Vertices', 'L', 'CL'];

function moveAnnotation(dict: PDFDict, matrix: Matrix) {
  const { context } = dict;
  const move = (value: PDFObject | undefined): PDFObject | undefined => {
    const list = context.lookup(value);
    if (!(list instanceof PDFArray)) return value;
    const items = list.asArray();
    // InkList holds lists of points.
    if (items.some((item) => context.lookup(item) instanceof PDFArray)) {
      return context.obj(items.map((item) => move(item)!));
    }
    const numbers = items.map((item) => Number(String(context.lookup(item))));
    return context.obj(
      numbers.map((_, i) => apply(matrix, numbers[i - (i % 2)], numbers[i | 1])[i % 2]),
    );
  };
  for (const key of [...POINTS, 'InkList']) {
    if (dict.has(name(key))) dict.set(name(key), move(dict.get(name(key)))!);
  }
  // Insets from the rectangle only scale.
  const insets = dict.lookup(name('RD'));
  if (insets instanceof PDFArray) {
    const scaled = insets.asArray().map((item) => Number(String(item)) * matrix[0]);
    dict.set(name('RD'), context.obj(scaled));
  }
}

/** Scales each page onto the new size, centred; nothing is cut off. */
export async function resizePages(pdf: Blob, size: PageSize, signal?: AbortSignal): Promise<Blob> {
  const target: Size = typeof size === 'string' ? PAGE_SIZES[size] : size;
  // The largest page PDF allows.
  const fits = (side: number) => side >= 1 && side <= 14400;
  if (!target || !fits(target.width) || !fits(target.height)) throw new PdfError('invalid');
  const doc = await load(pdf);
  const moved = new Set<PDFDict>();
  // The content streams that the forms replace, which would otherwise be written too.
  const replaced = new Set<PDFRef>();
  for (const page of doc.getPages()) {
    await breathe(signal);
    const { node } = page;
    const { box, rotation, unit } = geometry(page);
    const [shownWidth, shownHeight] = isSideways(rotation)
      ? [box.height * unit, box.width * unit]
      : [box.width * unit, box.height * unit];
    // Each page keeps its orientation.
    let { width, height } = target;
    if (shownWidth !== shownHeight && shownWidth > shownHeight !== width > height) {
      [width, height] = [height, width];
    }
    const [newWidth, newHeight] = isSideways(rotation) ? [height, width] : [width, height];
    const scale = Math.min(newWidth / box.width, newHeight / box.height);
    const x = (newWidth - box.width * scale) / 2 - box.x * scale;
    const y = (newHeight - box.height * scale) / 2 - box.y * scale;

    // Wrapped as a form, which also carries along patterns that a transform would not move.
    if (node.Contents()) {
      const old = node.get(name('Contents'));
      const list = doc.context.lookup(old);
      for (const ref of [old, ...(list instanceof PDFArray ? list.asArray() : [])]) {
        if (ref instanceof PDFRef) replaced.add(ref);
      }
      ownContents(node);
      const bounds = {
        left: box.x,
        bottom: box.y,
        right: box.x + box.width,
        top: box.y + box.height,
      };
      const form = await doc.embedPage(page, bounds, [1, 0, 0, 1, 0, 0]);
      await form.embed();
      const group = node.get(name('Group'));
      if (group) doc.context.lookup(form.ref, PDFStream).dict.set(name('Group'), group);
      node.set(name('Resources'), doc.context.obj({ XObject: { Page: form.ref } }));
      const content = doc.context.contentStream([
        pushGraphicsState(),
        concatTransformationMatrix(scale, 0, 0, scale, x, y),
        drawObject('Page'),
        popGraphicsState(),
      ]);
      node.set(name('Contents'), doc.context.obj([doc.context.register(content)]));
    }

    page.setMediaBox(0, 0, newWidth, newHeight);
    page.setCropBox(0, 0, newWidth, newHeight);
    for (const key of ['BleedBox', 'TrimBox', 'ArtBox', 'UserUnit']) node.delete(name(key));
    for (const { dict } of annotations(node)) {
      if (!moved.has(dict)) moveAnnotation(dict, [scale, 0, 0, scale, x, y]);
      moved.add(dict);
    }
  }
  replaced.forEach((ref) => doc.context.delete(ref));
  return save(doc);
}
