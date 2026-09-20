/**
 * 把 web/ 同步到 mobile/www/ —— Capacitor 打包时会把这个目录整个塞进 App。
 * 会先跑 build-core，保证本机模式用的引擎是最新的。
 * 用法：npm run sync:web
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'web');
const dest = path.join(root, 'mobile', 'www');

// 先生成 web/core/（浏览器版引擎），否则 App 里的本机模式会缺少引擎代码
execFileSync(process.execPath, [path.join(root, 'scripts', 'build-core.mjs')], { stdio: 'inherit' });

fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });

let count = 0;
function copyDir(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, entry.name);
    const d = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(d, { recursive: true });
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
      count++;
    }
  }
}
copyDir(src, dest);

console.log(`[sync-web] 已复制 ${count} 个文件 → mobile/www/`);
