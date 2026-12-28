import { Check, CloudOff, Ellipsis, Pin } from 'lucide-react';
import { formatBytes, formatRelativeTime } from '../app/format';
import { useSignedIn } from '../app/syncControl';
import { MAX_UPLOAD_BYTES, type Item } from '../db';
import { anchorFrom, type Anchor } from '../ui/anchor';
import IconButton from '../ui/IconButton';
import KindGlyph from '../ui/KindGlyph';
import ListRow from '../ui/ListRow';
import { itemHref } from './actions';
import { openSheet, useActionsOpen } from './sheetStore';
import { useRowPress } from './useRowPress';

interface Props {
  item: Item;
  /** Set while multi-selecting; a tap then toggles instead of opening. */
  selected?: boolean;
  onToggle?: () => void;
  onLongPress?: () => void;
}

const NOT_BACKED_UP = 'Not backed up: too large';

function meta(item: Item): string {
  const time = formatRelativeTime(item.trashedAt ?? item.editedAt);
  return item.kind === 'folder' ? time : `${time} · ${formatBytes(item.size)}`;
}

export default function FileRow({ item, selected, onToggle, onLongPress }: Props) {
  const selecting = !!onToggle;
  const trashed = item.trashedAt !== null;
  const menuOpen = useActionsOpen(item.id);
  const signedIn = useSignedIn();
  // Too large for cloud backup.
  const localOnly = signedIn && item.size > MAX_UPLOAD_BYTES;
  const openMenu = (anchor: Anchor) => openSheet('actions', [item], { anchor });
  const press = useRowPress({
    onLongPress: selecting ? undefined : onLongPress,
    onContextMenu: selecting ? undefined : openMenu,
  });

  return (
    <ListRow
      {...press}
      glyph={
        selected ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-accent text-inverse-text">
            <Check size={20} aria-hidden />
          </span>
        ) : (
          <KindGlyph kind={item.kind} />
        )
      }
      title={item.name}
      meta={
        <>
          {meta(item)}
          {localOnly && (
            <CloudOff
              size={12}
              role="img"
              aria-label={NOT_BACKED_UP}
              className="ml-1.5 inline align-[-1px]"
            >
              <title>{NOT_BACKED_UP}</title>
            </CloudOff>
          )}
        </>
      }
      selected={selecting ? !!selected : undefined}
      held={menuOpen}
      href={selecting || trashed ? undefined : itemHref(item)}
      onSelect={onToggle ?? ((trigger) => openMenu(anchorFrom(trigger)))}
      trailing={
        item.pinned && <Pin size={16} className="shrink-0 text-text-3" aria-label="Pinned" />
      }
      action={
        !selecting && (
          <IconButton
            icon={Ellipsis}
            label={`More for ${item.name}`}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            onClick={(event) => openMenu(anchorFrom(event.currentTarget))}
          />
        )
      }
    />
  );
}
