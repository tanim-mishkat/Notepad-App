import { useEffect, useRef, useState } from 'react';
import type { Item } from '../db';
import FileSummary from './FileSummary';
import WithBlob from './WithBlob';

function Picture({ blob, alt, onError }: { blob: Blob; alt: string; onError: () => void }) {
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const url = URL.createObjectURL(blob);
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center pb-[env(safe-area-inset-bottom)]">
      <img
        ref={image}
        alt={alt}
        onError={onError}
        className="max-h-full max-w-full object-contain"
      />
    </div>
  );
}

export default function ImageView({ item }: { item: Item }) {
  const [broken, setBroken] = useState(false);

  return (
    <WithBlob item={item}>
      {(blob) =>
        blob && !broken ? (
          <Picture blob={blob} alt={item.name} onError={() => setBroken(true)} />
        ) : (
          <FileSummary item={item} />
        )
      }
    </WithBlob>
  );
}
