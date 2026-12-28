import {
  Extension,
  InputRule,
  Node,
  mergeAttributes,
  type AnyExtension,
  type JSONContent,
  type MarkdownTokenizer,
} from '@tiptap/core';
import {
  ORDERED_LIST_MARKER_PATTERN,
  TaskItem,
  TaskList,
  detectMarkerType,
} from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Markdown } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';

// Stand-ins that keep the serializer from entity-encoding ordinary text.
export const AMP = '\uE000';
export const LT = '\uE001';
export const GT = '\uE002';
export const LOW = '\uE003';
export const OPEN = '\uE004';
export const CLOSE = '\uE005';

// The parser skips `<…>` as a tag when pairing delimiters, so no `<` before a `>` stays bare.
const escapeAngles = (block: string) => {
  const end = block.lastIndexOf(GT);
  return end < 0 ? block : block.slice(0, end).replace(/\uE001(?! )/g, '\\<') + block.slice(end);
};

export function restoreText(markdown: string): string {
  return markdown
    .split('\n\n')
    .map(escapeAngles)
    .join('\n\n')
    .replace(/\uE000(?=(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);)/gi, '&amp;')
    .replaceAll(AMP, '&')
    .replace(/\uE001(?=[a-z/!?])/gi, '\\<')
    .replaceAll(LT, '<')
    .replaceAll(GT, '>')
    .replaceAll(LOW, '_')
    .replaceAll(OPEN, '[')
    .replaceAll(CLOSE, ']');
}

// Whitespace and control characters are ignored by browsers inside a scheme.
// eslint-disable-next-line no-control-regex
const compactUrl = (url: string) => url.replace(/[\u0000-\u0020\u00a0]/g, '');

export const isSafeUrl = (url: string): boolean => /^(https?|mailto):/i.test(compactUrl(url));

const isImageUrl = (url: string) => {
  const compact = compactUrl(url);
  return (
    !/^[a-z][a-z\d+.-]*:/i.test(compact) ||
    /^(https?:|data:image\/(png|jpe?g|gif|webp)[;,])/i.test(compact)
  );
};

// `text` and `address` are the same link written twice: keep the bare URL.
const bareLinks = (markdown: string) =>
  markdown.replace(
    /(^|\s)\[((?:\\.|[^\]\\\n])+)\]\(((?:https?:\/\/|mailto:)[^\s()]+)\)(?=\s|$)/g,
    (match, space: string, text: string, href: string) => {
      const plain = restoreText(text).replace(/\\([\\`*_[\]~])/g, '$1');
      return plain === href || `mailto:${plain}` === href ? `${space}${plain}` : match;
    },
  );

// TipTap also numbers lists by letter and roman numeral: `a.` or `iv)`.
const LIST_MARKER = new RegExp(`^(${ORDERED_LIST_MARKER_PATTERN})([.)])(?=\\s|$)`);
const escapeMarker = (start: string, marker: string, end: string) =>
  /^\d+$/.test(marker) || detectMarkerType(marker) ? `${marker}\\${end}` : start;

// Literal text must not be read back as a heading, list, quote, rule or code.
const escapeLineStarts = (markdown: string) =>
  markdown
    .split('\n')
    .map((line) =>
      line
        .replace(/^[ \t]+/, '')
        .replace(/^(#{1,6}(?=\s|$)|[-+](?=\s|$)|\uE002)/, '\\$1')
        .replace(LIST_MARKER, escapeMarker)
        .replace(/^(?=[|:]*-[\s|:-]*$)/, '\\')
        .replace(/^(?==+\s*$)/, '\\'),
    )
    .join('\n');

const longestRun = (text: string) =>
  Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));

const OVERRIDES: Record<string, (extension: AnyExtension) => AnyExtension> = {
  paragraph: (extension) =>
    extension.extend({
      // The default lifts a lone image out of its paragraph, but images are inline here.
      parseMarkdown: (token, helpers) => {
        const content = helpers.parseInline(token.tokens ?? []);
        const blank = content.length === 1 && content[0]?.text?.trim() === '';
        return helpers.createNode('paragraph', undefined, blank ? [] : content);
      },
      renderMarkdown: (node, helpers) =>
        escapeLineStarts(bareLinks(helpers.renderChildren(node.content ?? []))),
    }),
  // A closing run of `#` would be read as part of the heading marker and dropped.
  heading: (extension) =>
    (extension as Node).extend({
      renderMarkdown(node, helpers, context) {
        const markdown = this.parent?.(node, helpers, context) ?? '';
        return markdown.replace(/^(#+ (?:.*\s)?)(#+\s*)$/s, '$1\\$2');
      },
    }),
  table: (extension) => {
    const tokenizer = extension.config.markdownTokenizer as MarkdownTokenizer;
    const start = tokenizer.start as (src: string) => number;
    return (extension as Node).extend({
      // Only two lines matter here; the default splits the whole rest at every block.
      markdownTokenizer: { ...tokenizer, start: (src) => start(src.split('\n', 2).join('\n')) },
      // The default pads tables with newlines of its own.
      renderMarkdown(node, helpers, context) {
        return (this.parent?.(node, helpers, context) ?? '').trim();
      },
    });
  },
  // Markdown allows bold, italic and links around code.
  // Innermost, so no delimiter lands inside the backticks.
  code: (extension) => extension.extend({ excludes: '', priority: 1 }),
  codeBlock: (extension) =>
    extension.extend({
      renderMarkdown: (node: JSONContent, helpers) => {
        const code = node.content ? helpers.renderChildren(node.content) : '';
        const fence = '`'.repeat(Math.max(3, longestRun(code) + 1));
        return `${fence}${node.attrs?.language ?? ''}\n${code}\n${fence}`;
      },
    }),
};

const overrideAll = (extensions: AnyExtension[] = []) =>
  extensions.map((extension) => OVERRIDES[extension.name]?.(extension) ?? extension);

const Kit = StarterKit.extend({
  addExtensions() {
    return overrideAll(this.parent?.());
  },
});

const Tables = TableKit.extend({
  addExtensions() {
    return overrideAll(this.parent?.());
  },
});

// The stock tokenizer splits the rest of the note at every block, which is quadratic:
// seconds for a long note. Give it task lists only, and only their own lines.
const tokenizer = TaskList.config.markdownTokenizer!;
const Tasks = TaskList.extend({
  markdownTokenizer: {
    ...tokenizer,
    // The default only ever matches inside a paragraph, splitting `a - [ ] b` in two.
    // Real lists already end a paragraph.
    start: () => -1,
    tokenize(src, tokens, lexer) {
      if (!/^\s*[-+*]\s+\[[ xX]\]\s/.test(src)) return undefined;
      // An unindented line that is not a task ends the list.
      const end = src.search(/\n(?!\s|[-+*]\s+\[[ xX]\]\s)/);
      return tokenizer.tokenize(end < 0 ? src : src.slice(0, end + 1), tokens, lexer);
    },
  },
});

// Keeps `![alt](url)` in the note. The editor shows a placeholder and fetches nothing.
const Image = Node.create({
  name: 'image',
  group: 'inline',
  inline: true,
  atom: true,

  addAttributes() {
    return { src: { default: null }, alt: { default: null }, title: { default: null } };
  },

  parseHTML() {
    return [
      {
        tag: 'img[src]',
        getAttrs: (element) => (isImageUrl(element.getAttribute('src') ?? '') ? null : false),
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const { src, ...rest } = HTMLAttributes;
    return ['img', mergeAttributes(rest, isImageUrl(String(src ?? '')) ? { src } : {})];
  },

  parseMarkdown: (token, helpers) =>
    helpers.createNode('image', {
      src: token.href,
      alt: token.text || null,
      title: token.title || null,
    }),

  renderMarkdown: (node) => {
    const { src, alt, title } = node.attrs ?? {};
    const source = String(src ?? '');
    const url = /[\s()<>]/.test(source)
      ? `<${source.replace(/</g, '%3C').replace(/>/g, '%3E')}>`
      : source;
    const label = String(alt ?? '').replace(/[\\[\]]/g, '\\$&');
    const caption = title ? ` "${String(title).replace(/["\\]/g, '\\$&')}"` : '';
    return `![${label}](${url}${caption})`;
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('span');
      dom.className = 'note-image';
      dom.textContent = node.attrs.alt ? `Image: ${node.attrs.alt}` : 'Image';
      return { dom };
    };
  },
});

// `- ` has already made a bullet by the time `[ ] ` is typed, so the list itself changes.
const TaskShortcut = Extension.create({
  name: 'taskShortcut',
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const { $from } = state.selection;
          const alone = $from.depth > 2 && $from.node(-2).childCount === 1;
          if (!alone || $from.node(-2).type.name !== 'bulletList') return null;
          const checked = match[1]?.toLowerCase() === 'x';
          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes('taskItem', { checked })
            .run();
        },
      }),
    ];
  },
});

export const noteExtensions = [
  Kit.configure({
    underline: false,
    link: {
      openOnClick: false,
      defaultProtocol: 'https',
      isAllowedUri: (url) => isSafeUrl(url),
    },
  }),
  Tasks,
  TaskItem.configure({ nested: true }),
  Tables,
  Image,
  TaskShortcut,
  Markdown,
];
