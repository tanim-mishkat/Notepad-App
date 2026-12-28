---
version: 1
slug: "src-app-home-tsx"
primary_target: "src/app/Home.tsx"
related_targets: ["src/app/App.tsx"]
---

# App shell, Home launcher and Files

**Scope:** app shell (navigation, theme), Home launcher, kind workspaces, Files browser, shared UI primitives. Editors inherit this brief.
**Mode:** Operate.
**Audience / job:** the owner, phone in one hand, starting a note or a file job in one or two taps, often offline.
**Constraints:** true black dark theme by default, light theme available, system fonts (no font download), icons from `lucide-react`, minimal copy.
**Open decisions:** app name and icon are placeholders.

## Direction contract

**THESIS:** A black, quiet tool where colour means exactly one thing: the kind of file. It refuses the category default of a branded accent colour and a grid of look-alike cards.

**OWN-WORLD:** Pure black ground (white in light theme), neutral grey steps for surfaces and hairlines, no shadows in dark. The app itself has no accent: primary actions are inverse fills (white on black, black on white). Five kind colours are the only hues — Note amber, PDF vermilion, Doc blue, Sheet green, Image violet — shown as a tinted rounded-square glyph wherever a file appears (solid on the five launcher rows), and becoming the accent (caret, selection, primary action, focus ring) while inside that kind. Red is not a sixth hue: it is reserved for the confirm button of an irreversible action and for inline error text. System sans, fixed scale, one-word labels, hairline-divided rows instead of cards.

**STORY:** The owner opens the app, recognises five kinds by colour before reading, taps one, and is working. Recent files sit right below for resuming. Nothing asks for an account.

**FIRST VIEWPORT:** Phone, 390 wide. Top bar: search field and a sync dot. Then five full-width kind rows, 64 px each, glyph left, one-word label, quiet count right. Below: recent files as 56 px rows. Bottom: icon-only tab bar (Home, Files, Settings) in the thumb zone; a round inverse "+" above it creates a note instantly, everywhere it appears. At 768 px and wider the tab bar becomes a left icon rail and content is capped at a readable width.

**FORM:** seed: none (pinned) — "minimalistic, black background", "no unnecessary text", "The UI should be simple", "by default it should be dark mode", "when I am entering, I should be able to choose whether I am going to work with PDF, with docx, with image, or it should be simple note taker".

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
