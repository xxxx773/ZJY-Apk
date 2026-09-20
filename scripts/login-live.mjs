/**
 * 真实平台连通性自检（干跑一遍，不装 App 也能验）。
 *
 * 为什么需要一个 CLI：滑块在命令行里过不了（那是官方的人机验证组件），
 * 所以命令行只走「已有凭证」这条路。凭证从哪来都行 ——
 * 浏览器 F12 里的 `token`、或者你自己服务端存的那份。
 *
 * 用法：
 *   node scripts/login-live.mjs --token <凭证>
 *       凭证可以是 loginToken（SSO 第一段），也可以是 access_token（JWT 那段），
 *       脚本自己分辨：前者会逐板块去 auth/passLogin 换 access_token。
 *
 *   node scripts/login-live.mjs --token <凭证> --domain spoc
 *       只验一个板块。
 *
 *   node scripts/login-live.mjs --token <凭证> --brush
 *       再加一步：把 spoc 第一门课的课件真提交一遍（会**真的改平台数据**，默认不做）。
 *
 *   node scripts/login-live.mjs --save --token <凭证>
 *       把凭证缓存到 data/live-session.json（12 小时内下次可以不带 --token）。
 *
 * 输出：每个板块的 access_token 换取结果 / 课程数 / 前几门课的课件数与已完成数。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdapter } from '../engine/platforms/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION_FILE = path.join(ROOT, 'data', 'live-session.json');
const TTL_MS = 12 * 3600_000;

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
};
const flag = (name) => argv.includes(`--${name}`);

const say = (s = '') => console.log(s);
const ok = (s) => console.log(`  \u001b[32m✓\u001b[0m ${s}`);
const bad = (s) => console.log(`  \u001b[31m✗\u001b[0m ${s}`);
const warn = (s) => console.log(`  \u001b[33m!\u001b[0m ${s}`);
const info = (s) => console.log(`    ${s}`);

/** 拿凭证：命令行 > 12 小时内的缓存 */
function resolveToken() {
  const fromArg = arg('token');
  if (fromArg) return { token: fromArg.trim(), from: '命令行' };
  if (fs.existsSync(SESSION_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
      if (saved.token && Date.now() - saved.at < TTL_MS) {
        return { token: saved.token, from: `缓存（${Math.round((Date.now() - saved.at) / 60000)} 分钟前）` };
      }
    } catch { /* 缓存坏了就当没有 */ }
  }
  return null;
}

async function main() {
  say('\n──────────────────────────────────────────────');
  say('  智慧职教 · 真实平台连通性自检');
  say('──────────────────────────────────────────────');

  const found = resolveToken();
  if (!found) {
    say('');
    bad('没给凭证。');
    info('从浏览器里拿：登录智慧职教 → F12 → Application → Cookies → 复制 token 的值');
    info('然后：node scripts/login-live.mjs --token <那个值> --save');
    say('');
    process.exit(1);
  }
  ok(`凭证来源：${found.from}（${found.token.slice(0, 16)}…）`);
  if (flag('save')) {
    fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
    fs.writeFileSync(SESSION_FILE, JSON.stringify({ token: found.token, at: Date.now() }, null, 2));
    ok(`已缓存到 ${path.relative(ROOT, SESSION_FILE)}`);
  }

  const adapter = createAdapter({ account: { platform: 'icve', username: 'cli' }, config: { domain: 'spoc', qps: 3 } });

  /* ------------------------------------------------------------ 换 token */
  say('\n=== 1. 凭证 → 各板块 access_token ===');
  let exchanged;
  try {
    exchanged = await adapter.useCredential(found.token);
  } catch (err) {
    bad(`换 token 失败：${err.message}`);
    process.exit(1);
  }
  for (const [d, r] of Object.entries(exchanged)) {
    const label = adapter.cfg(d).label;
    if (r.ok) ok(`${label}（${d}）→ access_token 已拿到`);
    else bad(`${label}（${d}）→ ${r.error}`);
  }

  const profile = await adapter.getUserInfo().catch((e) => ({ error: e.message }));
  if (profile?.error) warn(`用户信息没拿到：${profile.error}`);
  else ok(`账号：${profile.name || '-'}　学校：${profile.school || '-'}　学号：${profile.studentNo || '-'}`);

  /* ------------------------------------------------------------ 探课程 */
  const only = arg('domain');
  const targets = only ? [only] : adapter.domainKeys;
  say('\n=== 2. 课程 / 课件 ===');
  const report = {};
  for (const d of targets) {
    const cfg = adapter.cfg(d);
    if (!cfg) { bad(`未知板块 ${d}`); continue; }
    try {
      const list = await adapter.listCourses({ domain: d });
      report[d] = { courses: list.length, lessons: 0, done: 0, error: null };
      ok(`${cfg.label}：${list.length} 门课`);
      for (const c of list.slice(0, 3)) {
        try {
          const detail = await adapter.getCourseDetail(c.courseId, {
            domain: d,
            courseInfoId: c.courseInfoId,
            classId: c.classId || c.clazzId,
          });
          const done = detail.lessons.filter((l) => l.progress).length;
          report[d].lessons += detail.lessons.length;
          report[d].done += done;
          info(`《${c.title}》 ${detail.lessons.length} 个课件，已完成 ${done}`);
        } catch (err) {
          warn(`《${c.title}》 章节拉取失败：${err.message}`);
        }
      }
    } catch (err) {
      report[d] = { courses: 0, lessons: 0, done: 0, error: err.message };
      bad(`${cfg.label}：${err.message}`);
    }
  }

  /* --------------------------------------------------------- 可选：真刷 */
  if (flag('brush')) {
    say('\n=== 3. 真提交一门课（会改平台数据） ===');
    const list = await adapter.listCourses({ domain: 'spoc' }).catch(() => []);
    const course = list[0];
    if (!course) {
      warn('spoc 没有课程，跳过');
    } else {
      info(`目标：《${course.title}》`);
      const counter = await adapter.brushCourseware({
        courseRef: { domain: 'spoc', courseId: course.courseId, courseInfoId: course.courseInfoId, classId: course.classId, title: course.title },
        options: { paceMs: [300, 800], speed: 1, discussEnabled: false },
        report: (m) => info(m),
      });
      ok(`提交成功 ${counter.success} 个，原本已完成 ${counter.completed}，失败 ${counter.fail}`);
    }
  } else {
    say('');
    info('（只看不刷。要真提交一门课加 --brush）');
  }

  say('\n──────────────────────────────────────────────');
  say('  汇总');
  say('──────────────────────────────────────────────');
  for (const [d, r] of Object.entries(report)) {
    const label = adapter.cfg(d)?.label || d;
    if (r.error) bad(`${label}：${r.error}`);
    else ok(`${label}：${r.courses} 门课，抽样 ${r.lessons} 个课件（已完成 ${r.done}）`);
  }
  say('');
}

main().catch((err) => {
  console.error('\n执行出错：', err);
  process.exit(1);
});
