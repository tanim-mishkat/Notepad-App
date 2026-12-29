import { GripVertical } from 'lucide-react';
import { useRef, useState, type PointerEvent } from 'react';
import { formatBytes } from '../../app/format';
import type { Item } from '../../db';
import KindGlyph from '../../ui/KindGlyph';

const ROW = 52;

interface Props {
  items: Item[];
  onChange: (items: Item[]) => void;
  disabled?: boolean;
}

const moved = (items: Item[], from: number, to: number) => {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

/** Files in the order they will go in, moved by their handles: drag, or the arrow keys. */
export default function OrderList({ items, onChange, disabled }: Props) {
  const list = useRef<HTMLOListElement>(null);
  const [held, setHeld] = useState<string>();
  const [said, setSaid] = useState('');

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || to === from) return;
    onChange(moved(items, from, to));
    setSaid(`${items[from]!.name}, ${to + 1} of ${items.length}`);
  };

  const onPointerMove = (event: PointerEvent, id: string) => {
    if (held !== id || !list.current) return;
    const from = items.findIndex((item) => item.id === id);
    const y = event.clientY - list.current.getBoundingClientRect().top;
    move(from, Math.min(items.length - 1, Math.max(0, Math.floor(y / ROW))));
  };

  return (
    <>
      <ol ref={list} className="max-h-[40dvh] overflow-y-auto overscroll-contain">
        {items.map((item, index) => (
          <li
            key={item.id}
            style={{ height: ROW }}
            className={`flex items-center gap-3 border-b border-line pr-1 pl-2 last:border-b-0 ${held === item.id ? 'bg-surface-2' : ''}`}
          >
            <span className="w-5 shrink-0 text-center text-sm text-text-3 tabular-nums" aria-hidden>
              {index + 1}
            </span>
            <KindGlyph kind={item.kind} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base">{item.name}</span>
              <span className="block text-xs text-text-3 tabular-nums">
                {formatBytes(item.size)}
              </span>
            </span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Move ${item.name}, ${index + 1} of ${items.length}`}
              title="Drag, or use the arrow keys"
              className="grid size-11 shrink-0 cursor-grab touch-none place-items-center rounded-xl text-text-3 hover:bg-surface-2 active:cursor-grabbing disabled:opacity-40"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                setHeld(item.id);
              }}
              onPointerMove={(event) => onPointerMove(event, item.id)}
              onPointerUp={() => setHeld(undefined)}
              onPointerCancel={() => setHeld(undefined)}
              onKeyDown={(event) => {
                const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
                if (!step) return;
                event.preventDefault();
                move(index, index + step);
              }}
            >
              <GripVertical size={20} aria-hidden />
            </button>
          </li>
        ))}
      </ol>
      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}
