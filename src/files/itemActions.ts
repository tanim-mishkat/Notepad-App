import {
  Copy,
  Download,
  FileOutput,
  FilePlus2,
  FolderInput,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Share2,
  Trash2,
} from 'lucide-react';
import { formatLabel, formatOf, targetsFor } from '../convert/registry';
import { kindFromFile, restoreItems, updateItem, type Item } from '../db';
import type { Action } from '../ui/ActionList';
import { goBack } from '../ui/navigation';
import { duplicate, exportAs, exportItem, saveAsNote, trashWithUndo } from './actions';
import { toastError } from './errors';
import { closeSheet, openSheet, useItemSheet } from './sheetStore';

/** Closes the sheet, then runs the action. A second tap on a closing sheet does nothing. */
const closing = (run: () => unknown) => () => {
  if (!useItemSheet.getState().open) return;
  closeSheet();
  run();
};

/** Keeps the sheet up while `task` runs, so its row can show progress. */
async function working(task: (shown: () => boolean) => Promise<unknown>) {
  const { open, seq } = useItemSheet.getState();
  if (!open) return;
  // False once it is dismissed, or something else is showing.
  const shown = () => useItemSheet.getState().open && useItemSheet.getState().seq === seq;
  await task(shown);
  if (shown()) closeSheet();
}

/** Formats this item can be turned into. A note's text is Markdown. */
function targets(item: Item) {
  if (item.kind === 'folder' || (item.kind !== 'note' && item.size === 0)) return [];
  return targetsFor(item.kind === 'note' ? 'md' : formatOf(item.name));
}

export const exportActions = (item: Item, pending = false): Action[] =>
  (pending ? [] : targets(item)).map((to) => ({
    label: formatLabel(to),
    kind: kindFromFile(`x.${to}`),
    onClick: () => working(() => exportAs(item.id, to)),
  }));

/** Both menu rows that depend on what the item can become. */
function conversionActions(item: Item): Action[] {
  const formats = targets(item);
  const actions: Action[] = [];
  if (formats.length) {
    actions.push({
      label: 'Export',
      icon: FileOutput,
      // A copy of the anchor places the menu again for its new height.
      onClick: () => {
        const { anchor } = useItemSheet.getState();
        openSheet('export', [item], { anchor: anchor && { ...anchor } });
      },
    });
  }
  if (item.kind !== 'note' && formats.includes('md')) {
    actions.push({
      label: 'Save as note',
      icon: FilePlus2,
      onClick: () => working((shown) => saveAsNote(item.id, shown)),
    });
  }
  return actions;
}

function trashedActions(item: Item): Action[] {
  return [
    {
      label: 'Restore',
      icon: RotateCcw,
      onClick: closing(() =>
        restoreItems([item.id]).catch((error) => toastError(error, 'Could not restore.')),
      ),
    },
    { label: 'Delete forever', icon: Trash2, onClick: () => openSheet('purge', [item]) },
  ];
}

/**
 * What can be done with an item. With changes `pending` on its open screen, nothing that
 * hands the stored file on is offered: it would be the file without them.
 */
export function itemActions(item: Item, pending = false): Action[] {
  if (item.trashedAt !== null) return trashedActions(item);

  // Notes can always be shared; an empty file has nothing in it. Folders cannot.
  const empty = item.kind !== 'note' && item.size === 0;
  const exports: Action[] = [
    {
      label: 'Share',
      icon: Share2,
      disabled: empty,
      onClick: closing(() => exportItem(item.id, 'share')),
    },
  ];
  // A note's copy is Export → Markdown.
  if (item.kind !== 'note') {
    exports.push({
      label: 'Save copy',
      icon: Download,
      disabled: empty,
      onClick: closing(() => exportItem(item.id, 'save')),
    });
  }

  return [
    { label: 'Rename', icon: Pencil, onClick: () => openSheet('rename', [item]) },
    { label: 'Move', icon: FolderInput, onClick: () => openSheet('move', [item]) },
    ...(pending
      ? []
      : [{ label: 'Duplicate', icon: Copy, onClick: closing(() => duplicate(item.id)) }]),
    {
      label: item.pinned ? 'Unpin' : 'Pin',
      icon: item.pinned ? PinOff : Pin,
      onClick: closing(() =>
        updateItem(item.id, { pinned: !item.pinned }).catch((error) =>
          toastError(error, 'Could not pin.'),
        ),
      ),
    },
    ...(item.kind === 'folder' || pending ? [] : exports),
    ...(pending ? [] : conversionActions(item)),
    {
      label: 'Delete',
      icon: Trash2,
      onClick: closing(() => {
        // Leave the item's own screen first, so it does not flash "gone".
        if (location.pathname === `/open/${item.id}`) goBack('/');
        void trashWithUndo([item.id]);
      }),
    },
  ];
}
