// Ships what pdf.js fetches at run time under `pdfjs/<version>/`: its worker, character maps
// (CJK), substitute fonts and image decoders. Copied from the package, never from a CDN.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';

const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const prefix = `pdfjs/${version}/`;

/**
 * Served name to source file. The worker is served as `.js`, which every server, Capacitor's
 * included, gives a script type. The Liberation fonts (OFL) are left out: devices have their own.
 */
const files = new Map([['pdf.worker.min.js', join(root, 'legacy/build/pdf.worker.min.mjs')]]);
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  for (const file of readdirSync(join(root, folder))) {
    if (/\.(bcmap|pfb|wasm|icc)$/.test(file) || /^LICENSE(?!_LIBERATION)/.test(file)) {
      files.set(`${folder}/${file}`, join(root, folder, file));
    }
  }
}

const TYPES: Record<string, string> = { js: 'text/javascript', wasm: 'application/wasm' };

export function pdfjsAssets(): Plugin {
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0] ?? '';
        const at = path.indexOf(prefix);
        const source = at < 0 ? undefined : files.get(path.slice(at + prefix.length));
        if (!source) return next();
        const type = TYPES[path.slice(path.lastIndexOf('.') + 1)] ?? 'application/octet-stream';
        response.setHeader('Content-Type', type);
        response.end(readFileSync(source));
      });
    },
    generateBundle() {
      for (const [name, source] of files) {
        this.emitFile({ type: 'asset', fileName: prefix + name, source: readFileSync(source) });
      }
    },
  };
}
