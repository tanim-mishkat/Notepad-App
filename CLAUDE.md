# Notepad App

Offline-first notepad + document toolbox (notes, PDF, DOCX, XLSX, images). One React + TypeScript codebase: PWA on the web, Capacitor wrapper for Android and iOS. Product truth is in `PRODUCT.md`; the design direction is in `.impeccable/surfaces/`.

**Read `PROJECT_CONTEXT.md` before starting work.** It holds the build state, the decisions and their reasons, open review findings and the next steps. Update it when a phase or a decision changes.

## Commands

- `pnpm dev` / `pnpm build` / `pnpm preview`
- `pnpm test` (Vitest), `pnpm lint`, `pnpm typecheck`, `pnpm format` (writes; to check only: `pnpm exec prettier --check src tests`)
- `pnpm test:browser` builds the app and runs `tests/browser` in real browsers; pass `chrome`, `firefox` or `webkit` to run one at a time
- `pnpm cap:sync` after any Capacitor upgrade; commit `android/capacitor.settings.gradle` and `ios/App/CapApp-SPM/Package.swift`

## Rules

- **Local first.** Dexie (IndexedDB) is the source of truth. All reads and writes go through `src/db/`; UI never calls Supabase directly. Sync lives only in `src/sync/`.
- **Never overwrite an imported file.** Edits to imported DOCX / XLSX / PDF save as a new item.
- **Every tool is a lazy route.** Heavy libraries (pdf, docx, xlsx, image codecs) are imported only inside `src/editors/*` and `src/convert/*` modules loaded with `import()`. Nothing heavy in the initial bundle (budget: about 150 KB gzip JS).
- **Conversions go through `src/convert/registry.ts`.** Add a format by registering a converter, not by wiring it into a screen.
- **Platform differences live in `src/platform/`** (pick, save, share). No `Capacitor.*` calls elsewhere.
- **Colour means file kind.** The app has no brand accent; use the theme tokens in `src/app/theme.css`, never raw hex in components.
- Stay on Capacitor 8 and Node 22 until both are moved together (Capacitor 9 needs Node 24). TypeScript stays on the version `typescript-eslint` supports.
- Minimal dependencies; say why when adding one.
- **Files from outside are untrusted.** PDF link targets, Word documents and spreadsheet formulas are hostile input: allow-list what is rendered or opened, and never fetch anything a file points to.
- **Never show a wrong value unmarked, never write a file its own app refuses.** When a tool cannot do something faithfully, it says so in one line before the user saves.
- **The development PC has about 6 GB of RAM.** At most three heavy jobs at once (agents, test runs, builds, headless browsers); one test suite or browser at a time.
