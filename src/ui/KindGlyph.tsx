import {
  File,
  FileText,
  FileType,
  Folder,
  Image,
  NotebookPen,
  Sheet,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Kind } from '../db/types';

const ICONS: Record<Kind, LucideIcon> = {
  folder: Folder,
  note: NotebookPen,
  pdf: FileText,
  doc: FileType,
  sheet: Sheet,
  image: Image,
  file: File,
};

interface Props {
  kind: Kind;
  icon?: LucideIcon;
  /** Filled with the kind colour, for the launcher. */
  solid?: boolean;
}

export default function KindGlyph({ kind, icon: Icon = ICONS[kind], solid }: Props) {
  const neutral = kind === 'folder' || kind === 'file';
  const color = neutral ? 'var(--text-2)' : `var(--kind-${kind})`;
  return (
    <span
      aria-hidden
      style={{ '--glyph': color } as CSSProperties}
      className={`grid size-9 shrink-0 place-items-center rounded-[10px] ${
        solid
          ? 'bg-[var(--glyph)] text-bg'
          : 'bg-[color-mix(in_srgb,var(--glyph)_14%,transparent)] text-[var(--glyph)]'
      }`}
    >
      <Icon size={20} />
    </span>
  );
}
