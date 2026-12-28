import {
  Copy,
  Download,
  FolderInput,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Share2,
  Trash2,
} from 'lucide-react';
import { restoreItems, updateItem, type Item } from '../db';
import type { Action } from '../ui/ActionList';
import { goBack } from '../ui/navigation';
import { duplicate, exportItem, trashWithUndo } from './actions';
import { toastError } from './errors';
import { closeSheet, openSheet, useItemSheet } from './sheetStore';

/** Closes the sheet, then runs the action. A second tap on a closing sheet does nothing. */
const closing = (run: () => unknown) => () => {
  if (!useItemSheet.getState().open) return;
  closeSheet();
  run();
};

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

export function itemActions(item: Item): Action[] {
  if (item.trashedAt !== null) return trashedActions(item);

  // Notes always export; an empty file has nothing in it. Folders cannot be exported.
  const empty = item.kind !== 'note' && item.size === 0;
  const exports: Action[] = [
    {
      label: 'Share',
      icon: Share2,
      disabled: empty,
      onClick: closing(() => exportItem(item.id, 'share')),
    },
    {
      label: 'Save copy',
      icon: Download,
      disabled: empty,
      onClick: closing(() => exportItem(item.id, 'save')),
    },
  ];

  return [
    { label: 'Rename', icon: Pencil, onClick: () => openSheet('rename', [item]) },
    { label: 'Move', icon: FolderInput, onClick: () => openSheet('move', [item]) },
    { label: 'Duplicate', icon: Copy, onClick: closing(() => duplicate(item.id)) },
    {
      label: item.pinned ? 'Unpin' : 'Pin',
      icon: item.pinned ? PinOff : Pin,
      onClick: closing(() =>
        updateItem(item.id, { pinned: !item.pinned }).catch((error) =>
          toastError(error, 'Could not pin.'),
        ),
      ),
    },
    ...(item.kind === 'folder' ? [] : exports),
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
