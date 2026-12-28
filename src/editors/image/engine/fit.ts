/** Below this, lossy results look broken; smaller dimensions look better. */
export const MIN_QUALITY = 0.4;
export const MIN_LONG_SIDE = 64;
export const SHRINK = 0.85;
/** Encodes spent at one size at the most. */
export const MAX_ENCODES = 7;

export type Encode = (quality: number | undefined, scale: number) => Promise<Blob>;

export interface Fitted {
  blob: Blob;
  quality?: number;
  scale: number;
}

interface Target {
  /** Without it, one encode at the requested quality and scale. */
  maxBytes?: number;
  /** Absent for lossless formats, where only the size can change. */
  quality?: number;
  /** Long side at scale 1. */
  longSide: number;
  startScale?: number;
}

/**
 * The best encoding within `maxBytes`: the highest quality at the largest size. If nothing
 * fits, not even at the smallest size, the smallest result (`blob.size > maxBytes`).
 */
export async function fit(
  encode: Encode,
  { maxBytes, quality, longSide, startScale = 1 }: Target,
): Promise<Fitted> {
  let scale = startScale;
  const attempt = async (q: number | undefined): Promise<Fitted> => ({
    blob: await encode(q, scale),
    quality: q,
    scale,
  });
  if (maxBytes === undefined) return attempt(quality);

  const floor = quality === undefined ? undefined : Math.min(MIN_QUALITY, quality);
  const minScale = Math.min(startScale, MIN_LONG_SIDE / longSide);
  let smallest: Fitted | undefined;
  const fits = (result: Fitted) => {
    if (!smallest || result.blob.size < smallest.blob.size) smallest = result;
    return result.blob.size <= maxBytes;
  };

  // The requested quality first. Once shrinking, the floor first: it decides whether to go on.
  for (let first = true; ; first = false) {
    if (first) {
      const top = await attempt(quality);
      if (fits(top)) return top;
    }
    if (!first || floor !== quality) {
      let best = await attempt(floor);
      if (fits(best)) {
        if (floor === undefined || quality === undefined || floor === quality) return best;
        if (!first) {
          const top = await attempt(quality);
          if (fits(top)) return top;
        }
        // Bisect in hundredths between a quality that fits and one that does not.
        let low = Math.round(floor * 100);
        let high = Math.round(quality * 100);
        for (let left = MAX_ENCODES - 2; left > 0 && high - low > 1; left--) {
          const middle = (low + high) >> 1;
          const result = await attempt(middle / 100);
          if (fits(result)) {
            best = result;
            low = middle;
          } else {
            high = middle;
          }
        }
        return best;
      }
    }
    if (scale <= minScale) return smallest!;
    scale = Math.max(minScale, scale * SHRINK);
  }
}
