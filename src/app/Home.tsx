import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronRight, Search } from 'lucide-react';
import { Link } from 'wouter';
import { countByKind, listRecent } from '../db';
import { WORK_KINDS } from '../db/types';
import FileRow from '../files/FileRow';
import { useNewItem } from '../files/useOpen';
import Fab from '../ui/Fab';
import KindGlyph from '../ui/KindGlyph';
import ListRow from '../ui/ListRow';
import TopBar from '../ui/TopBar';
import { KINDS } from './kinds';
import SyncButton from './SyncButton';

export default function Home() {
  const counts = useLiveQuery(countByKind);
  const recent = useLiveQuery(() => listRecent(8));
  const newItem = useNewItem();

  return (
    <div className="pb-24">
      <h1 className="sr-only">Home</h1>
      <TopBar
        title={
          <Link
            href="/search"
            className="flex h-11 items-center gap-3 rounded-xl bg-surface-2 px-3 text-base text-text-3 transition hover:bg-line"
          >
            <Search size={20} aria-hidden />
            Search
          </Link>
        }
        actions={<SyncButton />}
      />
      <ul>
        {WORK_KINDS.map((kind) => (
          <ListRow
            key={kind}
            tall
            href={`/k/${kind}`}
            glyph={<KindGlyph kind={kind} solid />}
            title={KINDS[kind].label}
            trailing={
              <>
                <span className="text-sm text-text-3 tabular-nums">{counts?.[kind] || ''}</span>
                <ChevronRight size={20} className="text-text-3" aria-hidden />
              </>
            }
          />
        ))}
      </ul>
      {!!recent?.length && (
        <section aria-labelledby="recent">
          <h2 id="recent" className="px-4 pt-8 pb-2 text-sm font-medium text-text-2">
            Recent
          </h2>
          <ul>
            {recent.map((item) => (
              <FileRow key={item.id} item={item} />
            ))}
          </ul>
        </section>
      )}
      <Fab label="New note" onClick={() => newItem({ kind: 'note' })} />
    </div>
  );
}
