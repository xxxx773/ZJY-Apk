/**
 * 把 engine/ 里的**同构核心**拷进 web/core/，供 App 的 WebView 直接加载。
 *
 * 为什么不打包：核心文件之间全用相对路径互相引用，保持目录结构原样拷贝就能零改写直接跑，
 * 也不需要引入 bundler。单一事实来源是 engine/ —— web/core/ 是**生成物**，不要手改。
 *
 * 用法：node scripts/build-core.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(root, 'engine');
const DEST = path.join(root, 'web', 'core');

/** 需要进 App 的文件（相对 engine/）。 */
const FILES = [
  'bus.mjs',
  'http.mjs',
  'queue.mjs',
  'store.mjs',
  'runtime/env.mjs',
  'runtime/hash.mjs',
  'runtime/aes.mjs',
  'platforms/base.mjs',
  'platforms/index.mjs',
  'platforms/icve.mjs',
  'tasks/brush.mjs',
];

const BANNER = `// ⚠️ 本文件由 scripts/build-core.mjs 自动生成，请勿直接修改。
// 源文件在 engine/ 下；改完源文件后重跑：node scripts/build-core.mjs
`;

fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });

let count = 0;
const missing = [];
for (const rel of FILES) {
  const from = path.join(SRC, rel);
  const to = path.join(DEST, rel);
  if (!fs.existsSync(from)) {
    missing.push(rel);
    continue;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, BANNER + fs.readFileSync(from, 'utf8'), 'utf8');
  count++;
}

fs.writeFileSync(
  path.join(DEST, 'index.mjs'),
  `${BANNER}
export { bus } from './bus.mjs';
export { TaskQueue } from './queue.mjs';
export { Store, createStore, EMPTY_DB } from './store.mjs';
export { HttpClient, CookieJar, RateLimiter, HttpError } from './http.mjs';
export { createAdapter, listPlatforms, getAdapterClass } from './platforms/index.mjs';
export { IcveAdapter, DOMAIN_SPECS, PROGRESS_KIND } from './platforms/icve.mjs';
export { brushCourse, brushCourses, DEFAULT_BRUSH_OPTIONS } from './tasks/brush.mjs';
export * from './runtime/env.mjs';
export * from './runtime/hash.mjs';
`,
  'utf8',
);

// 自检：生成物里不允许有任何 node: 静态依赖
const offenders = [];
const scan = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) scan(p);
    else if (e.name.endsWith('.mjs')) {
      for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
        if (/^\s*(import|export)[^;]*from\s+['"]node:/.test(line)) offenders.push(`${path.relative(DEST, p)} → ${line.trim()}`);
      }
    }
  }
};
scan(DEST);

console.log(`[build-core] 已复制 ${count + 1} 个文件 → web/core/`);
if (missing.length) {
  console.error(`[build-core] ✗ 缺少源文件：${missing.join(', ')}`);
  process.exit(1);
}
if (offenders.length) {
  console.error('[build-core] ✗ 生成物里存在 node:* 依赖，App 里会加载失败：');
  for (const o of offenders) console.error(`   ${o}`);
  process.exit(1);
}
console.log('[build-core] ✓ 无 node:* 静态依赖');
