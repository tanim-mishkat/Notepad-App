// WebAssembly encoders, for what the canvas cannot write. Each is fetched on first use.
// The single-thread builds are imported directly: the threaded ones need a cross-origin
// isolated page, and would be bundled for nothing.
import { defaultOptions as avifDefaults } from '@jsquash/avif/meta.js';
import { defaultOptions as webpDefaults } from '@jsquash/webp/meta.js';
import { ImageError, MIME } from './types';

export type WasmFormat = 'webp' | 'avif';

interface Module {
  encode(
    data: Uint8ClampedArray | Uint8Array,
    width: number,
    height: number,
    options: object,
  ): Uint8Array<ArrayBuffer> | null;
}

type Factory = (options: object) => Promise<Module>;

const CODECS = {
  webp: {
    load: () => import('@jsquash/webp/codec/enc/webp_enc.js'),
    options: (quality: number) => ({ ...webpDefaults, quality: quality * 100 }),
  },
  avif: {
    load: () => import('@jsquash/avif/codec/enc/avif_enc.js'),
    options: (quality: number) => ({
      ...avifDefaults,
      // AVIF's scale runs high: 62 (the default 0.82) looks like a JPEG at 82.
      quality: Math.round(quality * 75),
      // The default of 6 takes several times as long on a phone, for slightly smaller files.
      speed: 8,
    }),
  },
};

const modules: Partial<Record<WasmFormat, Promise<Module>>> = {};

function load(format: WasmFormat): Promise<Module> {
  modules[format] ??= CODECS[format]
    .load()
    .then(({ default: factory }) => (factory as unknown as Factory)({ noInitialRun: true }))
    .catch(() => {
      delete modules[format];
      throw new ImageError('unsupported');
    });
  return modules[format];
}

export async function encodeWasm(
  format: WasmFormat,
  { data, width, height }: ImageData,
  quality: number,
): Promise<Blob> {
  const codec = await load(format);
  // Encoding blocks the thread: let a pending abort through, before and after.
  // Not 0: Chromium runs that ahead of timers already due.
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 1));
  await breathe();
  let bytes;
  try {
    const rgba = new Uint8Array(data.buffer);
    bytes = codec.encode(rgba, width, height, CODECS[format].options(quality));
  } catch {
    // Running out of memory leaves the module unusable.
    delete modules[format];
  }
  if (!bytes) throw new ImageError('too-large');
  await breathe();
  return new Blob([bytes], { type: MIME[format] });
}
