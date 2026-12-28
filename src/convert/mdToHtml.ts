import { Marked } from 'marked';
import { capNesting, decodeEntities, escapeHtml, MIME, readText, safeUrl } from './shared';
import type { Convert } from './registry';

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z\d+/=]+$/i;

const titleAttribute = (title: string | null | undefined) =>
  title ? ` title="${escapeHtml(decodeEntities(title))}"` : '';

const marked = new Marked({
  renderer: {
    // Raw HTML is shown as text, so it can never run. A line break is how a note stores one.
    html: ({ text, block }) => {
      if (/^<br\s?\/?>$/i.test(text.trim())) return '<br>';
      return block ? `<p>${escapeHtml(text.trim())}</p>\n` : escapeHtml(text);
    },
    // marked leaves a task with no text yet as a literal "[ ]".
    listitem(item) {
      const empty = !item.task && /^\[([ xX])\]\s*$/.exec(item.text);
      if (!empty) return false;
      const checked = empty[1] === ' ' ? '' : 'checked="" ';
      return `<li><input ${checked}disabled="" type="checkbox"> </li>\n`;
    },
    // marked passes text inside <script> and the like through unescaped: always escape it.
    text(token) {
      if ('escaped' in token) token.escaped = false;
      return false;
    },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      const url = safeUrl(decodeEntities(href));
      if (url === undefined) return label;
      return `<a href="${escapeHtml(url)}"${titleAttribute(title)}>${label}</a>`;
    },
    image({ href, title, text }) {
      const source = decodeEntities(href);
      const url = DATA_IMAGE.test(source) ? source : safeUrl(source);
      const alt = escapeHtml(decodeEntities(text));
      if (url === undefined) return alt;
      return `<img src="${escapeHtml(url)}" alt="${alt}"${titleAttribute(title)}>`;
    },
  },
});

const STYLE = `
:root { color-scheme: light; }
body { max-width: 42rem; margin: 0 auto; padding: 2rem 1rem; background: #fff; color: #1a1a1a;
  font: 1rem/1.6 system-ui, sans-serif; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; break-after: avoid; }
p, li, h1, h2, h3, h4, h5, h6, th, td { unicode-bidi: plaintext; }
a { color: #1a56b0; }
img { max-width: 100%; }
pre, code { font-family: ui-monospace, monospace; background: #f3f3f3; }
pre { padding: 0.75rem; white-space: pre-wrap; }
blockquote { margin-inline: 0; padding-inline-start: 1rem; border-inline-start: 3px solid #ccc;
  color: #555; }
table { border-collapse: collapse; }
th, td { border: 1px solid #bbb; padding: 0.3rem 0.6rem; text-align: start; }
tr, img, pre { break-inside: avoid; }
li:has(> input), li:has(> p > input) { list-style: none; }
@media print { body { max-width: none; padding: 0; } }
`;

const mdToHtml: Convert = async (input, name) => {
  const body = marked.parse(capNesting(await readText(input)), { async: false });
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name)}</title>
<style>${STYLE}</style>
</head>
<body>
${body}</body>
</html>
`;
  return new Blob([html], { type: MIME.html });
};

export default mdToHtml;
