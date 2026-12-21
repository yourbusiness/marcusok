// 构建 decks/ 下的每一份分享稿到 dist/<deck>/，并在 dist/ 生成导航页。
// 每份稿独立构建：Slidev 以入口文件所在目录为 userRoot，decks/ 下所有稿
// 共享同一份 styles/ 与 global-bottom.vue 设计系统（新稿直接放 decks/*.md）。
// base 必须带 deck slug：GitHub Pages 项目子目录没有 SPA fallback，深链依赖
// 各稿 headmatter 的 routerMode: hash。
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const decksDir = path.join(root, "decks");
const distDir = path.join(root, "dist");
const BASE = "/marcusok/slides/";

function resolveSlidevBin() {
  const require = createRequire(path.join(root, "package.json"));
  const pkgPath = require.resolve("@slidev/cli/package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.slidev;
  if (!rel) throw new Error('在 @slidev/cli 中找不到 bin "slidev"');
  return path.join(path.dirname(pkgPath), rel);
}

// decks/ 下还存放讲稿配套的讲解文档（如 explain.md），它们不是 Slidev 入口，
// 必须排除，否则会被当作 deck 构建并出现在导航页。
const NON_DECK_FILES = new Set(["explain.md"]);
const deckFiles = (await readdir(decksDir))
  .filter((name) => name.endsWith(".md") && !NON_DECK_FILES.has(name))
  .sort();
if (deckFiles.length === 0) {
  console.error("[slides] decks/ 下没有找到任何分享稿（*.md）");
  process.exit(1);
}

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

const slidevBin = resolveSlidevBin();
const decks = [];
for (const file of deckFiles) {
  const slug = path.basename(file, ".md");
  const entry = path.relative(root, path.join(decksDir, file));
  const out = path.join(distDir, slug);
  console.log(`[slides] building ${entry} -> dist/${slug}/`);
  const res = spawnSync(
    process.execPath,
    [
      slidevBin,
      "build",
      entry,
      "--out",
      out,
      "--base",
      `${BASE}${slug}/`,
      "--without-notes",
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (res.status !== 0) process.exit(res.status ?? 1);

  const raw = await readFile(path.join(decksDir, file), "utf8");
  const title =
    raw
      .match(/^title:\s*(.+)$/m)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "") || slug;
  decks.push({ slug, title });
}

const cards = decks
  .map(
    ({ slug, title }) =>
      `      <li><a href="./${encodeURIComponent(slug)}/"><strong>${title}</strong><span>${slug}</span></a></li>`,
  )
  .join("\n");

await writeFile(
  path.join(distDir, "index.html"),
  `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>marcusok · 技术分享</title>
<style>
  :root { color-scheme: dark; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #05070f radial-gradient(60% 55% at 25% 30%, rgba(67, 56, 202, 0.35), transparent),
      radial-gradient(50% 45% at 80% 70%, rgba(34, 211, 238, 0.18), transparent);
    color: #e2e8f0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  main { width: min(720px, 88vw); }
  .kicker {
    display: inline-block; margin: 0 0 12px; padding: 3px 14px; border-radius: 999px;
    font-size: 12px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase;
    color: #a5b4fc; background: rgba(129, 140, 248, 0.1);
    border: 1px solid rgba(129, 140, 248, 0.3);
  }
  h1 { margin: 0 0 24px; font-size: 40px; letter-spacing: -0.02em; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  a {
    display: flex; justify-content: space-between; align-items: baseline; gap: 16px;
    padding: 16px 20px; border-radius: 14px; text-decoration: none; color: inherit;
    background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.09);
    transition: border-color 0.2s, background 0.2s;
  }
  a:hover { border-color: rgba(129, 140, 248, 0.55); background: rgba(129, 140, 248, 0.1); }
  strong { font-size: 18px; }
  span { font-size: 12px; color: #94a3b8; font-family: ui-monospace, Consolas, monospace; }
</style>
</head>
<body>
  <main>
    <p class="kicker">marcusok · 技术分享</p>
    <h1>分享稿</h1>
    <ul>
${cards}
    </ul>
  </main>
</body>
</html>
`,
);

console.log(
  `[slides] built ${decks.length} deck(s): ${decks.map((d) => d.slug).join(", ")}`,
);
