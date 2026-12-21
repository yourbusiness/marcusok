# @marcusok/slides

Slidev deck for the excel-exporter tech share. Published to GitHub Pages under
`/marcusok/slides/` (same Pages site as the docs app, deployed by
`.github/workflows/deploy.yml`).

## Commands

```bash
pnpm dev:slides          # Slidev dev server (via scripts/dev.mjs launcher)
pnpm --filter @marcusok/slides build:deck   # build to apps/slides/dist
```

The deck lives outside the turbo graph on purpose: the build script is named
`build:deck` (not `build`) so root `pnpm build`, the pre-push hook and the
`dev.mjs` pre-build are unaffected. CI builds it directly in deploy.yml.

## Publishing

- `build:deck` bakes `--base /marcusok/slides/` and `--without-notes` (speaker
  notes are stripped from the public SPA).
- Headmatter sets `routerMode: hash`: GitHub Pages honors only the site-root
  `404.html`, so hash routing is what makes deep-slide links like
  `/marcusok/slides/#/12` work without a SPA fallback.
- deploy.yml builds the deck and copies `apps/slides/dist/` into the VitePress
  output as `dist/slides/` before uploading the Pages artifact. Trigger paths
  include `apps/slides/**`.

## Deck editing notes

- Slides are separated by `---`; a `key: value` block right after a separator
  is per-slide frontmatter (`layout: cover / section / end` are built-ins).
- Dev server keys: `←` / `→` navigate, `o` opens the slide overview.
- Keep `routerMode: hash` in the headmatter — it is what makes deep-slide
  links work on GitHub Pages (see Publishing).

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
pnpm --filter @marcusok/slides exec slidev export --format pdf
pnpm --filter @marcusok/slides exec slidev export --format pptx-editable
```

If the Chromium download is blocked on your network, point Playwright at a
system Chrome/Edge executable instead.
