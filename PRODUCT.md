# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

React + TypeScript + Vite, shipped as a PWA and wrapped with Capacitor for Android and iOS (owner chose "Web core + Capacitor"). Dexie (IndexedDB) for local data, Supabase for optional sync, Vercel for the website.

## Users

The owner, for personal use, on an Android phone first, also iPhone (installed web app) and desktop browser. Used in short sessions at any hour: jot a note, open or fix up a document, convert or shrink a file, share it. Whether the app is later offered to the public is undecided.

## Product Purpose

One app that replaces a notes app plus a pile of single-purpose file tools. Notes, PDFs, Word documents, spreadsheets and images can be viewed, edited, converted, resized, compressed, organised in folders, imported and exported. Success: any of those jobs starts in one or two taps and works with no internet.

## Positioning

Everything runs on the device. Files are never uploaded to be processed; the cloud is only an optional backup that syncs by itself when online.

## Operating Context

- Entry flow fixed by the owner: on opening, choose what to work with — Note, PDF, Doc, Sheet or Image.
- Files arrive from the phone's storage, share sheet and downloads; results leave through save or share.
- Offline is normal, not an error state.

## Capabilities and Constraints

- Five file kinds: note (Markdown), pdf, doc (DOCX), sheet (XLSX / XLS / CSV / ODS), image. Plus folders and generic files.
- Sign-in is optional and only enables sync (Google or email code). No account wall.
- PDF editing means annotation, page operations and form filling, not rewriting existing text.
- Imported DOCX / XLSX are never overwritten; edits save as a copy.
- Word files are shown faithfully but not edited in place: Edit makes a note from the document, and a new "doc" is a note that exports as Word. The app has one text editor.
- Spreadsheets keep values, formulas and number formats. What a saved copy cannot keep (styles, charts, formulas that use other files, names or tables) is said in one line before saving; a value the app could not recalculate is marked, never shown as if correct.
- Encrypted PDFs can be viewed with their password but are never rewritten; damaged files are view only.
- Free hosting and free database tiers only.
- Fast and light: heavy tools load on demand.
- App name "Notepad" and app ID `com.tanimmishkat.notepad` are placeholders (undecided).

## Brand Commitments

Owner's words, binding: "minimalistic, black background"; "no unnecessary text"; "The UI should be simple"; "no friction"; "there should be dark mode and light mode, and by default it should be dark mode".

## Evidence on Hand

No logo, brand assets, screenshots or user data exist yet. Do not invent testimonials, usage numbers or pricing.

## Product Principles

1. The device is the source of truth; the cloud is a mirror.
2. One or two taps to start any job.
3. Never lose or silently change a user's file.
4. Say only what is needed; let icons and colour carry the rest.
5. Every tool must earn its weight in load time.

## Accessibility & Inclusion

No formal standard set. Baseline: WCAG AA contrast, 44 px touch targets, visible keyboard focus, reduced-motion respected, icon-only controls carry accessible names.
