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
 *   node scripts/dev.mjs            # 启动全部 5 项服务（见 DEFAULT_TASKS）
 *   node scripts/dev.mjs play       # 只启动指定服务
 *                                   #（excel-exporter / play / docs / preview-docs / slides）
 *   DEV_OPEN=0 node scripts/dev.mjs # 服务就绪后不自动打开浏览器
 */
import { spawn, execSync } from "node:child_process";
import net from "node:net";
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
    url: "http://localhost:5173", // 配了 url 的服务就绪后会自动在浏览器打开（见 openReadyUrls）
  },
  docs: {
    cwd: "apps/docs",
    binPkg: "vitepress",
    binName: "vitepress",
    args: ["dev", "--port", "5174"],
    color: "\x1b[35m", // magenta
    url: "http://localhost:5174",
  },
  // Serves the built docs site (vitepress preview). Routed through this
  // launcher for the same reason as dev: preview is also a long-lived
  // server, and spawning it via `pnpm --filter` leaves the child behind on
  // Ctrl+C on Windows (the exact hazard the usage note above describes).
  // Requires a prior `pnpm build:docs` — preview serves .vitepress/dist.
  // 有意不配 url：它是构建产物的预览，与 docs dev 内容重复，不参与自动打开。
  "preview-docs": {
    cwd: "apps/docs",
    binPkg: "vitepress",
    binName: "vitepress",
    args: ["preview", "--port", "4174"],
    color: "\x1b[33m", // yellow
  },
  // Slidev 分享稿 dev 服务。已并入默认集合（仍可单独 pnpm dev:slides 起单项），
  // 端口固定 5175：顺延在 docs(5174)/preview-docs(4174) 之后，避开 Slidev 默认的 3030。
  // 默认打开第一份分享稿（decks/ 下新增其他包分享稿时改这里的入口路径）。
  slides: {
    cwd: "apps/slides",
    binPkg: "@slidev/cli",
    binName: "slidev",
    args: ["decks/excel-exporter.md", "--port", "5175"],
    color: "\x1b[34m", // blue
    url: "http://localhost:5175",
  },
};

// 不带参数时启动的默认服务集合（5 项）。
const DEFAULT_TASKS = [
  "excel-exporter",
  "play",
  "docs",
  "preview-docs",
  "slides",
];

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

// —— 服务就绪后自动在浏览器打开（DEV_OPEN=0 关闭）——

// 单个服务从开始等待到放弃的上限；超时只跳过打开并记日志，不影响服务继续运行
const URL_OPEN_TIMEOUT_MS = 90_000;

/** 探测服务端口能否建立 TCP 连接。比解析子进程 stdout 的"就绪"标志可靠：
 * 各工具输出格式不一且混有 ANSI 色码（vitepress 的 Local: 行会被色码切断）。 */
function isPortOpen(url) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    // host 取 localhost：vite 系在 macOS 常绑 ::1，其他环境常见 127.0.0.1；
    // Node ≥20 的 net 默认 autoSelectFamily（Happy Eyeballs）会自动尝试两种地址族
    const socket = net.connect({ host: hostname, port: Number(port) });
    const finish = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

/** 用系统默认浏览器打开 URL（macOS open / Windows cmd start / Linux xdg-open） */
function openBrowser(url) {
  const cmd =
    process.platform === "win32"
      ? "cmd"
      : process.platform === "darwin"
        ? "open"
        : "xdg-open";
  // Windows 的 start 把第一个带引号参数当窗口标题，需补一个空标题占位
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore" })
    .on("spawn", () => {
      console.log(`[open] 已打开 ${url}`);
    })
    .on("error", (err) => {
      console.error(`[open] 打开浏览器失败: ${err.message}`);
    });
}

async function openReadyUrls(keys) {
  // 顺序等待 + 顺序打开：严格按 keys 的既定顺序（5173 → 5174 → 5175），
  // 即使后面的服务先就绪也不插队
  for (const key of keys) {
    const url = TASKS[key].url;
    if (!url) continue;
    const deadline = Date.now() + URL_OPEN_TIMEOUT_MS;
    let opened = false;
    while (!shuttingDown && Date.now() < deadline) {
      if (await isPortOpen(url)) {
        openBrowser(url);
        opened = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!opened && !shuttingDown) {
      console.error(`[open] ${url} 超时未就绪，跳过自动打开`);
    }
  }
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
  // 服务拉起后按顺序等就绪并自动打开浏览器。不 await：打开动作与服务生命
  // 周期无关，也不应阻塞启动器对子进程事件的响应；DEV_OPEN=0 时跳过。
  if (process.env.DEV_OPEN !== "0") void openReadyUrls(keys);
}

// resolveBin 在 main() 内同步抛错（未 install / bin 缺失时 require2.resolve
// 抛 ENOENT）——没有这层 catch 会以 unhandled rejection 裸栈崩溃，而不是
// 脚本其余路径那样的友好中文提示。
main().catch((err) => {
  console.error(`[dev] 启动失败: ${err.message}`);
  console.error("若提示找不到模块，请先在仓库根目录执行 pnpm install。");
  process.exit(1);
});
