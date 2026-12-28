import { useEffect, useRef } from 'react';
import type { Edits } from './engine';
import type { Size } from './edits';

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
 * The original, shown as its edits would leave it. Only CSS moves it: the browser decodes
 * and scales the file itself, so a large photo is never drawn at full size here.
 */
export default function Picture({ blob, alt, source, edits, box, pixelated, onError }: Props) {
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const url = URL.createObjectURL(blob);
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  const sideways = edits.rotate === 90 || edits.rotate === 270;
  // The crop before it is turned.
  const width = sideways ? box.height : box.width;
  const height = sideways ? box.width : box.height;
  const crop = edits.crop ?? { x: 0, y: 0, ...source };
  const scaleX = width / crop.width;
  const scaleY = height / crop.height;

  return (
    <div className="absolute inset-0 overflow-hidden">
      <div
        className="absolute top-1/2 left-1/2 overflow-hidden"
        style={{
          width,
          height,
          // Applied right to left: turned, then flipped, then centred.
          transform: `translate(-50%, -50%) scale(${edits.flipH ? -1 : 1}, ${edits.flipV ? -1 : 1}) rotate(${edits.rotate ?? 0}deg)`,
        }}
      >
        <img
          ref={image}
          alt={alt}
          draggable={false}
          decoding="async"
          onError={onError}
          className="absolute max-w-none select-none"
          style={{
            width: source.width * scaleX,
            height: source.height * scaleY,
            left: -crop.x * scaleX,
            top: -crop.y * scaleY,
            imageRendering: pixelated ? 'pixelated' : undefined,
          }}
        />
      </div>
    </div>
  );
}
