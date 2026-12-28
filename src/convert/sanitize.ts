import { safeUrl } from './shared';

const DROP =
  'script, style, iframe, frame, frameset, object, embed, applet, template, noscript, link, ' +
  'meta, base, svg, audio, video, source, button, input, select, textarea';

/** Everything else, event handlers and styles included, is removed. */
const ATTRIBUTES = new Set([
  'href',
  'src',
  'alt',
  'title',
  'colspan',
  'rowspan',
  'start',
  'class',
  'data-type',
  'data-checked',
]);

const CHECKBOX = 'input[type="checkbox"]';
const ITEM_BOX = [':scope', ':scope > p:first-child', ':scope > label:first-child']
  .map((parent) => `${parent} > ${CHECKBOX}`)
  .join(', ');

/** GitHub-style checkbox lists become the editor's task lists; a stray box stays as a character. */
function keepCheckboxes(body: HTMLElement) {
  // Only real checkboxes make a task list, whatever the document calls itself.
  body.querySelectorAll('[data-type]').forEach((element) => element.removeAttribute('data-type'));
  for (const list of body.querySelectorAll('ul')) {
    const items = [...list.children];
    const boxes = items.map((item) => item.querySelector(ITEM_BOX));
    if (!boxes.length || !boxes.every(Boolean)) continue;
    list.setAttribute('data-type', 'taskList');
    boxes.forEach((box, i) => {
      items[i].setAttribute('data-type', 'taskItem');
      items[i].setAttribute('data-checked', String(box!.hasAttribute('checked')));
      box!.remove();
      // TipTap reads a task's text from its first `div` alone, so everything goes in one.
      const content = body.ownerDocument.createElement('div');
      content.append(...items[i].childNodes);
      items[i].append(content);
    });
  }
  body.querySelectorAll(CHECKBOX).forEach((box) => {
    box.replaceWith(box.hasAttribute('checked') ? '☑' : '☐');
  });
}

/** A Markdown table cannot hold another, so an inner one becomes a line per row. */
function flattenNestedTables(body: HTMLElement) {
  // Innermost first, so each is flat before its parent is read.
  for (const table of [
    ...body.querySelectorAll<HTMLTableElement>('td table, th table'),
  ].reverse()) {
    const lines = [...table.rows].map((row) => {
      const line = body.ownerDocument.createElement('div');
      [...row.cells].forEach((cell, i) => line.append(i ? ' · ' : '', ...cell.childNodes));
      return line;
    });
    table.replaceWith(...(table.caption?.childNodes ?? []), ...lines);
  }
}

// Whitespace ends a Markdown link's address, and brackets can close it early.
const encodeUrl = (url: string) =>
  url.replace(/[\s()<>\\"]/g, (character) =>
    character === '(' ? '%28' : character === ')' ? '%29' : encodeURIComponent(character),
  );

/** The value an attribute may keep, safe to be written into Markdown as it is. */
function cleanAttribute(name: string, value: string): string | undefined {
  switch (name) {
    case 'href':
    case 'src': {
      const url = safeUrl(value);
      // The editor keeps only these links, so a `tel:` one stays as its text.
      if (url === undefined || (name === 'href' && !/^(https?|mailto):/i.test(url))) return;
      return encodeUrl(url);
    }
    case 'alt':
    case 'title':
      return value
        .replace(/\s+/g, ' ')
        .replace(/[<>\\]/g, '')
        .replaceAll('"', "'");
    case 'class':
      // Only a code block's language is read from it.
      return /(?:^|\s)(language-[\w+#-]+)(?:\s|$)/.exec(value)?.[1];
    default:
      return value;
  }
}

/** The body of an untrusted HTML document with its structure and nothing that can run or load. */
export function sanitizeHtml(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  keepCheckboxes(body);
  body.querySelectorAll(DROP).forEach((element) => element.remove());
  // Formulas cannot be drawn, but their characters are kept. TeX source would repeat them.
  body.querySelectorAll('math').forEach((math) => {
    math.querySelectorAll('annotation, annotation-xml').forEach((note) => {
      if (math.textContent!.trim() !== note.textContent!.trim()) note.remove();
    });
    math.replaceWith(math.textContent ?? '');
  });
  flattenNestedTables(body);
  // A Markdown heading is one line.
  body.querySelectorAll(':is(h1, h2, h3, h4, h5, h6) br').forEach((br) => br.replaceWith(' '));
  body.querySelectorAll('pre br').forEach((br) => br.replaceWith('\n'));
  // The HTML is parsed again later, which would drop a newline that opens `pre`.
  body.querySelectorAll('pre').forEach((pre) => {
    if (pre.firstElementChild?.localName === 'code') return;
    const code = body.ownerDocument.createElement('code');
    code.append(...pre.childNodes);
    pre.append(code);
  });
  // The newline that closes a code block is not one of its lines.
  body.querySelectorAll('pre, pre > code').forEach(({ lastChild }) => {
    if (lastChild instanceof Text) lastChild.data = lastChild.data.replace(/\n$/, '');
  });
  // Header cells are bold already.
  body
    .querySelectorAll('th :is(strong, b)')
    .forEach((bold) => bold.replaceWith(...bold.childNodes));

  for (const element of body.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) {
      const clean = ATTRIBUTES.has(name) ? cleanAttribute(name, value) : undefined;
      if (clean === undefined) element.removeAttribute(name);
      else element.setAttribute(name, clean);
    }
  }
  // Only pictures on the web stay pictures; embedded ones are not supported yet.
  for (const image of body.querySelectorAll('img')) {
    const src = image.getAttribute('src') ?? '';
    if (!/^https?:/i.test(src)) image.replaceWith(image.getAttribute('alt') ?? '');
  }
  return body.innerHTML;
}
