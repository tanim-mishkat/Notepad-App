import { useEffect, useRef, useState, type FormEvent } from 'react';
import { baseName, extOf, updateItem, type Item } from '../db';
import Button from '../ui/Button';
import TextField from '../ui/TextField';
import { useSingleFlight } from '../ui/useSingleFlight';
import { errorMessage } from './errors';

interface Props {
  item: Item;
  onDone: () => void;
}

export default function RenameForm({ item, onDone }: Props) {
  const [name, setName] = useState(item.name);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const once = useSingleFlight();

  useEffect(() => {
    // Keep the extension out of the selection; "Draft 1.5" has none.
    const hasExtension = item.kind !== 'folder' && /[a-z]/.test(extOf(item.name));
    const end = hasExtension ? baseName(item.name).length : item.name.length;
    input.current?.focus();
    input.current?.setSelectionRange(0, end);
  }, [item]);

  function submit(event: FormEvent) {
    event.preventDefault();
    void once(async () => {
      try {
        await updateItem(item.id, { name });
        onDone();
      } catch (cause) {
        setError(errorMessage(cause, 'Could not rename. Try again.'));
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex items-start gap-2 p-2">
      <TextField
        ref={input}
        label="Name"
        value={name}
        error={error}
        autoComplete="off"
        enterKeyHint="done"
        className="min-w-0 flex-1"
        onChange={(event) => {
          setName(event.target.value);
          setError('');
        }}
      />
      <Button type="submit">Save</Button>
    </form>
  );
}
