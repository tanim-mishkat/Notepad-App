import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { placeMenu, type Anchor } from './anchor';
import { useDismissable } from './dismiss';

interface Props {
  open: boolean;
  onClose: () => void;
  label: string;
  /** From 768 px, opens as a menu here instead of a centred dialog. */
  anchor?: Anchor | null;
  children: ReactNode;
}

export default function Sheet({ open, onClose, label, anchor, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  useDismissable(open, onClose);

  // Layout effect, so the dialog is open before children run their focus effects.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }
    const menu = !!anchor && !!window.matchMedia?.('(min-width: 48rem)').matches;
    dialog.classList.toggle('menu', menu);
    if (!menu) dialog.style.left = dialog.style.top = '';
    if (!dialog.open) dialog.showModal();
    if (menu) placeMenu(dialog, anchor);
  }, [open, anchor]);

  // A menu would drift from its trigger; a bottom sheet just resizes.
  useEffect(() => {
    if (!open) return;
    const onResize = () => ref.current?.classList.contains('menu') && onClose();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open, onClose]);

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-label={label}
      // The close event is async: ignore it if the sheet has been reopened since.
      onClose={() => !ref.current?.open && onClose()}
      // A drag that starts inside and ends on the backdrop is not an outside click.
      onPointerDown={(event) => {
        pressedOutside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedOutside.current && event.target === event.currentTarget) onClose();
      }}
      onContextMenu={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="sheet-body overflow-y-auto overscroll-contain px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
        {children}
      </div>
    </dialog>
  );
}
