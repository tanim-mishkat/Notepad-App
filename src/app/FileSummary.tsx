import type { Item } from '../db';
import { exportItem } from '../files/actions';
import Button from '../ui/Button';
import KindGlyph from '../ui/KindGlyph';
import { useSingleFlight } from '../ui/useSingleFlight';
import { formatBytes } from './format';
import WithBlob from './WithBlob';

function Summary({ item }: { item: Item }) {
  const once = useSingleFlight();
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
      <KindGlyph kind={item.kind} />
      <p className="max-w-full font-medium [overflow-wrap:anywhere]">{item.name}</p>
      <p className="text-sm text-text-3 tabular-nums">{formatBytes(item.size)}</p>
      <p className="text-sm text-text-2">No preview yet.</p>
      <div className="mt-3 flex gap-3">
        <Button disabled={!item.size} onClick={() => once(() => exportItem(item.id, 'share'))}>
          Share
        </Button>
        <Button
          variant="secondary"
          disabled={!item.size}
          onClick={() => once(() => exportItem(item.id, 'save'))}
        >
          Save copy
        </Button>
      </div>
    </div>
  );
}

/** Stands in for kinds without a viewer yet, and for images that cannot be shown. */
export default function FileSummary({ item }: { item: Item }) {
  return <WithBlob item={item}>{() => <Summary item={item} />}</WithBlob>;
}
