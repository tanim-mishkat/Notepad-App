import { listMarker, parseBlocks, spansText, type Block } from './model';
import { MIME, readText } from './shared';
import type { Convert } from './registry';

const indent = (text: string, by: string) => text.replace(/^(?=.)/gm, by);

function write(block: Block): string {
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      return spansText(block.spans);
    case 'code':
      return block.text;
    case 'quote':
      return indent(writeAll(block.blocks), '  ');
    case 'list':
      return block.items
        .map((item, i) => {
          const marker = listMarker(block, i);
          const body = item.blocks.reduce((text, child, n) => {
            const paragraphs =
              child.type === 'paragraph' && item.blocks[n - 1]?.type === child.type;
            return text + (n ? (paragraphs ? '\n\n' : '\n') : '') + write(child);
          }, '');
          return marker + indent(body, ' '.repeat(marker.length)).trimStart();
        })
        .join('\n');
    case 'table':
      return block.rows
        .map((row) => row.map((cell) => spansText(cell).replace(/\s+/g, ' ')).join('\t'))
        .join('\n');
    case 'rule':
      return '----------';
  }
}

const writeAll = (blocks: Block[]) => blocks.map(write).join('\n\n');

const mdToTxt: Convert = async (input) => {
  const text = writeAll(parseBlocks(await readText(input)));
  return new Blob([text && `${text}\n`], { type: MIME.txt });
};

export default mdToTxt;
