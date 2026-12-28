import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { searchItems } from '../db';
import FileRow from '../files/FileRow';
import EmptyState from '../ui/EmptyState';
import TextField from '../ui/TextField';
import TopBar from '../ui/TopBar';

export default function Search() {
  // The query lives in the history entry, so it survives opening a result and coming back.
  const [query, setQuery] = useState<string>(() => history.state?.query ?? '');
  const [term, setTerm] = useState(query);
  const results = useLiveQuery(async () => ({ term, items: await searchItems(term) }), [term]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(query);
      history.replaceState({ ...history.state, query }, '');
    }, 150);
    return () => clearTimeout(timer);
  }, [query]);

  return (
    <>
      <h1 className="sr-only">Search</h1>
      <TopBar
        back="/"
        title={
          <TextField
            type="search"
            label="Search"
            placeholder="Search"
            autoFocus
            autoComplete="off"
            enterKeyHint="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        }
      />
      {results?.term.trim() && !results.items.length ? (
        <EmptyState message="No matches. Try a shorter word." />
      ) : (
        <ul>
          {results?.items.map((item) => (
            <FileRow key={item.id} item={item} />
          ))}
        </ul>
      )}
    </>
  );
}
