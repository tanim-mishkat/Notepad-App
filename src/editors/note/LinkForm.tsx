import type { Editor } from '@tiptap/core';
import { ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { openExternal } from '../../platform';
import Button from '../../ui/Button';
import TextField from '../../ui/TextField';
import { isSafeUrl } from './extensions';
import { toLinkHref } from './links';

export default function LinkForm({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const [current] = useState(() =>
    editor.isActive('link') ? String(editor.getAttributes('link').href ?? '') : null,
  );
  const [value, setValue] = useState(current ?? '');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const href = toLinkHref(value);
    if (!href) return setError('Enter a web or email address.');

    const chain = editor.chain().focus();
    if (current !== null) chain.extendMarkRange('link').setLink({ href });
    else if (!editor.state.selection.empty) chain.setLink({ href });
    else {
      const marks = [{ type: 'link', attrs: { href } }];
      chain.insertContent({ type: 'text', text: value.trim(), marks });
    }
    chain.run();
    onDone();
  }

  function remove() {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    onDone();
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-2 p-2">
      <TextField
        ref={input}
        label="Link address"
        placeholder="https://"
        inputMode="url"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        value={value}
        error={error}
        onChange={(event) => {
          setValue(event.target.value);
          setError('');
        }}
      />
      <div className="flex justify-end gap-2">
        {current !== null && (
          <>
            {isSafeUrl(current) && (
              <Button variant="ghost" className="mr-auto" onClick={() => openExternal(current)}>
                <ExternalLink size={16} aria-hidden />
                Open
              </Button>
            )}
            <Button variant="secondary" onClick={remove}>
              Remove
            </Button>
          </>
        )}
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}
