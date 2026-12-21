# @marcusok/slides

Slidev decks for marcusok tech shares. Published to GitHub Pages under
`/marcusok/slides/` (same Pages site as the docs app, deployed by
`.github/workflows/deploy.yml`).

## Layout

```text
apps/slides/
├── decks/
│   ├── excel-exporter.md     # one deck per package / talk
│   ├── explain.md            # speaker guide (excluded from deck builds)
│   ├── <next-deck>.md        # drop a new .md here to add a talk
│   ├── styles/index.css      # shared design system (auto-loaded by Slidev)
│   └── global-bottom.vue     # shared aurora background layer
└── scripts/build-decks.mjs   # builds every deck in decks/ + landing page
```

Slidev resolves `styles/`, `global-bottom.vue` etc. relative to the entry
file's directory, so all decks live directly in `decks/` and share one design
system. Add a new talk by creating `decks/<name>.md` with its own headmatter
(`title`, `routerMode: hash`, ...); the build script picks it up automatically.
Non-deck companion docs such as `explain.md` are listed in `NON_DECK_FILES` in
`scripts/build-decks.mjs` and skipped.

## Commands

```bash
pnpm dev:slides                              # Slidev dev server for decks/excel-exporter.md
pnpm --filter @marcusok/slides dev -- decks/<name>.md
pnpm --filter @marcusok/slides build:deck    # build all decks to apps/slides/dist
```

The deck lives outside the turbo graph on purpose: the build script is named
`build:deck` (not `build`) so root `pnpm build`, the pre-push hook and the
`dev.mjs` pre-build are unaffected. CI builds it directly in deploy.yml.

## Publishing

`build:deck` runs `scripts/build-decks.mjs`:

- builds each `decks/<slug>.md` into `dist/<slug>/` with
  `--base /marcusok/slides/<slug>/` and `--without-notes` (speaker notes are
  stripped from the public SPA);
- writes a landing page at `dist/index.html` linking every deck
  (`/marcusok/slides/` → `/marcusok/slides/<slug>/`).

Each deck's headmatter sets `routerMode: hash`: GitHub Pages honors only the
site-root `404.html`, so hash routing is what makes deep-slide links like
`/marcusok/slides/excel-exporter/#/12` work without a SPA fallback.

deploy.yml builds the decks and copies `apps/slides/dist/` into the VitePress
output as `dist/slides/` before uploading the Pages artifact. Trigger paths
include `apps/slides/**`.

## Deck editing notes

- Slides are separated by `---`; a `key: value` block right after a separator
  is per-slide frontmatter (`layout: cover / section / end` are built-ins).
- Per-slide frontmatter must sit directly between the `---` delimiters with no
  blank line — otherwise it parses as body text and produces ghost empty slides.
- Dev server keys: `←` / `→` navigate, `o` opens the slide overview.
- Keep `routerMode: hash` in each deck's headmatter — it is what makes
  deep-slide links work on GitHub Pages.

## Editing with AI

- Official Slidev skill for AI coding agents:
  `npx skills add slidevjs/slidev` (installs to `.claude/skills/` for Claude
  Code). This machine keeps it at user level `~/.claude/skills/slidev/` — the
  repo `.gitignore` excludes `.claude` by design.
- LLM-friendly docs: https://sli.dev/llms.txt and `/llms-full.txt`.
- VS Code: the `antfu.slidev-vscode` extension is recommended via the repo-root
  `.vscode/extensions.json`; it adds slide preview, syntax highlighting and
  language-model tools for AI agents.

## Exporting (PDF / PPTX)

`slidev export` needs `playwright-chromium` (an optional peer, not installed
here to keep installs light and offline-safe):

```bash
# add the dep first; its postinstall downloads Chromium (~120 MB)
pnpm --filter @marcusok/slides add -D playwright-chromium
pnpm --filter @marcusok/slides exec slidev export decks/excel-exporter.md --format pdf
pnpm --filter @marcusok/slides exec slidev export decks/excel-exporter.md --format pptx-editable
```

If the Chromium download is blocked on your network, point Playwright at a
system Chrome/Edge executable instead.
