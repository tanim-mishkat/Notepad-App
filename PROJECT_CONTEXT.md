# Project context and handoff

Read this before working on the repo. It records what is built, what was decided and why, and what to do next.
The rules for code are in [`CLAUDE.md`](CLAUDE.md); the product is in [`PRODUCT.md`](PRODUCT.md); the design direction is in `.impeccable/surfaces/`.

Last updated: 2026-12-29.

## What the owner asked for

An offline-first notepad and document toolbox for Android, iOS and the web:

- Works with no internet; saves to the cloud automatically when online.
- Notes in Markdown, files and folders, import and export across formats.
- PDF viewer and editor, PDF compress and resize; DOCX editor; XLSX editor; image resize, compress and convert.
- The home screen lets you choose what to work with: Note, PDF, Doc, Sheet or Image.
- Minimal, no friction, no unnecessary text. Black background. Dark by default, light available.
- Free hosting and a free database. Fast and light. The owner will keep building on it.

Decisions the owner made:

- **Foundation:** one React + TypeScript web codebase, wrapped with Capacitor for Android and iOS, also served as the website.
- **iOS:** an installable web app for now; the native iOS project is in the repo for a later App Store build.
- **Sign-in:** optional. The app opens with no account. Google or an email code only turns on cloud sync.
- **Keys:** everything that needs an account is wired through environment variables. Do not ask for keys or wait on them; the owner pastes real values and tests at the end.

## Progress

| Phase | What                                           | State                                                                      |
| ----- | ---------------------------------------------- | -------------------------------------------------------------------------- |
| 0     | Scaffold (Vite, PWA, Capacitor, CI)            | Done, on `main`                                                            |
| 1     | Core (home, files, folders, trash, search)     | Done, on `main`                                                            |
| 2     | Notes (editor, import, export)                 | Done, on `main`                                                            |
| 3     | Sync (Supabase, Google and email-code sign-in) | Built, on `main`. Never run against a real Supabase project                |
| 4     | Images                                         | Done, on `main`                                                            |
| 5     | PDF: viewer, page organiser, tools             | Done, on `main` (`12cb714`)                                                |
| 5     | PDF: Mark up and Fill (form filling)           | Unfinished, on branch `phase5-markup`. Not reviewed                        |
| 6     | Spreadsheet engine and converters              | On branch `phase6`. Two reviews done; the second found new must-fix faults |
| 6     | Spreadsheet grid screen                        | Not started                                                                |
| 6     | Word viewer                                    | Built on branch `phase6-doc`. Not reviewed                                 |

Roughly 65% of the plan is built. Details of each unfinished branch are in [State at handoff](#state-at-handoff).
| 7 | Cross-format conversions, accessibility, bundle trim | Not started |
| 8 | Ship: icons, licence notices, deploy, APK, setup checks | Not started |

## State at handoff

The build was paused on 2026-12-29 at the owner's request, part-way through Phases 5 and 6. Wait for the owner to say continue before starting agents.

All work is on GitHub (`tanim-mishkat/Notepad-App`). Nothing important lives only on the PC.

| Branch          | Head          | What it holds                                                          | State                                                                                                |
| --------------- | ------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `main`          | see `git log` | Phases 0 to 4, and PDF viewer, organiser and tools                     | All checks pass: 1,486 tests, entry 130.00 kB gzip, precache 249 entries (11,033 KiB), browser suite |
| `phase5-markup` | `46d2338`     | PDF Mark up and Fill, unfinished. Branched from `main` at `12cb714`    | Compiles and lints. 520 of 521 PDF tests pass. Never reviewed. **Do not merge as is**                |
| `phase6`        | `c9d4c54`     | Spreadsheet engine, sheet and Word converters. Branched from `87a01cb` | All checks pass (1,661 tests). Re-review verdict: not ready; findings listed below                   |
| `phase6-doc`    | `5a15f67`     | Word viewer. Branched from an older PDF commit (`4caacff`)             | Builder's checks pass (1,435 tests). No code review, no design review                                |

Notes on the branches:

- `phase6` and `phase6-doc` do not contain the final PDF work. Merge `main` into each before merging it back. Expect small conflicts in `src/app/ItemScreen.tsx`, `KindScreen.tsx`, `kinds.ts`, `entry.test.ts`, `theme.css`, `src/ui/Button.tsx`, `src/db/kinds.ts`, `src/convert/registry.ts` and `.prettierignore`.
- Work happened in git worktrees inside a temporary folder. If they are gone, recreate one with `git worktree add <path> <branch>` and `pnpm install`; if they are still registered but missing, run `git worktree prune`.

### `phase5-markup`: where the PDF Mark up and Fill work stopped

The agent building it was cut off mid-task, so it wrote no report. What follows is from reading the branch.

- **New files in `src/editors/pdf/`:** `markup.ts` (pure state: inks, placing, moving, sizing, undo), `useMarkup.ts`, `MarkLayer.tsx` (one overlay per drawn page), `MarkOptions.tsx` (bar for the selected mark), `SignSheet.tsx`, `signature.ts`, `picture.ts`, `fill.ts`, `useFill.ts`, `FillLayer.tsx` (real inputs over the page), and tests for each, plus `PdfScreen.edit.test.tsx`. `PdfScreen.tsx`, `Viewer.tsx`, `PageView.tsx`, `tools.ts`, `pdf.css`, `theme.css` and `tests/browser/pdf.ts` were changed.
- **Both tools are wired into the view bar** ("Mark up", "Fill") as modes beside Pages (`type Edits = 'pages' | 'markup' | 'fill'` in `PdfScreen.tsx`). They are reachable in the app on this branch, which is why it must not be merged yet.
- **Decisions already in the code, to keep:**
  - Ink colours are content, not UI: `PEN_INKS` (black, red, blue, green) and `HIGHLIGHT_INKS` (yellow, green, pink) are data in `markup.ts` and are written into the file as they are.
  - Marks are held in the engine's measure (points of the displayed page, top-left origin), so they stay put under zoom and rotation.
  - The signature is drawn once and kept on the device in the `meta` table under the key `pdf.signature` (`signature.ts`), through `src/db`.
  - Saving marks calls `applyMarks(blob, marks, { flatten: doc.info.hasForm })`: a document with a form is flattened when marked up. The screen should say so before Save; check whether it does.
  - One additive engine change: `FormField.label` (the field's tooltip, `/TU`), used as the accessible name of a form input (`engine/form.ts`, `engine/types.ts`, with a test).
  - Unsaved marks and unsaved form values use the same drafts path and pending rule as page edits; the three modes are exclusive.
- **Known failing test:** `PdfScreen.edit.test.tsx` > "with the keyboard up" > "keeps the bar over it, and brings the field being typed in into what is left".
- **The agent's last note:** in the Sign sheet, "Place" now works (the fault was the sheet's slide-in, not the drawing pad); the next failure was that no mark is selected after Place.
- **Not done or unknown:** the full test suite, the build and the browser suite were not run on this branch; captures named `pdf-markup-*` and `pdf-fill-*` exist only on the PC; the gesture rule (one finger draws, two fingers scroll and zoom) was required by the brief and must be confirmed in `MarkLayer.tsx`; the `xfa` notice and view-only handling for these two modes must be confirmed; no review of any kind has happened.
- **To finish:** read the branch against the brief below, fix the failing test and the Sign placement, run every check, then one code review and one design review, one fix round, one re-check, merge.

The brief for this work, in short: Mark up has Text, Draw, Highlight, Shape, Image and Sign; tap to place, drag to move, handles to resize, a small bar for the selected mark, undo and redo for everything; text edits in place and is never hidden by the keyboard; drawing never fights page scroll; a 500-page file still scrolls as before. Fill shows only when the PDF has a form, lays real inputs over the pages (text with `maxLength`, checkbox, radio, choice with `multiple`, skipping `hidden`), moves in the engine's field order, and saves a new item through `fillForm`, leaving the form fillable. View-only files get neither tool. Tests must fail when the code is deliberately broken.

## How the work is done

- The owner's global instructions set the workflow: the main session plans, briefs and reviews; `coder` agents write code; `reviewer` agents review; findings go back for one fix round and one re-review. UI work uses the `impeccable` skill (Operate mode).
- Each phase is built on its own branch, reviewed, fixed, then merged to `main` with `--no-ff` and pushed. Merge messages say why each new dependency was added.
- Checks before any merge: `pnpm exec prettier --check src tests`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:browser`.
- **The development PC has about 6 GB of RAM.** More than three heavy jobs at once (agents, test runs, builds, headless browsers) has crashed the session several times. Run one test suite or one browser at a time; run anything that can hang in a child process with `node --max-old-space-size=1024` and a hard timeout.
- Microsoft Excel is installed and was used, invisibly through COM on scratch files, as the reference for spreadsheet behaviour. No Java, no `gh`, no Supabase CLI on the machine. The Vercel CLI is present.
- Ask the owner before: system-level changes (installing JDK 21 for local Android builds), deploys under their accounts, and licence calls (an LGPL HEIC decoder).

## Decisions and why

### Across the app

- **Local first.** Dexie (IndexedDB) holds everything: tables `items`, `blobs`, `meta`. Item kinds: `folder | note | doc | sheet | pdf | image | file`. Sync is a separate layer in `src/sync/` and is hidden when the Supabase keys are absent.
- **An imported file is never overwritten.** Every tool saves its result as a new item.
- **Every tool is a lazy route.** The entry chunk is about 130 kB gzip against a budget of about 150 kB.
- **Conversions go through `src/convert/registry.ts`** (`Convert = (input: Blob, name: string) => Promise<Blob>`). Export menus are generated from it.
- **Design:** true black in dark mode, white in light. No brand accent. Colour means file kind only (Note amber, PDF vermilion, Doc blue, Sheet green, Image violet), set through `data-kind` and `--accent`. Red is only for irreversible confirms and inline error text. Hairline rows, not cards. System fonts. One-word labels. Bottom sheets on phones. A disabled primary button is neutral, never a faded accent.
- **Error messages** are one sentence with no trailing full stop inside engines; screens add their own punctuation.
- **Browser floor:** Chrome 110, Safari 16.4 (set by the pdf.js legacy build).

### Notes (`src/editors/note/`)

- TipTap editor; the note is stored as Markdown. Own reader and writer (`read.ts`, `write.ts`), not `@tiptap/markdown`.
- Four invariants are enforced by randomised tests (`invariants.test.ts`): a round trip keeps the document; "lossless" means no text is lost; paste never changes text silently (Markdown paste converts only when the stored characters equal the pasted ones); a forced switch to raw Markdown can only lose formatting.

### Images (`src/editors/image/`)

- Canvas-based engine; AVIF and WebP encoders are lazy WASM (`@jsquash/*`). Metadata is stripped on re-encode.
- A truncated JPEG is rejected (decode check, all-clear bitmap check, baseline and progressive JPEG only), not turned into a blank picture.
- HEIC input is not supported: the available decoder is LGPL. This is the owner's call.

### PDF (`src/editors/pdf/`)

- Libraries: `pdfjs-dist` legacy build (rendering, text) and `@cantoo/pdf-lib` (writing; the maintained fork of pdf-lib). No writer worker.
- Engine API in `engine/index.ts`: pages are 0-based; coordinates are displayed-page points with a top-left origin. `info`, `open` (render, text, links, image), `assemble`, `resizePages`, `imagesToPdf`, `pageToImage`, `extractText`, `compress`, `applyMarks`, `readForm`, `fillForm`. Errors are `PdfError` with codes `unreadable | password | wrong-password | protected | damaged | too-large | empty | invalid | bad-image | no-text | xfa`.
- **Encrypted PDFs can be viewed with the password but are never rewritten.** Damaged and oversized files are view only. Write caps: 100 MB, or 50 MB on devices with 2 GB of memory or less.
- **Link targets are untrusted.** The screens allow only `http`, `https` and `mailto`.
- **While page edits are unsaved, nothing may deliver the stored file as if it were the new arrangement.** The view bar collapses to Find, a notice and the way back to Pages; Share, Save copy, Export and Duplicate are withheld with one line of reason (`src/files/pending.ts`).
- **A save refused because the file is view only** discards the page edits, returns to viewing and says why in one toast. A transient failure keeps the edits and offers a retry.
- All 168 pdf.js cMaps are precached so CJK PDFs render offline. The standard-font replacements (LiberationSans) are not shipped.
- Known limits: a nested-form "bomb" PDF cannot be capped (pdf.js has no setting for it); copying after Ctrl+A on a long file copies only the pages currently drawn and says so; after a failed save, leaving and reopening the same file shows "Edits discarded" with no Undo (`src/editors/drafts.ts`, the `stayed` check; a real fix needs the open screen to reload on Undo).

### Spreadsheets (`src/editors/sheet/engine/`, branch `phase6`)

- SheetJS CE 0.20.3 is vendored at `vendor/xlsx-0.20.3.tgz` (its npm package is stale; Apache-2.0) for reading and writing xlsx, xls, csv, ods. The formula evaluator, number formatting and cell store are our own. Reading and writing run in a worker.
- Decisions:
  - **A.** On import, a formula whose computed value differs from the file's cached value keeps the file's value and is marked `unsupported`. A wrong number is never shown unmarked.
  - **B.** Formulas that cannot be written in a form Excel accepts (other files, DDE, defined names, table references, foreign syntax) are saved as their values.
  - **C.** A typed formula is written as a formula only if it compiles and fits Excel's limits. Bad syntax is saved as text; an over-limit formula the app can compute is saved as its value.
  - **D.** No main-thread fallback. Work timeout 60 s, start timeout 10 s; a crashed worker is replaced.
  - **E.** Cell cap 500,000 only when `navigator.deviceMemory >= 8`, otherwise 200,000 (so iOS and Firefox always get 200,000).
  - **F.** Sheet to PDF is capped at 20,000 cells. ISO dates in CSV become dates. Hidden rows, hidden columns and row heights survive in `.xlsx` only.
- The grid screen must mark `unsupported` cells and must say what a saved copy loses. Suggested line: "Formulas that use other files, names or tables are saved as their values."
- Measured against Excel (21,664 formulas): wrong typed results fell from 1,813 to 223 in the fix round; imported results that differ without a flag fell from 1,438 to 11. `oracle.json` holds Excel's answers and every accepted difference with its reason.
- Not done: Shift-JIS and cp1256 detection for CSV; bare error constants in `.ods`; a corrupted `.xlsb` can exhaust memory inside SheetJS (only the worker's death or timeout covers it).
- Only 52 functions exist. Missing ones that real files use often: SUMIFS, COUNTIFS, SUBTOTAL, SUBSTITUTE. This Excel build (16.0) lacks XLOOKUP, CONCAT, SORT and FILTER, so those could not be checked against it.

#### Open findings from the re-review of `c9d4c54` (verdict: not ready for the grid screen)

Paths are under `src/editors/sheet/engine/`. The reviewer's scripts and Excel's answers were in a temporary folder and may be gone; the reproductions below are enough to rebuild them.

**Must fix**

1. **Totals double, with no error and no flag** (`calc.ts:515-527`, `running`). A `#LOCALE!` cell throws part-way through the walk, after rows are pushed but before `upto` moves, so the next total adds them again. Repro: D1:D60 all `1` except D51 `="12/31/2026"+0`; `=SUM(D1:D60)` gives `#LOCALE!`, then `=SUM(D1:D50)` shows 100, not 50. Fix: record the unknown like `errorRow`, or commit only after the walk.
2. **Memory runs out** (`calc.ts:495-505`, `view`; a regression from the new cache). A cell list is kept per distinct range for the whole recalculation. `=COUNTIF(A$1:A2,A2)` filled down 4,000 rows exhausts a 1,024 MB heap (97 MB with caches off); `MATCH(A2,A$1:A2,0)` at 4,000 rows uses 1,017 MB; a running `SUMIF` at 3,000 rows uses 938 MB.
3. **The formula gate still passes formulas that make Excel refuse the whole file** (`xlsxFormula.ts`: `classify`, `walk`, `savedAs`). Each was confirmed in Excel:
   - 178 Excel macro function names (`EVALUATE`, `ERROR`, `INPUT`, `RUN`, `FOR`, `PRINT`, `TABLE`, `LINKS`, `CALL` and others) count as unknown names and are written as formulas (`:331`).
   - A carriage return inside a formula, such as `SUM(A1,\r\nB1)` (`:97`).
   - Numbers Excel cannot hold: `1E308`, `5E-324`, `1E-400`, `{1E400}` (`:173`, `:227`). Excel's limit is 9.99999999999999E+307.
   - Size: length is checked before `_xlfn.` prefixes are added (`:301`), and Excel's 16,384-byte compiled limit is not checked. `A1+A1+...` at 8,102 characters is refused; 6,002 opens.
   - Sheet prefixes that start with a combining mark or a joiner (`\u200d!A1`).
4. **A wrong number with no flag, downstream of a kept cell.** A kept (`unsupported`) cell is never recalculated, and formulas that read it use the old value unmarked. Repro: a `SUMIFS` cell is kept at 5; change its input from 5 to 100; `=B1*2` still shows 10 with no flag.
   - **Ruling (decision G):** add a derived "may be out of date" mark. A kept cell whose inputs changed gets it, and so does every cell that reads it, transitively. The grid shows it differently from "kept from the file".

**Should fix**

- `calc.ts` (evaluate recursion): `A1+A1+...` of about 2,000 terms throws a raw `RangeError` from `setCell`; a file with one such cell does not open (`too-large`).
- `io.ts:289` (`withoutRecords`): a damaged `.xlsb` still exhausts memory (a changed record length in `sharedStrings.bin`, `sheet1.bin` or `workbook.bin`). The function already walks the records and could refuse impossible lengths. A typed error is not certain: an out-of-memory may take down the tab, not just the worker.
- Still slow (full recalc / per edit, 10,000 rows): `SUMIF(B:B,">="&B1)` 10.0 / 10.2 s; `COUNTIF(A:A,A1&"*")` 9.9 / 10.7 s; `MAX(B$1:Bn)` 2.4 / 2.1 s.
- `csv.ts:169`: CSV writes floating-point noise (`=4.35*100` gives `434.99999999999994`). Round to 15 digits.
- `calc.ts:542-548`: the 1e-13 tolerance hides whole-number differences above about 1e13.
- `src/files/errors.ts:22`: the pattern is `(Image|Sheet)Error`, so the new `ConvertError` text is dropped and the user sees "Could not export this file."
- `io.ts:515`: a CSV with one stray NUL byte is now refused; it used to open.
- `#LOCALE!` is saved as `#VALUE!` in xlsx and ods, and as the text `#LOCALE!` in CSV.
- A kept formula with no stored result shows an empty cell.
- Layout lost on save: `.ods` drops hidden rows (so `SUBTOTAL(109,..)` changes after ods to xlsx); `.xls` drops frozen panes, hidden rows and row heights.
- Nits: the `0 0/00` fraction format is wrong; `oracle.test.ts` `excused()` accepts any code containing `*` or any all-`#` text.

**Tests to add** (deliberate breaks the suite missed): an insert-row inside a range not recalculated (`edit.ts`, `resized`; `MATCH` would keep its old position); a running total that ignores an error in its last row; the tolerance widened a thousand times; a worker's silent death (lock watch off); `MATCH` not taking the last of equal values; unsupported formula text changed on write; plus must-fix 1.

**What the grid must show**

- `unsupported` cells as "kept from the file, not recalculated", and the out-of-date mark from decision G.
- Something for a kept formula with no stored result.
- What `#LOCALE!` means, and that a function the app does not know gives `#NAME?`.
- Before saving a copy, the full truth. Suggested: "This copy keeps values, formulas and number formats. Formulas that use other files, names or tables, or that Excel cannot store, are saved as their values. Styles, charts, pictures, comments and macros are not kept."

**Confirmed fine:** indexes live for one recalculation only (20,764 random edits with undo matched an uncached recalculation); one worker per job, so a late message cannot touch another job; Excel opens every round-trip file without repair; fixtures hold no user names or local paths.

### Word (`src/editors/doc/`, branch `phase6-doc`)

- Built and committed as `5a15f67` on `phase6-doc`. The builder's own checks passed (lint, typecheck, 81 test files and 1,435 tests, build, browser suite one browser at a time). **It has had no code review and no design review yet.**
- A faithful read view drawn by `docx-preview` 0.4.1 (Apache-2.0, 20 kB gzip, lazy). `jszip` is declared directly because `package.ts` reads zip entries with size bounds before the library sees them. `mammoth` and `docx` in `src/convert/` still do import and export.
- **A Word file is hostile input.** Two walls, each tested as if the other had failed:
  1. `contain.ts` and `render.ts` build the page from an allow-list of elements and attributes, never set `href`, strip `@import` and remote `url()` from CSS, and never load external pictures, fonts, templates or linked content.
  2. The page is drawn in a sandboxed `iframe` with its own strict CSP. `holdFrames()` also adds a page-level `frame-src 'none'` policy when the viewer loads, because no sandbox stops a frame navigating itself. That policy then applies to the whole app page for the session; nothing else in the app uses a frame. It could move to `index.html` as one static line.
- **Edit** makes a new note beside the Word file through the registry (`docx` to `md`); the original stays. The sheet says once what is kept and what is not.
- **Doc > New makes a note**, with a toast "Write here, then export as Word." There is one editor in the app; a second Word editor would cost megabytes. The new note lives with notes, not in the Doc list.
- Not shown, with a one-line notice and Share / Save copy: `.doc`, `.odt`, `.rtf`, password-protected, unreadable, too large. The format is decided by content, not by name. Limits: file 100 MB, unpacked XML 16 MB, 48 MB per picture.
- Known limits: no pagination (one sheet per section or page break, so no page indicator, and page-number fields show Word's last saved value); complex real files (tracked changes, charts, equations, floating shapes) are untested; Playwright's WebKit on Windows cannot store a Blob in IndexedDB, so the whole journey was tested in Chrome and Firefox and only the viewer in WebKit.

## Next steps, in order

1. **PDF Mark up and Fill** (`phase5-markup`): finish as described under State at handoff, review, merge. This closes Phase 5.
2. **Spreadsheet engine** (`phase6`): fix must-fix 1 to 3, implement decision G, work through the should-fix list and add the missing tests. The engine has already had its one re-review, so verify these fixes with a narrow check of only the new changes. Then build the grid screen (cell edit, rows and columns, sheets, a formula bar, the `unsupported` and out-of-date marks, the saved-copy notice), review it, merge.
3. **Word viewer** (`phase6-doc`): merge `main` in, run one code review (attack the containment in `contain.ts` and `render.ts` first) and one design review, fix, merge. Decide whether the `frame-src 'none'` policy moves to `index.html`.
4. Phase 7: remaining conversions (for example PDF to DOCX by chaining), accessibility pass, trim the offline download (about 11 MB precache; AVIF WASM is 1.1 MB gzip, Markdown-to-PDF is 788 kB), align `build.target` (Safari 16.4) with the iOS deployment target (15.0), an optional `signal` on `Convert`.
5. Phase 8: icons and splash, a third-party licence notices page (pdf.js, pdf-lib, SheetJS, libavif, libaom, libwebp, cMaps, every dependency), `DESIGN.md` through the `impeccable-documenter` agent, Vercel deploy (ask first), APK from CI, install checks, and the owner's setup checklist.

## Not verified anywhere

- Sync against a real Supabase project, Google sign-in, the keep-alive workflow.
- The Android build and the `browser` job in GitHub Actions (check the Actions tab).
- Real phones (gestures, on-screen keyboard, memory), iOS, the Vercel deploy.
- Spreadsheet files opened in LibreOffice or Google Sheets (only Excel was used).

## Owner setup checklist (to do when testing)

1. Create a free Supabase project. Run `supabase/migrations/0001_init.sql`. Follow [`supabase/README.md`](supabase/README.md) for email-code and Google sign-in.
2. Copy `.env.example` to `.env` and fill in `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.
3. Add GitHub secrets `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` for the keep-alive workflow.
4. Deploy `dist/` on Vercel (static) and set the same two `VITE_` variables there.
5. The app ID `com.tanimmishkat.notepad` and the name "Notepad" in `capacitor.config.ts` are placeholders; the ID is permanent once published to a store.

## Small things left on purpose

- `.impeccable/surfaces/src-app-home-tsx.md` fails `prettier --check`; `pnpm format` would rewrite it. Add `.impeccable` to `.prettierignore` or leave the file alone.
- `CLAUDE.md` lists the commands but not `pnpm test:browser`.
