# Notepad App

An offline-first notepad and document toolbox for notes, PDF, Word, spreadsheet and image files.
One React and TypeScript codebase runs as a PWA on the web and as Android and iOS apps through Capacitor.

## Status

| Area                          | Status      | Notes                                                                                                                                                           |
| ----------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notes                         | Works       | Rich Markdown editor. Imports md, txt, html, docx. Exports md, txt, html, pdf, docx.                                                                            |
| Files, folders, trash, search | Works       | Files and folders, trash, and search screens.                                                                                                                   |
| Images                        | Works       | Crop, rotate, flip, resize. Converts between JPEG, PNG, WebP and AVIF. Batch convert.                                                                           |
| Cloud sync (optional)         | Built       | Runs only when the Supabase keys are set. See [Cloud sync](#cloud-sync-optional).                                                                               |
| PDF viewer and tools          | Works       | View, zoom, find, links. Reorder, rotate, delete, split, add and combine pages. Compress, resize pages, PDF to images, images to PDF, PDF to text and Markdown. |
| PDF mark up and form filling  | In progress | On a branch. Not in `main` yet.                                                                                                                                 |
| Word viewer                   | In progress | Built on branch `phase6-doc`, not yet reviewed. In `main`, Word files import as notes.                                                                          |
| Spreadsheet tools             | In progress | Engine and converters on branch `phase6`, under review. No grid screen yet.                                                                                     |

The full state of the build, the decisions behind it and the next steps are in [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md).

## Requirements

- Node 22
- pnpm 12.6.0 (set by the `packageManager` field in `package.json`)

## Getting started

```sh
pnpm install
pnpm dev
```

Open the local URL that Vite prints. The app runs fully on the device, with no account and no keys.
The home screen lists five kinds: Note, PDF, Doc, Sheet and Image.

## Commands

| Command               | What it does                                                                                                                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`            | Starts the Vite dev server.                                                                                                                                                                                                               |
| `pnpm build`          | Runs `pnpm typecheck`, then builds the web app into `dist/`.                                                                                                                                                                              |
| `pnpm preview`        | Serves the built `dist/` folder locally.                                                                                                                                                                                                  |
| `pnpm test`           | Runs the Vitest suite once.                                                                                                                                                                                                               |
| `pnpm test:browser`   | Builds the app and runs the cases in `tests/browser` in real browsers. Uses the installed Chrome or Edge. Firefox and WebKit run too when Playwright's builds are present. Pass names to choose: `chrome`, `msedge`, `firefox`, `webkit`. |
| `pnpm lint`           | Runs ESLint on the repo.                                                                                                                                                                                                                  |
| `pnpm typecheck`      | Type-checks the app and `tests/browser`.                                                                                                                                                                                                  |
| `pnpm format`         | Formats the repo with Prettier. Writes changes to files.                                                                                                                                                                                  |
| `pnpm generate-icons` | Runs `pwa-assets-generator` to create PWA icons.                                                                                                                                                                                          |
| `pnpm cap:sync`       | Runs `pnpm build`, then `cap sync` for the native projects.                                                                                                                                                                               |

The browser tests check image output pixel by pixel. They also check that no request leaves the page's origin.

## Cloud sync (optional)

Sync needs two variables in `.env`. Copy `.env.example` to start.

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Without both, sync stays off. Setup steps are in [`supabase/README.md`](supabase/README.md). In short: create a Supabase project, run `supabase/migrations/0001_init.sql`, and set up sign-in. Then add the same values as GitHub secrets `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` for the keep-alive workflow.

## Android and iOS

- `pnpm cap:sync` builds the web app and copies it into the native projects. Run it after any Capacitor upgrade.
- Commit `android/capacitor.settings.gradle` and `ios/App/CapApp-SPM/Package.swift` with the upgrade.
- The CI workflow `.github/workflows/android.yml` runs on pushes to `main` and on manual runs. It runs lint, tests, the build and `cap sync`. It then builds a debug APK and uploads it as the `notepad-debug-apk` artifact.
- The app name and app ID in `capacitor.config.ts` are placeholders.

## Project layout

- `src/app`: screens, app shell, theme and sync controls.
- `src/convert`: format converters. Each one is listed in `registry.ts` and loaded on demand.
- `src/db`: Dexie (IndexedDB) database. All reads and writes go through here.
- `src/editors`: tool modules, loaded on demand. Today: `note`, `image` and `pdf`.
- `src/files`: file and folder lists, item actions, trash and the move picker.
- `src/platform`: platform differences, such as picking, saving and opening files.
- `src/sync`: optional Supabase sync.
- `src/ui`: shared UI components.
- `tests/browser`: browser test cases.
- `supabase`: database migrations and setup notes.
- `android`, `ios`: Capacitor native projects.

## Rules for contributors

- Local first: Dexie is the source of truth. UI never calls Supabase directly.
- Sync code lives only in `src/sync/`.
- Never overwrite an imported file. Edits to imported DOCX, XLSX or PDF save as a new item.
- Heavy libraries load only inside `src/editors/*` and `src/convert/*`, through `import()`. The initial JS budget is about 150 KB gzip.
- Add a conversion by registering it in `src/convert/registry.ts`, not by wiring it into a screen.
- Platform differences live in `src/platform/`. No `Capacitor.*` calls elsewhere.
- Colour means file kind. Use the theme tokens in `src/app/theme.css`. No raw hex in components.
- Stay on Capacitor 8 and Node 22 until both move together. Capacitor 9 needs Node 24.
- Keep dependencies minimal, and say why when adding one.
