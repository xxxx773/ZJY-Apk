/**
 * 图标审查：把生成的 PNG 解回来打成 ASCII，肉眼核对形状 + 校验圆角。
 * 和 audit-icons.mjs 一个思路 —— 生成的图形必须能被检查，不能盲发。
 *
 * 用法：node scripts/audit-app-icon.mjs [文件路径] [格数]
 *
 * 硬性检查（不通过就退出码 1）：
 *   · ic_launcher.png    四角必须透明（圆角切干净了），中心必须不透明
 *   · ic_launcher_round  四角 + 四边中点外侧必须透明，中心不透明
 *   · ic_launcher_foreground 四角透明，内容在安全区内
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from './png.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2] || path.join(ROOT, 'mobile/icons/res/mipmap-xxxhdpi/ic_launcher.png');
const N = Number(process.argv[3] || 32);

const { w, h, px } = decodePng(fs.readFileSync(target));
const at = (x, y) => {
  const i = (y * w + x) * 4;
  return { r: px[i], g: px[i + 1], b: px[i + 2], a: px[i + 3] / 255 };
};

const rel = path.relative(ROOT, target);
const isRound = /ic_launcher_round\.png$/.test(target);
const isForeground = /ic_launcher_foreground\.png$/.test(target);

console.log(`\n文件: ${rel}  ${w}×${h}\n`);
let art = '';
for (let gy = 0; gy < N; gy++) {
  let line = '';
  for (let gx = 0; gx < N; gx++) {
    const p = at(Math.floor(((gx + 0.5) / N) * w), Math.floor(((gy + 0.5) / N) * h));
    const lum = (p.r * 0.299 + p.g * 0.587 + p.b * 0.114) * p.a;
    if (p.a < 0.5) line += ' ';
    else if (lum > 200) line += '#';
    else if (lum > 90) line += '+';
    else line += '.';
  }
  art += line + '\n';
}
console.log(art);
console.log('图例: # 亮    + 中    . 暗    空格 透明\n');

/* ------------------------------------------------------------ 硬性检查 */
let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? '\u001b[32m✓\u001b[0m' : '\u001b[31m✗\u001b[0m'} ${name}${extra ? ` — ${extra}` : ''}`);
  ok ? pass++ : fail++;
};

const corner = (name, o) => {
  const xs = [o, w - 1 - o];
  const ys = [o, h - 1 - o];
  let maxA = 0;
  for (const x of xs) for (const y of ys) maxA = Math.max(maxA, at(x, y).a);
  check(`${name} 角是透明的`, maxA < 0.02, `最大不透明度 ${maxA.toFixed(3)}`);
};

// 角上取到 2% 的位置，避开抗锯齿边缘那一两个像素
const off = Math.max(1, Math.round(Math.min(w, h) * 0.02));
corner('四', off);

const centerA = at(Math.floor(w / 2), Math.floor(h / 2)).a;
check('中心是不透明的', centerA > 0.98, `不透明度 ${centerA.toFixed(3)}`);

if (isRound) {
  const mid = Math.floor(w / 2);
  const edgeA = Math.max(at(mid, 0).a, at(mid, h - 1).a, at(0, mid).a, at(w - 1, mid).a);
  check('正圆版：四边中点外侧也是透明的', edgeA < 0.02, `最大不透明度 ${edgeA.toFixed(3)}`);
}

if (isForeground) {
  // 前景层内容必须收在安全区（Android 自适应图标只保证中心 66% 可见）
  const box = Math.round(w * 0.66);
  const off2 = Math.round((w - box) / 2);
  let leak = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= off2 && x < w - off2 && y >= off2 && y < h - off2) continue;
      if (at(x, y).a > 0.05) leak++;
    }
  }
  check('前景内容都在中心 66% 安全区内', leak === 0, `安全区外 ${leak} 个不透明像素`);
}

// 圆角半径量一下：沿对角线找第一个不透明像素
let diagInk = 0;
for (let d = 0; d < Math.min(w, h); d++) {
  if (at(d, d).a > 0.5) { diagInk = d; break; }
}
const ratio = diagInk / Math.min(w, h);
check(
  '圆角大小合理（对角线入墨 3%~22%）',
  isRound || (ratio > 0.03 && ratio < 0.22),
  `对角入墨 ${(ratio * 100).toFixed(1)}%`,
);

console.log(`\n  ${pass} 项通过 / ${fail} 项失败\n`);
process.exit(fail ? 1 : 0);
