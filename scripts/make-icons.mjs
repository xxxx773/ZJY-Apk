/**
 * 生成 App 图标（纯 JS 写 PNG，不引入任何图形库、不下载任何素材）。
 *
 * 素材来源两选一：
 *   1) 设计稿图片：`assets/app-icon.png`，或 `dist/*.png` 里最新的一张
 *      —— 自动**切圆角**（安卓原生图标是方的，这里把四角做成透明圆角/正圆）
 *   2) 没有素材时退回手绘的「双箭头」图形
 *
 * 输出到 mobile/icons/，再由 prepare-mobile.mjs 拷进安卓工程。
 * 用法：node scripts/make-icons.mjs [图片路径]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, decodePng, resizeRgba } from './png.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'mobile', 'icons');

const BG = [0x0b, 0x0b, 0x0b];       // 兜底底色，和 App 主题一致
const FG = [0xfa, 0xfa, 0xfa];       // 兜底图形颜色

/* ------------------------------------------------------------ 素材来源 */

/** dist 里最新的一张 png（用户把设计稿丢这就行） */
function newestDistPng() {
  const dir = path.join(ROOT, 'dist');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png'))
    .map((f) => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files[0] || null;
}

function resolveSource() {
  const explicit = process.argv[2];
  if (explicit) return { file: path.resolve(explicit), auto: false };
  const assets = path.join(ROOT, 'assets', 'app-icon.png');
  if (fs.existsSync(assets)) return { file: assets, auto: false };
  const dropped = newestDistPng();
  if (dropped) return { file: dropped, auto: true };
  return { file: null, auto: false };
}

/* ------------------------------------------------------------ 画布工具 */

/** 点到线段的距离 */
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

class Canvas {
  constructor(size) {
    this.size = size;
    this.data = new Uint8Array(size * size * 4);
  }
  blend(x, y, rgb, a) {
    if (a <= 0 || x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    const i = (y * this.size + x) * 4;
    const d = this.data;
    const da = d[i + 3] / 255;
    const outA = a + da * (1 - a);
    if (outA <= 0) return;
    for (let c = 0; c < 3; c++) d[i + c] = Math.round((rgb[c] * a + d[i + c] * da * (1 - a)) / outA);
    d[i + 3] = Math.round(outA * 255);
  }
}

/** 手绘折线（兜底图标用） */
function strokePolyline(canvas, pts, width, rgb, scale) {
  const half = (width * scale) / 2;
  const aa = Math.max(0.7, scale * 0.9);
  const n = canvas.size;
  const xs = pts.map((p) => p[0] * scale);
  const ys = pts.map((p) => p[1] * scale);
  const minX = Math.max(0, Math.floor(Math.min(...xs) - half - 2));
  const maxX = Math.min(n - 1, Math.ceil(Math.max(...xs) + half + 2));
  const minY = Math.max(0, Math.floor(Math.min(...ys) - half - 2));
  const maxY = Math.min(n - 1, Math.ceil(Math.max(...ys) + half + 2));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      let d = Infinity;
      for (let i = 0; i < xs.length - 1; i++) {
        const dd = distToSegment(x + 0.5, y + 0.5, xs[i], ys[i], xs[i + 1], ys[i + 1]);
        if (dd < d) d = dd;
      }
      const a = 1 - Math.min(1, Math.max(0, (d - half) / aa + 0.5));
      if (a > 0.002) canvas.blend(x, y, rgb, a);
    }
  }
}

/**
 * 圆角遮罩。
 * radiusRatio = 0.5 就是正圆；安卓原生图标习惯 0.22~0.25（超椭圆感）。
 */
function maskRegion(size, { radiusRatio = 0.225, circle = false } = {}) {
  const n = size;
  const c = (n - 1) / 2;
  // 正圆留 1.5px 余量：否则最外圈像素只有半格覆盖，桌面上看着发毛
  const radius = circle ? n / 2 - 1.5 : Math.max(0, radiusRatio * n);
  const out = new Float32Array(n * n);
  const aa = Math.max(1, n / 256);   // 边缘柔化：小图标也不能出现锯齿
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let d;
      if (circle) {
        d = Math.hypot(px - c - 0.5, py - c - 0.5) - radius;
      } else {
        const rx = Math.min(Math.max(px, radius), n - radius);
        const ry = Math.min(Math.max(py, radius), n - radius);
        d = Math.hypot(px - rx, py - ry) - radius;
      }
      out[y * n + x] = Math.max(0, Math.min(1, 0.5 - d / aa));
    }
  }
  return out;
}

/* ------------------------------------------------------------------ 设计 */

const CHEVRONS = [
  [[28, 27], [48, 54], [28, 81]],
  [[60, 27], [80, 54], [60, 81]],
];
const STROKE_W = 12;

function drawChevrons(canvas, scale, rgb) {
  for (const line of CHEVRONS) strokePolyline(canvas, line, STROKE_W, rgb, scale);
}

/* ------------------------------------------------------- 素材 → 画布 */

let SOURCE = null;   // { px, w, h }
const src = resolveSource();
if (src.file) {
  const decoded = decodePng(fs.readFileSync(src.file));
  SOURCE = decoded;
  console.log(`[make-icons] 素材：${path.relative(ROOT, src.file)}  ${decoded.w}×${decoded.h}${src.auto ? '（dist 里最新的一张）' : ''}`);
} else {
  console.log('[make-icons] 没有找到设计稿，使用内置的双箭头图形');
}

/** 取一条边的平均色（用来当自适应图标的背景色） */
function edgeColor() {
  if (!SOURCE) return BG;
  const { px, w, h } = SOURCE;
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const pick = (x, y) => {
    const i = (y * w + x) * 4;
    const a = px[i + 3] / 255;
    if (a < 0.6) return;
    r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
  };
  for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 64))) { pick(x, 0); pick(x, h - 1); }
  for (let y = 0; y < h; y += Math.max(1, Math.floor(h / 64))) { pick(0, y); pick(w - 1, y); }
  if (!n) return BG;
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/**
 * 正方形画布：把素材按「铺满」裁切并缩放到目标尺寸。
 * @param {number} size
 * @param {number} inner 内容占比（1 = 铺满，0.66 = 自适应图标安全区）
 */
function artAt(size, inner = 1) {
  const canvas = new Canvas(size);
  const box = Math.round(size * inner);
  const off = Math.round((size - box) / 2);
  if (!SOURCE) {
    drawChevrons(canvas, size / 108, FG);
    return canvas;
  }
  // 等比缩放 + 居中裁切（cover）
  const scale = Math.max(box / SOURCE.w, box / SOURCE.h);
  const tw = Math.round(SOURCE.w * scale);
  const th = Math.round(SOURCE.h * scale);
  const scaled = resizeRgba(SOURCE.px, SOURCE.w, SOURCE.h, tw, th);
  const cx = Math.round((tw - box) / 2);
  const cy = Math.round((th - box) / 2);
  for (let y = 0; y < box; y++) {
    for (let x = 0; x < box; x++) {
      const s = ((cy + y) * tw + (cx + x)) * 4;
      const d = ((off + y) * size + (off + x)) * 4;
      for (let c = 0; c < 4; c++) canvas.data[d + c] = scaled[s + c];
    }
  }
  return canvas;
}

/** 底色铺满（兜底图形时画黑底） */
function withBase(size, inner) {
  const canvas = artAt(size, inner);
  if (!SOURCE) {
    const mask = maskRegion(size, { radiusRatio: 0, circle: false });
    const filled = new Canvas(size);
    for (let i = 0; i < size * size; i++) {
      if (mask[i] <= 0) continue;
      const d = i * 4;
      filled.data[d] = BG[0]; filled.data[d + 1] = BG[1]; filled.data[d + 2] = BG[2];
      filled.data[d + 3] = Math.round(mask[i] * 255);
    }
    for (let i = 0; i < size * size * 4; i++) {
      const a = canvas.data[i + 3] / 255;
      if (a > 0) for (let c = 0; c < 3; c++) filled.data[i + c] = canvas.data[i + c];
      filled.data[i + 3] = Math.max(filled.data[i + 3], canvas.data[i + 3]);
    }
    return filled;
  }
  return canvas;
}

/**
 * 传统图标：**切圆角**。四角透明，交给桌面显示成圆角/正圆。
 */
function makeLegacy(size, circle) {
  const canvas = withBase(size, 1);
  const mask = maskRegion(size, { circle });
  for (let i = 0; i < size * size; i++) {
    canvas.data[i * 4 + 3] = Math.round(canvas.data[i * 4 + 3] * mask[i]);
  }
  return encodePng(size, size, canvas.data);
}

/** 自适应图标前景：透明底，内容收进中心安全区（66%） */
function makeForeground(size) {
  const canvas = SOURCE ? artAt(size, 0.66) : (() => {
    const c = new Canvas(size);
    drawChevrons(c, size / 108, FG);
    return c;
  })();
  return encodePng(size, size, canvas.data);
}

/* --------------------------------------------------------------- 生成文件 */

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const DENSITIES = [
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432],
];

const resDir = path.join(OUT, 'res');
for (const [dpi, legacySize, fgSize] of DENSITIES) {
  const dir = path.join(resDir, `mipmap-${dpi}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ic_launcher.png'), makeLegacy(legacySize, false));
  fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), makeLegacy(legacySize, true));
  fs.writeFileSync(path.join(dir, 'ic_launcher_foreground.png'), makeForeground(fgSize));
}

fs.mkdirSync(path.join(OUT, 'store'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'store', 'icon-512.png'), makeLegacy(512, false));

// 自适应图标的背景色（从素材边缘取，铺满不受遮罩影响）
const bgColor = edgeColor();
fs.writeFileSync(
  path.join(OUT, 'adaptive-background.json'),
  `${JSON.stringify({ color: `#${bgColor.map((c) => c.toString(16).padStart(2, '0')).join('')}`.toUpperCase() }, null, 2)}\n`,
);

console.log(`[make-icons] 已生成 ${DENSITIES.length} 组图标 → mobile/icons/`);
console.log(`  传统图标：圆角 22.5% + 正圆版（四角透明）`);
console.log(`  自适应前景：内容收进 66% 安全区`);
console.log(`  自适应背景色：${bgColor.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()}`);
console.log('  store/icon-512.png（商店用）');
