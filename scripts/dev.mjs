#!/usr/bin/env node
/**
 * 统一 dev 启动器（替代 turbo run dev）。
 *
 * 背景：Windows 下 turbo -> pnpm.CMD -> cmd.exe -> node 的多层包装会在 Ctrl+C 时
 * 断开信号传递，导致 vite / vitepress / tsup watch 等子进程残留并占用端口。
 *
 * 方案：由本脚本直接以 node 拉起各 dev 进程（不再经过 cmd 包装），收到 SIGINT/SIGTERM
 * 或自身退出时按进程树强杀全部子进程：Windows 用 `taskkill /PID <pid> /T /F`，
 * POSIX 用进程组信号（子进程以 detached 启动、自成组长，负 pid 一次杀整组）。
 *
 * 用法：
 *   node scripts/dev.mjs            # 启动全部服务（slides 除外，见 DEFAULT_TASKS）
 *   node scripts/dev.mjs play       # 只启动指定服务
 *                                   #（excel-exporter / play / docs / preview-docs / slides）
 */
import { spawn, execSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import process from "node:process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TASKS = {
  "excel-exporter": {
    cwd: "packages/excel-exporter",
    binPkg: "tsup",
    binName: "tsup",
    args: ["--watch"],
    color: "\x1b[36m", // cyan
  },
  play: {
    cwd: "apps/play",
    binPkg: "vite",
    binName: "vite",
    args: [],
    color: "\x1b[32m", // green
  },
  docs: {
    cwd: "apps/docs",
    binPkg: "vitepress",
    binName: "vitepress",
    args: ["dev", "--port", "5174"],
    color: "\x1b[35m", // magenta
  },
  // Serves the built docs site (vitepress preview). Routed through this
  // launcher for the same reason as dev: preview is also a long-lived
  // server, and spawning it via `pnpm --filter` leaves the child behind on
  // Ctrl+C on Windows (the exact hazard the usage note above describes).
  // Requires a prior `pnpm build:docs` — preview serves .vitepress/dist.
  "preview-docs": {
    cwd: "apps/docs",
    binPkg: "vitepress",
    binName: "vitepress",
    args: ["preview", "--port", "4174"],
    color: "\x1b[33m", // yellow
  },
  // Slidev 分享稿 dev 服务（默认端口 3030）。仅按需单独启动（pnpm dev:slides），
  // 不进默认集合：分享稿不是日常开发的常驻服务，保持 pnpm dev 的既有 4 项契约。
  slides: {
    cwd: "apps/slides",
    binPkg: "@slidev/cli",
    binName: "slidev",
    args: [],
    color: "\x1b[34m", // blue
  },
};

// 不带参数时启动的默认服务集合；slides 需显式 `node scripts/dev.mjs slides`。
const DEFAULT_TASKS = ["excel-exporter", "play", "docs", "preview-docs"];

/** 从指定工作区的依赖里解析 bin 的 JS 入口文件，避免经过 .CMD 包装 */
function resolveBin(cwd, binPkg, binName) {
  const require2 = createRequire(path.join(root, cwd, "package.json"));
  const pkgJsonPath = require2.resolve(`${binPkg}/package.json`);
  const binField = JSON.parse(readFileSync(pkgJsonPath, "utf8")).bin;
  const rel = typeof binField === "string" ? binField : binField[binName];
  if (!rel) throw new Error(`在 ${binPkg} 中找不到 bin "${binName}"`);
  return path.join(path.dirname(pkgJsonPath), rel);
}

const children = new Set();
let shuttingDown = false;

/** 按进程树终止（Windows 用 taskkill /T，确保孙进程如 esbuild 一并退出） */
function killTree(pid) {
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" });
    } else {
      // 子进程以 detached: true 启动、自成进程组组长（见 spawnTask），孙进程
      // 默认同组；负 pid 一次信号杀整组，与 Windows 的 taskkill /T 对齐。
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          /* 已退出 */
        }
      }
    }
  } catch {
    /* 进程已不存在 */
  }
}

function killAll() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) killTree(child.pid);
  children.clear();
}

function shutdown(code = 0) {
  killAll();
  // 给 taskkill 一点完成时间再退出
  setTimeout(() => process.exit(code), 300).unref();
  process.exitCode = code;
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("exit", () => killAll());

/** 行缓冲 + 带颜色前缀的日志输出 */
function pipeWithPrefix(child, tag, color) {
  const reset = "\x1b[0m";
  const prefix = `${color}[${tag}]${reset} `;
  // 每个 stream 一份待拼接的半行：chunk 边界可能落在行中间，逐 chunk 直接
  // 加前缀会把一行拆成多个带前缀的"行"；攒到下一个 \n 再整体输出。\r 刷新式
  // 输出（进度条等）在两个 \n 之间原样透传，由终端自行刷新。
  const pending = new Map();
  const write = (stream, chunk) => {
    const text = (pending.get(stream) ?? "") + chunk.toString();
    const lines = text.split("\n");
    pending.set(stream, lines.pop() ?? "");
    for (const line of lines) stream.write(line ? prefix + line + "\n" : "\n");
  };
  child.stdout.on("data", (c) => write(process.stdout, c));
  child.stderr.on("data", (c) => write(process.stderr, c));
  // 子进程退出时 flush 末尾不带换行的残行，避免丢最后一行日志。
  child.on("exit", () => {
    for (const [stream, rest] of pending) {
      if (rest) stream.write(prefix + rest + "\n");
      pending.set(stream, "");
    }
  });
}

function spawnTask(key) {
  const task = TASKS[key];
  const bin = resolveBin(task.cwd, task.binPkg, task.binName);
  const child = spawn(process.execPath, [bin, ...task.args], {
    cwd: path.join(root, task.cwd),
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "1" },
    // POSIX 下让子进程自成进程组（组长 = 自身 pid），killTree 才能用 -pid
    // 一次杀掉整组（覆盖孙进程，如 esbuild 服务进程）；Windows 的 detached
    // 语义不同（新开控制台），必须保持关闭。
    detached: process.platform !== "win32",
  });
  children.add(child);
  pipeWithPrefix(child, key, task.color);

  child.on("error", (err) => {
    console.error(`[${key}] 启动失败: ${err.message}`);
    shutdown(1);
  });
  child.on("exit", (code) => {
    children.delete(child);
    if (shuttingDown) return;
    if (code === 0 || code === null) {
      console.log(`[${key}] 已退出`);
      // 正常退出且无剩余服务才立即退：exit(0) 必须收窄在正常分支里——
      // 异常分支的 shutdown(code) 已在 killAll 里 children.clear()，
      // 若此处无条件执行会恒成立，用退出码 0 覆盖 process.exitCode = code，
      // 外层脚本按码判断 pnpm dev 成败时失败被掩盖。
      if (children.size === 0) process.exit(0);
    } else {
      console.error(`[${key}] 异常退出 (code ${code})，正在停止全部服务…`);
      shutdown(code);
    }
  });
  return child;
}

async function main() {
  const selected = process.argv.slice(2);
  const invalid = selected.filter((k) => !(k in TASKS));
  if (invalid.length) {
    console.error(
      `未知服务: ${invalid.join(", ")}。可用: ${Object.keys(TASKS).join(" / ")}`,
    );
    process.exit(1);
  }
  const keys = selected.length ? selected : DEFAULT_TASKS;

  // 等价的 turbo dev `dependsOn: ["^build"]`：先构建依赖（turbo 有缓存，很快）
  console.log("\x1b[90m[build]\x1b[0m 先执行依赖构建 turbo run build …");
  const turboBin = resolveBin(".", "turbo", "turbo");
  await new Promise((resolve, reject) => {
    const build = spawn(process.execPath, [turboBin, "run", "build"], {
      cwd: root,
      stdio: "inherit",
    });
    // 构建阶段的 Ctrl+C 也走本脚本的进程树强杀（头注释的承诺）：构建子
    // 进程加入清理集合，正常结束后移出（对已退出 pid 调 kill 也无害，
    // 但保持集合只含活进程更清晰）。
    children.add(build);
    build.on("exit", (code) => {
      children.delete(build);
      code === 0 ? resolve() : reject(new Error(`构建失败 (code ${code})`));
    });
    build.on("error", reject);
  }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
  console.log(
    "\x1b[90m[build]\x1b[0m 构建完成，启动 dev 服务（Ctrl+C 停止全部）…\n",
  );

  for (const key of keys) spawnTask(key);
}

// resolveBin 在 main() 内同步抛错（未 install / bin 缺失时 require2.resolve
// 抛 ENOENT）——没有这层 catch 会以 unhandled rejection 裸栈崩溃，而不是
// 脚本其余路径那样的友好中文提示。
main().catch((err) => {
  console.error(`[dev] 启动失败: ${err.message}`);
  console.error("若提示找不到模块，请先在仓库根目录执行 pnpm install。");
  process.exit(1);
});
