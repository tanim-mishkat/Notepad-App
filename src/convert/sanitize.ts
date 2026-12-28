import { safeUrl } from './shared';

const DROP =
  'script, style, iframe, frame, frameset, object, embed, applet, template, noscript, link, ' +
  'meta, base, svg, math, audio, video, source, button, input, select, textarea';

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

/** GitHub-style checkbox lists become the editor's task lists; a stray box stays as a character. */
function keepCheckboxes(body: HTMLElement) {
  for (const list of body.querySelectorAll('ul')) {
    const items = [...list.children];
    const boxes = items.map((item) =>
      item.querySelector(`:scope > ${CHECKBOX}, :scope > p:first-child > ${CHECKBOX}`),
    );
    if (!boxes.length || !boxes.every(Boolean)) continue;
    list.setAttribute('data-type', 'taskList');
    boxes.forEach((box, i) => {
      items[i].setAttribute('data-type', 'taskItem');
      items[i].setAttribute('data-checked', String(box!.hasAttribute('checked')));
      box!.remove();
    });
  }
  body.querySelectorAll(CHECKBOX).forEach((box) => {
    box.replaceWith(box.hasAttribute('checked') ? '☑' : '☐');
  });
}

/** The body of an untrusted HTML document with its structure and nothing that can run or load. */
export function sanitizeHtml(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  keepCheckboxes(body);
  body.querySelectorAll(DROP).forEach((element) => element.remove());
  body.querySelectorAll('pre br').forEach((br) => br.replaceWith('\n'));
  // The newline that closes a code block is not one of its lines.
  body.querySelectorAll('pre, pre > code').forEach(({ lastChild }) => {
    if (lastChild instanceof Text) lastChild.data = lastChild.data.replace(/\n$/, '');
  });
  // Header cells are bold already.
  body.querySelectorAll('th strong').forEach((strong) => strong.replaceWith(...strong.childNodes));

  for (const element of body.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) {
      const link = name === 'href' || name === 'src';
      if (!ATTRIBUTES.has(name) || (link && safeUrl(value) === undefined)) {
        element.removeAttribute(name);
      }
    }
  }
  // Only pictures on the web stay pictures; embedded ones are not supported yet.
  for (const image of body.querySelectorAll('img')) {
    const src = image.getAttribute('src') ?? '';
    if (!/^https?:/i.test(src)) image.replaceWith(image.getAttribute('alt') ?? '');
  }
  return body.innerHTML;
}
