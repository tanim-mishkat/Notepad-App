import { useEffect, useRef } from 'react';
import type { Edits } from './engine';
import { previewMatrix, type Size } from './edits';

interface Props {
  blob: Blob;
  alt: string;
  source: Size;
  edits: Edits;
  /** Where the result is drawn, in CSS pixels. */
  box: Size;
  pixelated: boolean;
  onError: () => void;
}

/**
 * The original, shown as its edits would leave it. It is laid out at its own size and one
 * transform does the rest, the same mapping the engine applies: nothing is left to how a
 * browser fits one kind of picture or another into a box. Only CSS moves it, so a large
 * photo is never redrawn here.
 */
export default function Picture({ blob, alt, source, edits, box, pixelated, onError }: Props) {
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const url = URL.createObjectURL(blob);
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  return (
    <div className="absolute inset-0 overflow-hidden">
      <img
        ref={image}
        alt={alt}
        draggable={false}
        decoding="async"
        onError={onError}
        className="absolute top-0 left-0 max-w-none origin-top-left select-none"
        style={{
          width: source.width,
          height: source.height,
          transform: `matrix(${previewMatrix(source, edits, box).join(',')})`,
          imageRendering: pixelated ? 'pixelated' : undefined,
        }}
      />
    </div>
  );
}
