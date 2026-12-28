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

// Focus rings belong to the keyboard: a sheet opened by pointer must not look pre-selected.
let byKeyboard = false;
window.addEventListener('keydown', () => (byKeyboard = true), true);
window.addEventListener('pointerdown', () => (byKeyboard = false), true);

const CONTROLS = 'button:not(:disabled), input, select, textarea, a[href]';

/** The first control from the keyboard; otherwise the sheet itself, which draws no ring. */
function focusSheet(body: HTMLElement) {
  const control = byKeyboard ? body.querySelector<HTMLElement>(CONTROLS) : null;
  (control ?? body).focus({ preventScroll: true });
}

export default function Sheet({ open, onClose, label, anchor, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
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
    if (!dialog.open) {
      dialog.showModal();
      focusSheet(body.current!);
    }
    if (menu) placeMenu(dialog, anchor);
  }, [open, anchor]);

  // Content swapped while open takes the focused control with it.
  useEffect(() => {
    if (!open) return;
    const observer = new MutationObserver(() => {
      const active = document.activeElement;
      // Also once a slow view has its first control to give it to.
      if (active === body.current || !ref.current!.contains(active)) focusSheet(body.current!);
    });
    observer.observe(body.current!, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open]);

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
      <div
        ref={body}
        tabIndex={-1}
        className="sheet-body overflow-y-auto overscroll-contain px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] outline-none"
      >
        {children}
      </div>
    </dialog>
  );
}
