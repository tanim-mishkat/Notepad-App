import { FileCode } from 'lucide-react';
import { useCallback, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTextAutosave } from '../../app/autosave';
import { saveNoteContent, type Item } from '../../db';
import Confirm from '../../files/Confirm';
import IconButton from '../../ui/IconButton';
import Sheet from '../../ui/Sheet';
import { toast } from '../../ui/toast';
import { TopBarSlot } from '../../ui/topBarSlot';
import { canOpen, isLossless } from './markdown';
import RichText from './RichText';
import { useKeyboardInset } from './useKeyboardInset';

type Mode = 'rich' | 'source';

const MODE_KEY = 'note.mode';

function storedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'source' ? 'source' : 'rich';
  } catch {
    return 'rich';
  }
}

function rememberMode(mode: Mode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // Not remembered; still applied.
  }
}

export default function NoteEditor({ item }: { item: Item }) {
  const [text, setText] = useTextAutosave({
    id: item.id,
    stored: item.content ?? '',
    save: async (content, base) => {
      const { conflict } = await saveNoteContent(item.id, content, base);
      if (conflict) toast('Edited elsewhere. The other version is saved as a copy.');
    },
    onRescued: () => toast('This note was deleted elsewhere. Your text is saved as a new note.'),
    onError: () => toast('Could not save this note. Your text is kept and will retry.'),
  });
  // A note the rich view cannot hold opens as Markdown, whatever the preference.
  const [mode, setMode] = useState<Mode>(() =>
    storedMode() === 'rich' && isLossless(text) ? 'rich' : 'source',
  );
  // Holds for the text the reader accepted, not for what arrives or is typed later.
  const [accepted, setAccepted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const slot = useContext(TopBarSlot);
  const keyboard = useKeyboardInset();
  const showSource = useCallback(() => {
    setAccepted(false);
    setMode('source');
  }, []);
  const autoFocus = !item.content;

  function show(next: Mode) {
    setMode(next);
    rememberMode(next);
  }

  function toggle() {
    if (mode === 'rich') show('source');
    else if (accepted || isLossless(text)) show('rich');
    else setConfirming(true);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" style={{ paddingBottom: keyboard }}>
      {slot &&
        createPortal(
          <IconButton
            icon={FileCode}
            label="Markdown"
            aria-pressed={mode === 'source'}
            className="aria-pressed:bg-accent/15 aria-pressed:text-accent"
            onClick={toggle}
          />,
          slot,
        )}

      {mode === 'rich' ? (
        <RichText
          text={text}
          onChange={setText}
          onUnsupported={showSource}
          autoFocus={autoFocus}
          keyboard={keyboard}
        />
      ) : (
        <textarea
          aria-label="Note"
          placeholder="Write"
          autoFocus={autoFocus}
          value={text}
          onChange={(event) => {
            setAccepted(false);
            setText(event.target.value);
          }}
          className="min-h-0 w-full flex-1 resize-none bg-transparent px-[max(1rem,calc((100%-70ch)/2))] pt-2 pb-[calc(1rem+env(safe-area-inset-bottom))] font-mono text-base leading-relaxed outline-none"
        />
      )}

      <Sheet open={confirming} onClose={() => setConfirming(false)} label="Simplify formatting">
        <Confirm
          title="Editing in rich view will simplify some of this note's formatting."
          confirmLabel="Switch"
          variant="primary"
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            if (!canOpen(text)) return void toast('This note is too complex for the rich view.');
            setAccepted(true);
            show('rich');
          }}
        />
      </Sheet>
    </div>
  );
}
