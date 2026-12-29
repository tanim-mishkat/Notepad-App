// `pnpm test:browser [chrome|msedge|firefox|webkit ...]`
// Builds the page with Vite into a temporary folder and runs its cases headless. With no
// names: the installed Chrome or Edge, plus Playwright's Firefox and WebKit where present.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox, webkit } from 'playwright-core';
import { build, preview } from 'vite';
import { pdfjsAssets } from '../../vite-pdfjs-assets.ts';

const BROWSERS = {
  chrome: () => chromium.launch({ channel: 'chrome' }),
  msedge: () => chromium.launch({ channel: 'msedge' }),
  firefox: () => firefox.launch(),
  webkit: () => webkit.launch(),
};

// Never hang a build.
setTimeout(() => {
  console.error('Browser tests timed out.');
  process.exit(1);
}, 420_000).unref();

const named = process.argv.slice(2);
const unknown = named.filter((name) => !(name in BROWSERS));
if (unknown.length) {
  console.error(`Unknown browser: ${unknown.join()}. Use ${Object.keys(BROWSERS).join(', ')}.`);
  process.exit(1);
}

const reason = (error) => error.message.split('\n')[0];

async function open(name) {
  try {
    return { name, browser: await BROWSERS[name]() };
  } catch (error) {
    return { name, missing: reason(error) };
  }
}

/** The browsers to run, or an exit with a message when a needed one is absent. */
async function launch() {
  if (named.length) {
    const opened = await Promise.all(named.map(open));
    const missing = opened.filter((entry) => entry.missing);
    if (!missing.length) return opened;
    for (const entry of missing) console.error(`${entry.name}: ${entry.missing}`);
    process.exit(1);
  }
  let main = await open('chrome');
  if (main.missing) main = await open('msedge');
  if (main.missing) {
    console.error(
      `No browser to test with. Install Google Chrome or Microsoft Edge.\n${main.missing}`,
    );
    process.exit(1);
  }
  const optional = await Promise.all(['firefox', 'webkit'].map(open));
  for (const entry of optional) {
    if (entry.missing) console.log(`${entry.name}: not installed, skipped`);
  }
  return [main, ...optional.filter((entry) => !entry.missing)];
}

// Two pages, one reading each way.
const PRINTED =
  '<p><a href="https://example.com/">A link</a></p>' +
  '<p>He wrote ירושלים היא עיר here</p>' +
  '<p>We use Excel و Word</p>' +
  '<p>The word قلم means pen</p>' +
  '<p style="break-before: page">Second page: the office is flat</p>' +
  '<p dir="rtl" lang="ar">هذا نص عربي لاختبار البحث. الطقس جميل اليوم في القاهرة.</p>' +
  '<p dir="rtl" lang="he">זהו טקסט בעברית. מזג האוויר נעים היום.</p>' +
  '<p dir="rtl" lang="ar">في الأعوام 2019-2020 راجع https://example.com/a-b الآن.</p>' +
  '<p dir="rtl" lang="he">ביקרתי ב New York אתמול (בקיץ).</p>' +
  '<p dir="rtl" lang="he">(שלום עולם)</p>';

/** Runs every case on one thread path, writing to `log`. Returns the number of failures. */
async function test({ name, browser }, url, path, log) {
  const context = await browser.newContext();
  const requests = [];
  context.on('request', (request) => requests.push(request.url()));
  // Only Chromium can print to PDF.
  if (name === 'chrome' || name === 'msedge') {
    await context.exposeFunction('printedPdf', async () => {
      const sheet = await context.newPage();
      await sheet.setContent(PRINTED);
      const pdf = await sheet.pdf();
      await sheet.close();
      return [...pdf];
    });
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let failed = 0;
  const line = (ok, label, detail) => {
    log(`  ${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(28)} ${detail}`);
    if (!ok) failed++;
  };

  log(`\n${name} ${browser.version()}, ${path} thread`);
  await page.goto(`${url}?path=${path}`);
  await page.waitForFunction(() => window.suite, undefined, { timeout: 45_000 });
  const { names, hasWorkerPath } = await page.evaluate(() => window.suite);
  if (path === 'worker' && !hasWorkerPath) {
    log('  skipped: no OffscreenCanvas in this build, so no worker is used');
    await context.close();
    return 0;
  }

  for (const title of names) {
    const start = Date.now();
    const report = await page.evaluate((id) => window.suite.run(id), title);
    if (!report.checks) continue;
    const seconds = ((Date.now() - start) / 1000).toFixed(1);
    line(!report.failures.length, title, `${report.checks} checks, ${seconds}s`);
    for (const note of report.notes) log(`         ${note}`);
    for (const failure of report.failures.slice(0, 8)) log(`         x ${failure}`);
    if (report.failures.length > 8) log(`         ... ${report.failures.length - 8} more`);
  }

  const origin = new URL(url).origin;
  const outside = requests.filter(
    (request) => !/^(data|blob):/.test(request) && new URL(request).origin !== origin,
  );
  line(!outside.length, 'no request leaves the origin', outside.join(' ') || `${requests.length}`);
  // The encoders are fetched on demand, so seeing them shows that requests are being watched.
  line(
    requests.some((r) => r.endsWith('.wasm')),
    'requests are observed',
    '',
  );
  line(!errors.length, 'no uncaught error', errors.join(' | '));
  await context.close();
  return failed;
}

const started = Date.now();
const browsers = await launch();
const outDir = await mkdtemp(join(tmpdir(), 'notepad-browser-'));
const shared = {
  configFile: false,
  root: import.meta.dirname,
  logLevel: 'error',
  build: { outDir, emptyOutDir: true },
};
let failed = 0;
let server;
try {
  // As in vite.config.ts: the image worker is an ES module.
  await build({ ...shared, worker: { format: 'es' }, plugins: [pdfjsAssets()] });
  server = await preview(shared);
  const url = server.resolvedUrls.local[0];
  // Browsers side by side, each one's output printed when it is done.
  await Promise.all(
    browsers.map(async (entry) => {
      const lines = [];
      const log = (line) => lines.push(line);
      for (const path of ['worker', 'main']) {
        // Added after the wait: `+= await` would lose another browser's count.
        const count = await test(entry, url, path, log);
        failed += count;
      }
      console.log(lines.join('\n'));
    }),
  );
} finally {
  await Promise.all(browsers.map(({ browser }) => browser.close()));
  await server?.close();
  await rm(outDir, { recursive: true, force: true });
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${failed ? `${failed} FAILED` : 'All passed'} in ${seconds}s`);
process.exit(failed ? 1 : 0);
