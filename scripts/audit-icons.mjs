/**
 * 图标审查：把 web/index.html 里的 SVG 图标栅格化，输出 ASCII 形状 + 量化指标。
 *
 * 为什么要这么干：图标肉眼看不出来问题，但"重心偏了 1.6 格""两个箭头挨在一起会糊"
 * 这类毛病，用像素一量就现形。而且这里**直接读 index.html**，
 * 保证审的就是用的那一份，不会出现"审的和上线的是两套"。
 *
 * 用法：node scripts/audit-icons.mjs [--art]
 *   --art  额外打印每个图标的 ASCII 形状（默认只打印指标表）
 *
 * 依赖：本机有 Edge/Chrome 的无头模式（用来栅格化 SVG）。没有就跳过，不算失败。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
const showArt = process.argv.includes('--art');

/* --------------------------------------------------- 从 index.html 抽图标 */

const N = 30; // 栅格边长
const icons = [];
for (const m of html.matchAll(/<symbol id="i-([\w-]+)"[^>]*>([\s\S]*?)<\/symbol>/g)) {
  const name = m[1];
  const inner = m[2];
  /**
   * 渲染整段 symbol 内容，而不是只取第一条 path。
   * （早期版本只读 `d=`，导致 circle / rect / 第二条 path 全被忽略 ——
   *   放大镜那种 circle+line 的图标会被判成"墨量过轻、重心偏"，纯属审查器瞎报。）
   */
  const body = inner.replace(/\s+/g, ' ').trim();
  if (!body) continue;
  icons.push({ name, body });
}
if (!icons.length) {
  console.error('✗ index.html 里没找到图标');
  process.exit(1);
}

/* ------------------------------------------------------------ 找浏览器 */

function findBrowser() {
  const cands = [
    `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  return cands.find((p) => fs.existsSync(p)) || null;
}

const browser = findBrowser();
if (!browser) {
  console.log('[audit-icons] 没找到 Edge/Chrome，跳过栅格化审查（不影响构建）');
  process.exit(0);
}

/* ----------------------------------------------------------- 生成审查页 */

const page = `<!doctype html><html><head><meta charset="utf-8"></head><body><pre id="out">…</pre>
<script>
window.onerror=function(m,s,l){var o=document.getElementById('out');o.textContent='JSERR: '+m+' @line '+l;return false;};
var ICONS = ${JSON.stringify(icons.map((i) => ({ n: i.name, b: i.body })))};
var N = ${N};
function svgFor(body) {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + (N * 6) + '" height="' + (N * 6) + '" viewBox="0 0 24 24" ' +
    'fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
}
function toImg(svg) {
  return new Promise(function (res) {
    var i = new Image();
    i.onload = function () { res(i); };
    i.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
  });
}
(async function () {
  var rows = [], stats = [];
  for (var k = 0; k < ICONS.length; k++) {
    var img = await toImg(svgFor(ICONS[k].b));
    var c = document.createElement('canvas');
    c.width = N; c.height = N;
    var ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, N, N);
    var px = ctx.getImageData(0, 0, N, N).data;
    var art = '', ink = 0, sx = 0, sy = 0, x0 = N, y0 = N, x1 = -1, y1 = -1;
    for (var y = 0; y < N; y++) {
      var line = '';
      for (var x = 0; x < N; x++) {
        var a = px[(y * N + x) * 4 + 3] / 255;
        ink += a; sx += x * a; sy += y * a;
        if (a > 0.4) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        line += a < 0.2 ? ' ' : a < 0.6 ? '.' : a < 0.88 ? '+' : '#';
      }
      art += line + '\\n';
    }
    var mid = (N - 1) / 2;
    stats.push({
      n: ICONS[k].n,
      ink: +(ink / (N * N) * 100).toFixed(1),
      padL: x0, padT: y0, padR: N - 1 - x1, padB: N - 1 - y1,
      dx: +(sx / ink - mid).toFixed(1),
      dy: +(sy / ink - mid).toFixed(1),
    });
    rows.push('[' + ICONS[k].n + ']\\n' + art);
  }
  document.getElementById('out').textContent = rows.join('') + '==METRICS==' + JSON.stringify(stats);
})();
</script></body></html>`;

const tmpHtml = path.join(ROOT, '.icon-audit.html');
const tmpDom = path.join(ROOT, '.icon-audit.dom');
fs.writeFileSync(tmpHtml, page, 'utf8');

/**
 * 渲染：Edge 是 GUI 程序，直接 spawn 抓不到 stdout，只有 cmd 重定向能拿到 DOM。
 * 而 execFileSync('cmd', ['/c', 长串]) 会把引号转义坏，所以写成 .cmd 批处理再执行。
 */
const batFile = path.join(ROOT, '.icon-audit.cmd');
let dom = '';
if (process.platform === 'win32') {
  fs.writeFileSync(
    batFile,
    `@"${browser}" --headless=old --disable-gpu --no-sandbox --virtual-time-budget=15000 --dump-dom "file:///${tmpHtml.replace(/\\/g, '/')}" > "${tmpDom}" 2>nul\r\n`,
    'utf8',
  );
  try {
    execFileSync('cmd.exe', ['/c', batFile], { stdio: 'ignore' });
  } catch {
    /* 退出码非 0 也读文件 */
  }
  if (fs.existsSync(tmpDom)) dom = fs.readFileSync(tmpDom, 'utf8');
  fs.rmSync(batFile, { force: true });
} else {
  try {
    dom = execFileSync(
      browser,
      ['--headless=old', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=15000', '--dump-dom', `file://${tmpHtml}`],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch (err) {
    dom = (err && err.stdout) || '';
  }
}

const raw = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom)?.[1]
  ?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
if (!raw || !raw.includes('==METRICS==')) {
  console.error('✗ 栅格化失败（浏览器没输出）。可手动打开 .icon-audit.html 看一眼。');
  process.exit(1);
}
const [artPart, metricsJson] = raw.split('==METRICS==');
const stats = JSON.parse(metricsJson);
const art = Object.fromEntries(
  artPart.split(/\[(\w+)\]\n/).filter(Boolean).reduce((acc, cur, i, arr) => {
    if (i % 2 === 0) acc.push([cur, arr[i + 1]]);
    return acc;
  }, []),
);

/* --------------------------------------------------------------- 判定 */

const CELL = 24 / N; // 每格多少 viewBox 单位
const problems = [];
const PAD_MIN = 3;   // 至少留 3 格边距（≈2.4 单位）
const INK_MIN = 5;
const INK_MAX = 18;
const CENTROID_MAX = 2;

for (const s of stats) {
  if (Math.min(s.padL, s.padT, s.padR, s.padB) < PAD_MIN) {
    problems.push(`${s.n}: 边距不足（${s.padL}/${s.padT}/${s.padR}/${s.padB}），贴边了`);
  }
  if (s.ink < INK_MIN) problems.push(`${s.n}: 墨量过轻 ${s.ink}%（稀）`);
  if (s.ink > INK_MAX) problems.push(`${s.n}: 墨量过重 ${s.ink}%（糊）`);
  if (Math.abs(s.dx) > CENTROID_MAX || Math.abs(s.dy) > CENTROID_MAX) {
    problems.push(`${s.n}: 视觉重心偏 ${s.dx},${s.dy} 格`);
  }
}

/* --------------------------------------------------------------- 输出 */

const pad = (s, n) => String(s).padEnd(n, ' ');
console.log(`\n=== 图标审查（${icons.length} 个，来自 web/index.html）===\n`);
console.log(pad('图标', 11) + pad('墨量', 8) + pad('边距 L/T/R/B', 15) + pad('重心偏移', 12) + '判定');
console.log('-'.repeat(62));
for (const s of stats) {
  const bad = Math.min(s.padL, s.padT, s.padR, s.padB) < PAD_MIN || s.ink < INK_MIN || s.ink > INK_MAX ||
    Math.abs(s.dx) > CENTROID_MAX || Math.abs(s.dy) > CENTROID_MAX;
  console.log(
    pad(s.n, 11) + pad(`${s.ink}%`, 8) +
    pad(`${s.padL}/${s.padT}/${s.padR}/${s.padB}`, 15) +
    pad(`${s.dx},${s.dy}`, 12) +
    (bad ? '\u001b[31m需调整\u001b[0m' : '\u001b[32m✓\u001b[0m'),
  );
}
const inks = stats.map((s) => s.ink);
console.log(`\n墨量区间 ${Math.min(...inks)}% ~ ${Math.max(...inks)}%（差异越小越统一）`);
console.log(`1 格 = ${CELL.toFixed(2)} viewBox 单位\n`);

if (showArt) {
  for (const [name, a] of Object.entries(art)) console.log(`[${name}]\n${a}`);
}

fs.rmSync(tmpHtml, { force: true });
fs.rmSync(tmpDom, { force: true });

if (problems.length) {
  console.log('\u001b[31m✗ 发现' + problems.length + '个问题：\u001b[0m');
  for (const p of problems) console.log('  · ' + p);
  process.exit(1);
}
console.log('\u001b[32m✓ 全部通过\u001b[0m\n');
