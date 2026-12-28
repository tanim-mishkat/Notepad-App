import {
  Extension,
  InputRule,
  Node,
  mergeAttributes,
  type AnyExtension,
  type Mark,
} from '@tiptap/core';
import { OrderedList, TaskItem, TaskList } from '@tiptap/extension-list';
import { TableCell, TableHeader, TableKit } from '@tiptap/extension-table';
import { Plugin } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';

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

// Typed in a table cell, `--- ` would cut the table in two.
const noRuleInTables = (rule: Node) =>
  rule.extend({
    addInputRules() {
      return (this.parent?.() ?? []).map(
        ({ find, handler }) =>
          new InputRule({
            find,
            handler: (props) => (this.editor.isActive('table') ? null : handler(props)),
          }),
      );
    },
  });

// Markdown allows bold, italic and links around code.
const Kit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension: AnyExtension) => {
      if (extension.name === 'code') return (extension as Mark).extend({ excludes: '' });
      return extension.name === 'horizontalRule' ? noRuleInTables(extension as Node) : extension;
    });
  },
});

// Markdown numbers lists in digits, from zero up, nine digits at most.
const Numbered = OrderedList.extend({
  addAttributes() {
    return {
      start: {
        default: 1,
        parseHTML: (element) => {
          const start = Number(element.getAttribute('start') ?? 1);
          return Number.isInteger(start) && start >= 0 && start < 1e8 ? start : 1;
        },
      },
      type: { default: null, parseHTML: () => null },
    };
  },
  // Upstream turns pasted text into a list by itself, even inside code.
  addProseMirrorPlugins: () => [],
});

const BLOCK_TAGS = /^(P|DIV|LI|UL|OL|H[1-6]|PRE|BLOCKQUOTE|TABLE|TBODY|THEAD|TR|TD|TH)$/;

// A Markdown cell is one line, so the blocks of a pasted cell become lines of one paragraph.
function oneParagraph(cell: HTMLElement): HTMLElement {
  const page = cell.ownerDocument;
  const line = page.createElement('p');
  let broken = false;
  const add = (child: ChildNode) => {
    if (child instanceof Element && BLOCK_TAGS.test(child.tagName)) {
      broken = true;
      child.childNodes.forEach(add);
      broken = true;
    } else if (child.nodeType !== window.Node.TEXT_NODE || child.textContent?.trim()) {
      if (broken && line.hasChildNodes()) line.append(page.createElement('br'));
      broken = false;
      line.append(child.cloneNode(true));
    } else if (!broken) line.append(child.cloneNode(true));
  };
  cell.childNodes.forEach(add);
  const wrapper = page.createElement('div');
  wrapper.append(line);
  return wrapper;
}

const oneLineCell = (extension: typeof TableCell) =>
  extension.extend({
    content: 'paragraph',
    parseHTML() {
      return (this.parent?.() ?? []).map((rule) => ({ ...rule, contentElement: oneParagraph }));
    },
  });

/** Keeps the document to what Markdown can say: one header row, one-line headings. */
const Shape = Extension.create({
  name: 'shape',
  // Ahead of the default keys: a cell cannot be split, so Enter starts a new line in it.
  priority: 150,

  addKeyboardShortcuts() {
    return {
      Enter: () =>
        (this.editor.isActive('tableCell') || this.editor.isActive('tableHeader')) &&
        this.editor.commands.setHardBreak(),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (transactions, _, { doc, schema, tr }) => {
          if (!transactions.some((transaction) => transaction.docChanged)) return null;
          const { tableHeader, tableCell, hardBreak } = schema.nodes;
          doc.descendants((block, pos) => {
            if (block.type.name === 'heading') {
              block.forEach((child, offset) => {
                const from = pos + 1 + offset;
                if (child.type === hardBreak) tr.replaceWith(from, from + 1, schema.text(' '));
                // Newlines arrive as text too, from a code block turned into a heading.
                for (const { index } of child.text?.matchAll(/[\r\n]/g) ?? []) {
                  tr.replaceWith(from + index, from + index + 1, schema.text(' ', child.marks));
                }
              });
            } else if (block.type.name === 'table') {
              block.forEach((row, rowAt, index) =>
                row.forEach((cell, cellAt) => {
                  const type = index ? tableCell! : tableHeader!;
                  if (cell.type !== type) tr.setNodeMarkup(pos + 2 + rowAt + cellAt, type);
                }),
              );
            }
            return !block.isTextblock;
          });
          return tr.docChanged ? tr : null;
        },
      }),
    ];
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
    orderedList: false,
    link: {
      openOnClick: false,
      defaultProtocol: 'https',
      isAllowedUri: (url) => isSafeUrl(url),
    },
  }),
  Numbered,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ tableCell: false, tableHeader: false }),
  oneLineCell(TableCell),
  oneLineCell(TableHeader as typeof TableCell),
  Image,
  TaskShortcut,
  Shape,
];
