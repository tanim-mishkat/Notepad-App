import {
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFObject,
  PDFObjectCopier,
  PDFPage,
  PDFRef,
  PDFStream,
  PDFString,
  type PDFPageLeaf,
} from '@cantoo/pdf-lib';
import { apply, isSideways, normalizeRotation, type Matrix } from './geometry';
import { breathe } from './queue';
import { MAX_WRITE_BYTES, PdfError, type PageRef, type PageSize, type Size } from './types';
import { geometry, isolate, load, ownContents, save } from './writer';

const name = PDFName.of;

/** The annotations of a page; anything else in the list is left out. */
function annotations(node: PDFPageLeaf): { ref: PDFObject; dict: PDFDict }[] {
  const list = node.Annots()?.asArray() ?? [];
  return list.flatMap((ref) => {
    const dict = node.context.lookup(ref);
    return dict instanceof PDFDict ? [{ ref, dict }] : [];
  });
}

/** A file's named destinations: those of its name tree, and of the older dictionary. */
interface Names {
  tree: Map<string, PDFObject>;
  dict: Map<string, PDFObject>;
}

/** Read once per file: looking a name up in the tree for every link takes seconds. */
function namesOf(doc: PDFDocument): Names {
  const names: Names = { tree: new Map(), dict: new Map() };
  const old = doc.catalog.lookup(name('Dests'));
  if (old instanceof PDFDict) {
    for (const [key, value] of old.entries()) names.dict.set(key.decodeText(), value);
  }
  const root = doc.catalog.lookup(name('Names'));
  const seen = new Set<PDFObject>();
  const nodes = root instanceof PDFDict ? [root.lookup(name('Dests'))] : [];
  while (nodes.length) {
    const node = nodes.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const leaf = node.lookup(name('Names'));
    if (leaf instanceof PDFArray) {
      for (let i = 0; i + 1 < leaf.size(); i += 2) {
        const key = leaf.lookup(i);
        if (key instanceof PDFString || key instanceof PDFHexString) {
          names.tree.set(key.decodeText(), leaf.get(i + 1));
        }
      }
    }
    const kids = node.lookup(name('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) nodes.push(kids.lookup(i));
  }
  return names;
}

/** The `[page, ...]` array that a link within the document leads to. */
function destination(annot: PDFDict, names: Names): PDFArray | undefined {
  let target = annot.lookup(name('Dest'));
  const action = annot.lookup(name('A'));
  if (!target && action instanceof PDFDict && action.lookup(name('S')) === name('GoTo')) {
    target = action.lookup(name('D'));
  }
  if (target instanceof PDFName || target instanceof PDFString || target instanceof PDFHexString) {
    const key = target.decodeText();
    // A name is meant for the dictionary, a string for the tree; either may hold it.
    const [first, second] =
      target instanceof PDFName ? [names.dict, names.tree] : [names.tree, names.dict];
    target = annot.context.lookup(first.get(key) ?? second.get(key));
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
 * bring them along unseen: back-references, article threads, links and chained actions.
 * Links to pages that are kept are noted, to be made again. Pages that are left out are
 * then emptied, so nothing else can reach them.
 */
async function detach(source: Source, signal?: AbortSignal) {
  const { doc, pages, wanted, links } = source;
  const index = new Map(pages.map((page, i) => [page.ref, i]));
  let names: Names | undefined;
  for (const { node } of pages) {
    for (const { dict } of annotations(node)) dict.delete(name('P'));
  }
  for (const page of wanted) {
    await breathe(signal);
    const { node } = pages[page];
    node.delete(name('B'));
    node.delete(name('AA'));
    const kept: PDFObject[] = [];
    for (const { ref, dict } of annotations(node)) {
      dict.delete(name('AA'));
      const action = dict.lookup(name('A'));
      if (action instanceof PDFDict) action.delete(name('Next'));
      const array = destination(dict, (names ??= namesOf(doc)));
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
  pages.forEach(({ ref }, i) => {
    if (!wanted.has(i)) doc.context.assign(ref, PDFNull);
  });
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

/** The layers that a file does not show when opened. */
function hiddenLayers(properties: PDFDict): PDFObject[] {
  const view = properties.lookup(name('D'));
  if (!(view instanceof PDFDict)) return [];
  const list = (dict: PDFDict, key: string) => {
    const array = dict.lookup(name(key));
    return array instanceof PDFArray ? array.asArray() : [];
  };
  if (view.lookup(name('BaseState')) !== name('OFF')) return list(view, 'OFF');
  const on = new Set(list(view, 'ON'));
  return list(properties, 'OCGs').filter((layer) => !on.has(layer));
}

/** Without this, layers that were hidden would show. */
function copyLayers(out: PDFDocument, sources: Source[]) {
  let layers: PDFDict | undefined;
  const hidden: PDFObject[] = [];
  for (const { doc, copier } of sources) {
    const from = doc.catalog.get(name('OCProperties'));
    if (!from) continue;
    const copy = out.context.lookup(copier.copy(from));
    if (!(copy instanceof PDFDict)) continue;
    hidden.push(...hiddenLayers(copy));
    if (!layers) {
      layers = copy;
      out.catalog.set(name('OCProperties'), layers);
      continue;
    }
    const extra = copy.lookup(name('OCGs'));
    const list = layers.lookup(name('OCGs'));
    if (extra instanceof PDFArray && list instanceof PDFArray) {
      for (const item of extra.asArray()) list.push(item);
    }
  }
  if (!layers) return;
  // Each file has its own idea of which layers start hidden: all of them are listed.
  let view = layers.lookup(name('D'));
  if (!(view instanceof PDFDict)) layers.set(name('D'), (view = out.context.obj({})));
  const settings = view as PDFDict;
  settings.delete(name('BaseState'));
  settings.delete(name('ON'));
  settings.set(name('OFF'), out.context.obj(hidden));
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
  for (const source of all) await detach(source, signal);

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
    // Listed once a page: a page can hold thousands.
    const listed = new Map<number, ReturnType<typeof annotations>>();
    for (const link of source.links) {
      await breathe(signal);
      let list = listed.get(link.page);
      if (!list) listed.set(link.page, (list = annotations(at.get(link.page)!.node)));
      const annot = list[link.at];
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

/** Which entries of a destination, by its type, are across and which are up the page. */
const POSITIONS: Record<string, string> = {
  '/XYZ': 'xy',
  '/FitH': 'y',
  '/FitBH': 'y',
  '/FitV': 'x',
  '/FitBV': 'x',
  '/FitR': 'xyxy',
};

/**
 * Moves the positions that links, bookmarks and names point at along with their pages. Any
 * array that starts with a resized page is a destination, wherever it is kept.
 */
function moveDestinations(doc: PDFDocument, matrices: Map<PDFObject, Matrix>) {
  const stack: PDFObject[] = doc.context.enumerateIndirectObjects().map(([, object]) => object);
  while (stack.length) {
    const object = stack.pop()!;
    if (object instanceof PDFStream) stack.push(object.dict);
    if (object instanceof PDFDict) {
      for (const value of object.values()) if (!(value instanceof PDFRef)) stack.push(value);
    }
    if (!(object instanceof PDFArray) || !object.size()) continue;
    for (const item of object.asArray()) if (!(item instanceof PDFRef)) stack.push(item);
    const matrix = matrices.get(object.get(0));
    const axes = matrix && object.size() > 1 && POSITIONS[String(object.get(1))];
    if (!axes) continue;
    [...axes].forEach((axis, i) => {
      const at = i + 2;
      const value = at < object.size() ? object.lookup(at) : undefined;
      // `null` keeps the viewer where it is.
      if (!(value instanceof PDFNumber)) return;
      const [scale, , , , x, y] = matrix;
      object.set(at, doc.context.obj(value.asNumber() * scale + (axis === 'x' ? x : y)));
    });
  }
}

/** A fixed font size is in the page's units, so a field redrawn later needs it scaled. */
function scaleFont(doc: PDFDocument, annot: PDFDict, scale: number) {
  const subtype = annot.lookup(name('Subtype'));
  if (subtype !== name('Widget') && subtype !== name('FreeText')) return;
  let node: unknown = annot;
  let appearance: PDFObject | undefined;
  for (let depth = 0; !appearance && node instanceof PDFDict && depth < 32; depth++) {
    appearance = node.lookup(name('DA'));
    node = node.lookup(name('Parent'));
  }
  appearance ??= doc.catalog.getAcroForm()?.dict.lookup(name('DA'));
  if (!(appearance instanceof PDFString || appearance instanceof PDFHexString)) return;
  const text = appearance.decodeText();
  const scaled = text.replace(
    /([\d.]+)(?=\s+Tf\b)/g,
    (size) => `${Math.round(Number(size) * scale * 100) / 100}`,
  );
  // Set on the annotation itself: others may share the entry and scale differently.
  if (scaled !== text) annot.set(name('DA'), PDFString.of(scaled.replace(/[()\\]/g, '\\$&')));
}

/** Scales each page onto the new size, centred; nothing is cut off. */
export async function resizePages(pdf: Blob, size: PageSize, signal?: AbortSignal): Promise<Blob> {
  const target: Size = typeof size === 'string' ? PAGE_SIZES[size] : size;
  // The largest page PDF allows.
  const fits = (side: number) => side >= 1 && side <= 14400;
  if (!target || !fits(target.width) || !fits(target.height)) throw new PdfError('invalid');
  const doc = await load(pdf);
  const plans = new Map(
    doc.getPages().map((page) => {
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
      const matrix: Matrix = [scale, 0, 0, scale, x, y];
      // The new scale takes in the old unit, which goes.
      return [page, { box, matrix, width: newWidth, height: newHeight, scale: scale / unit }];
    }),
  );
  await isolate(doc, [...plans.keys()], signal, (page) => plans.get(page)!);

  const moved = new Set<PDFDict>();
  for (const [page, { matrix, width, height, scale }] of plans) {
    await breathe(signal);
    const { node } = page;
    page.setMediaBox(0, 0, width, height);
    page.setCropBox(0, 0, width, height);
    for (const key of ['BleedBox', 'TrimBox', 'ArtBox', 'UserUnit']) node.delete(name(key));
    for (const { dict } of annotations(node)) {
      if (moved.has(dict)) continue;
      moveAnnotation(dict, matrix);
      scaleFont(doc, dict, scale);
      moved.add(dict);
    }
  }
  moveDestinations(doc, new Map([...plans].map(([page, { matrix }]) => [page.ref, matrix])));
  return save(doc);
}
