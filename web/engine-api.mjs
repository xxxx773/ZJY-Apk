/**
 * 本地 API —— 引擎直接跑在页面里，没有服务端。
 *
 * 登录只有一条路：
 *   POST /api/login/token { token }
 *     → 校验凭证 → 探测三个板块 → 建账号返回 { account, okDomains }
 *
 * 为什么不是账号密码直接登：
 *   官方登录页用的是腾讯 / 阿里云的行为验证滑块（tencent-captcha-dy），
 *   那是第三方 JS 组件，App 无法自己渲染，也不该去猜滑块轨迹。
 *   所以做法是：App 内嵌官方登录页 → 用户在里面输账号密码 + 自己滑 →
 *   平台把 token 写进系统 CookieManager → 界面把 token 交给这个接口接管。
 */
import { bus } from './core/bus.mjs';
import { TaskQueue } from './core/queue.mjs';
import { Store } from './core/store.mjs';
import { createAdapter } from './core/platforms/index.mjs';
import { IcveAdapter, CAPTCHA } from './core/platforms/icve.mjs';
import { brushCourses, DEFAULT_BRUSH_OPTIONS } from './core/tasks/brush.mjs';

/* ---------------------------------------------------------------- 存储 */

const DB_KEY = 'zjy.db.v1';

function loadDb() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** 落盘前瘦身：localStorage 只有 ~5MB，日志体必须先砍 */
function slim(db) {
  const clone = structuredClone(db);
  clone.tasks = (clone.tasks || []).slice(0, 10);
  for (const t of clone.tasks) {
    if (t.logs && t.logs.length > 300) t.logs = t.logs.slice(-300);
  }
  return clone;
}

function saveDb(db) {
  const write = (payload) => localStorage.setItem(DB_KEY, JSON.stringify(payload));
  try {
    write(slim(db));
  } catch (err) {
    try {
      const tiny = slim(db);
      tiny.tasks = tiny.tasks.slice(0, 2);
      for (const t of tiny.tasks) t.logs = (t.logs || []).slice(-80);
      write(tiny);
      bus.log(null, 'warn', '⚠️ 本地存储接近上限，已自动精简历史任务日志');
    } catch {
      console.warn('[store] 本地存储写入失败：', err?.message || err);
    }
  }
}

export const store = new Store({ initial: loadDb(), save: saveDb, debounceMs: 400 });
export const queue = new TaskQueue({ concurrency: 2 });

/* ------------------------------------------------------------- 基础 */

/** 本地自测用：指向 mock 平台的三个板块（手机上用不到） */
function mockBaseUrls() {
  const base = localStorage.getItem('mockBase');
  if (!base) return null;
  return {
    mooc: `${base}/icve/mooc`,
    spoc: `${base}/icve/spoc`,
    resource: `${base}/icve/resource`,
  };
}
function mockSsoBase() {
  const base = localStorage.getItem('mockBase');
  return base ? `${base}/icve/sso` : undefined;
}

/** 建适配器统一入口：板块 baseUrls + SSO 域 */
function adapterConfig() {
  return { domain: 'spoc', domainBaseUrls: mockBaseUrls(), ssoBase: mockSsoBase(), qps: 4 };
}

function adapterFor(accountId) {
  const acc = store.findAccount(accountId);
  if (!acc) throw httpError(404, '账号不存在');
  // 老存档里的 baseUrls 可能带着已删板块（数字教材 digital/hep），这里先过滤掉
  const known = new Set(IcveAdapter.domainSpecs ? Object.keys(IcveAdapter.domainSpecs) : ['spoc', 'mooc', 'resource']);
  const savedBase = acc.config?.baseUrls || {};
  const baseUrls = Object.fromEntries(Object.entries(savedBase).filter(([k]) => known.has(k)));
  const adapter = createAdapter({
    account: { ...acc, session: acc.session },
    config: { ...(acc.config || {}), domainBaseUrls: baseUrls, ssoBase: mockSsoBase() },
  });
  return { adapter, acc };
}

function saveSession(accountId, adapter) {
  store.updateAccount(accountId, { session: adapter.serializeSession(), lastLoginAt: Date.now(), status: 'online' });
}

function httpError(status, msg) {
  const err = new Error(msg);
  err.status = status;
  return err;
}

function publicAccount(acc) {
  return {
    id: acc.id,
    platform: acc.platform,
    username: acc.username,
    nickname: acc.nickname,
    studentNo: acc.studentNo,
    school: acc.school,
    status: acc.status,
    domain: acc.config?.domain,
    createdAt: acc.createdAt,
    lastLoginAt: acc.lastLoginAt,
  };
}

/* --------------------------------------------------------------- 路由 */

/** 登录成功后落一个账号：同一个人只留一条，凭证换了就覆盖 */
function saveAccount({ adapter, username, info, okDomains }) {
  const existing = store.findAccountByCred('icve', username);
  const patch = {
    nickname: info?.name || existing?.nickname || username,
    school: info?.school || '',
    studentNo: info?.studentNo || '',
    session: adapter.serializeSession(),
    config: { domain: okDomains[0] || 'spoc', baseUrls: mockBaseUrls() || undefined },
    lastLoginAt: Date.now(),
    status: 'online',
  };
  return existing
    ? store.updateAccount(existing.id, patch)
    : store.addAccount({ platform: 'icve', username, credential: {}, ...patch });
}

export async function handleLocal(method, pathname, { query = '', body = {} } = {}) {
  const m = (re) => re.exec(pathname);
  const q = (s) => new URLSearchParams(s || '');
  let mm;

  if (method === 'GET' && pathname === '/api/health') {
    return { status: 200, body: { ok: true, time: Date.now(), queue: queue.stats(), accounts: store.db.accounts.length, tasks: store.db.tasks.length } };
  }

  if (method === 'GET' && pathname === '/api/platforms') {
    const domains = IcveAdapter.describeDomains();
    const preferred = domains.find((d) => d.domain === 'spoc') || domains[0];
    return {
      status: 200,
      body: {
        domains,
        loginUrl: preferred?.loginUrl || 'https://zjyw.icve.com.cn/#/loginPage?businessSource=2',
        captcha: { ...CAPTCHA },   // 界面弹出官方滑块要用（SceneId / prefix / 脚本地址）
      },
    };
  }

  /* ---------------------------------------------------------------- 登录 */

  /**
   * 账号密码登录（**App 的主路径**）。
   *
   * 滑块是官方阿里云组件，界面自己弹、用户自己滑，这里只收结果：
   *   POST /api/login/password { username, password, captchaVerifyParam, sceneId }
   *     → SSO 换 loginToken → 逐板块换 access_token → 探测 → 建账号
   */
  if (method === 'POST' && pathname === '/api/login/password') {
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) return { status: 400, body: { msg: '请输入账号和密码' } };
    if (!body.captchaVerifyParam) return { status: 400, body: { msg: '请先完成安全验证（滑块）' } };

    const adapter = createAdapter({
      account: { platform: 'icve', username },
      config: adapterConfig(),
    });

    let login;
    try {
      login = await adapter.loginByPassword({
        username,
        password,
        captchaVerifyParam: body.captchaVerifyParam,
        sceneId: body.sceneId || CAPTCHA.sceneId,
      });
    } catch (err) {
      // 验证码失效要明确告诉界面，让它重新弹一次滑块
      const status = err.captchaExpired ? 409 : err.badCredential ? 401 : 400;
      return { status, body: { msg: String(err.message || err), captchaExpired: !!err.captchaExpired, badCredential: !!err.badCredential } };
    }

    for (const [d, r] of Object.entries(login.exchanged || {})) {
      if (!r.ok) bus.log(null, 'warn', `⚠️ ${adapter.cfg(d).label} 未拿到 access_token：${r.error}`);
    }

    const probe = await adapter.probeDomains();
    const okDomains = Object.entries(probe).filter(([, v]) => v.ok).map(([d]) => d);
    for (const [, r] of Object.entries(probe)) {
      bus.log(null, r.ok ? 'info' : 'warn', r.ok ? `✅ ${r.label} 已就绪（${r.courses} 门课）` : `⚠️ ${r.label} 未通：${r.error}`);
    }
    if (!okDomains.length) {
      return { status: 409, body: { msg: '登录成功但三个板块都拉不到课程，可能账号还没开通（稍后可再点同步试试）', probe, okDomains } };
    }

    const acc = saveAccount({ adapter, username, info: login.profile, okDomains });
    bus.log(null, 'info', `✅ 已登录：${acc.nickname}（可用板块：${okDomains.join(' / ')}）`);
    return { status: 200, body: { account: publicAccount(acc), profile: login.profile, probe, okDomains } };
  }

  /**
   * 用现成凭证建账号（兜底路径：内嵌官方页 / 手粘 token）。
   *
   * 凭证可能是 loginToken（SSO 第一段）也可能是 access_token（JWT），
   * 由适配器自己分辨：前者逐个板块换 access_token，后者直接用。
   */
  if (method === 'POST' && pathname === '/api/login/token') {
    const raw = String(body.token || '').trim();
    if (!raw) return { status: 400, body: { msg: '没取到登录凭证，请先在登录页完成登录' } };
    const token = raw.replace(/^Bearer\s+/i, '');

    const adapter = createAdapter({
      account: { platform: 'icve', username: body.username || 'me' },
      config: adapterConfig(),
    });

    let exchanged;
    try {
      exchanged = await adapter.useCredential(token);
    } catch (err) {
      return { status: 401, body: { msg: `凭证不能用：${err.message}` } };
    }

    const info = await adapter.getUserInfo().catch((err) => {
      bus.log(null, 'warn', `⚠️ 用户信息没取到（继续用凭证登录）：${err.message}`);
      return null;
    });

    const probe = await adapter.probeDomains();
    const okDomains = Object.entries(probe).filter(([, v]) => v.ok).map(([d]) => d);
    for (const [, r] of Object.entries(probe)) {
      bus.log(null, r.ok ? 'info' : 'warn', r.ok ? `✅ ${r.label} 已就绪（${r.courses} 门课）` : `⚠️ ${r.label} 未通：${r.error}`);
    }
    if (!okDomains.length) {
      return { status: 401, body: { msg: '凭证能解析，但三个板块都拉不到课程 —— 可能是登录还没完成或凭证已过期', probe } };
    }

    const acc = saveAccount({ adapter, username: info?.name || info?.studentNo || adapter.uid || 'me', info, okDomains });
    bus.log(null, 'info', `✅ 已登录：${acc.nickname}（可用板块：${okDomains.join(' / ')}）`);
    return { status: 200, body: { account: publicAccount(acc), profile: info, probe, okDomains, exchanged } };
  }

  /* ---------------------------------------------------------------- 账号 */

  if (method === 'GET' && pathname === '/api/accounts') {
    return { status: 200, body: { accounts: store.db.accounts.map(publicAccount) } };
  }

  mm = m(/^\/api\/accounts\/([\w-]+)$/);
  if (mm && method === 'DELETE') {
    store.removeAccount(mm[1]);
    return { status: 200, body: { ok: true } };
  }

  mm = m(/^\/api\/accounts\/([\w-]+)\/domains$/);
  if (mm && method === 'GET') {
    const { adapter } = adapterFor(mm[1]);
    const domains = adapter.domainKeys.map((d) => {
      const c = adapter.cfg(d);
      return {
        domain: d,
        label: c.label,
        short: c.short,
        loggedIn: adapter.isLoggedIn(d),
        progressKind: c.progressKind,
      };
    });
    return { status: 200, body: { domains } };
  }

  mm = m(/^\/api\/accounts\/([\w-]+)\/sync$/);
  if (mm && method === 'POST') {
    const { adapter } = adapterFor(mm[1]);
    const { byDomain, courses, errors } = await adapter.listAllCourses();
    store.replaceCourses(mm[1], courses);
    saveSession(mm[1], adapter);
    bus.log(null, 'info', `🔄 课程同步完成：${courses.length} 门`);
    for (const e of errors) bus.log(null, 'warn', `⚠️ ${e.domain} 同步失败：${e.error}`);
    return { status: 200, body: { count: courses.length, byDomain, errors } };
  }

  mm = m(/^\/api\/accounts\/([\w-]+)\/courses$/);
  if (mm && method === 'GET') {
    const raw = store.coursesOf(mm[1]);
    const byDomain = {};
    for (const c of raw) {
      const d = c.domain || 'unknown';
      (byDomain[d] = byDomain[d] || []).push(c);
    }
    return { status: 200, body: { courses: raw, byDomain } };
  }

  /* ---------------------------------------------------------------- 刷课 */

  if (method === 'POST' && pathname === '/api/tasks/brush') {
    const { adapter, acc } = adapterFor(body.accountId);
    const stored = store.coursesOf(body.accountId);
    /** 从已同步的课程里补全 courseInfoId / classId —— 真实平台少了这两个提交必失败 */
    const enrich = (ref) => {
      const hit = stored.find((c) => c.domain === ref.domain && c.courseId === ref.courseId);
      return {
        ...ref,
        courseInfoId: ref.courseInfoId || hit?.courseInfoId || ref.courseId,
        classId: ref.classId || hit?.classId || hit?.clazzId || '',
        clazzId: ref.clazzId || hit?.clazzId || hit?.classId || '',
        title: ref.title || hit?.title,
      };
    };

    let refs = body.refs;
    if (!refs || !refs.length) {
      refs = stored
        .filter((c) => (body.domains ? body.domains.includes(c.domain) : true))
        .map((c) => ({ domain: c.domain, courseId: c.courseId, courseInfoId: c.courseInfoId, classId: c.classId || c.clazzId, clazzId: c.clazzId || c.classId, title: c.title }));
    }
    refs = refs.map(enrich);
    if (!refs.length) return { status: 400, body: { msg: '没有可刷的课程，请先同步课程' } };

    const options = { ...DEFAULT_BRUSH_OPTIONS, ...(body.options || {}) };
    const task = store.addTask({
      type: 'brush',
      accountId: body.accountId,
      accountName: acc.nickname,
      title: body.title || `刷课 ${refs.length} 门`,
      payload: { refs, options },
      progress: { done: 0, total: refs.length, percent: 0, current: '排队中' },
    });

    queue.submit({
      taskId: task.id,
      accountId: body.accountId,
      title: task.title,
      runner: async (ctx) => {
        store.updateTask(task.id, { status: 'running', startedAt: Date.now(), progress: { ...task.progress, current: '开始刷课' } });
        const resu = await brushCourses({
          adapter,
          refs,
          options,
          ctx: {
            signal: ctx.signal,
            gate: ctx.gate,
            report: (msg) => {
              const t = store.findTask(task.id);
              if (t) {
                t.logs.push({ at: Date.now(), msg });
                if (t.logs.length > 800) t.logs.shift();
              }
              ctx.report(msg);
            },
            onProgress: (p) => {
              const t = store.findTask(task.id);
              store.updateTask(task.id, { progress: { ...(t?.progress || {}), ...p } });
              ctx.onProgress({ ...p, total: refs.length });
            },
          },
        });
        saveSession(body.accountId, adapter);
        for (const r of resu.results) store.updateCourse(body.accountId, r.courseId, { brushedAt: Date.now(), brushed: true });
        const t = store.findTask(task.id);
        store.updateTask(task.id, {
          status: ctx.signal.aborted ? 'stopped' : 'done',
          finishedAt: Date.now(),
          result: resu,
          progress: { ...(t?.progress || {}), current: '已结束', percent: 100 },
        });
        return resu;
      },
    });
    return { status: 200, body: { taskId: task.id, task } };
  }

  /* ---------------------------------------------------------------- 任务 */

  if (method === 'GET' && pathname === '/api/tasks') {
    const accountId = q(query).get('accountId');
    const tasks = store.tasksOf(accountId).map((t) => ({ ...t, logs: undefined, logCount: (t.logs || []).length }));
    return { status: 200, body: { tasks, queue: queue.stats() } };
  }

  mm = m(/^\/api\/tasks\/([\w-]+)$/);
  if (mm && method === 'GET') {
    const t = store.findTask(mm[1]);
    if (!t) return { status: 404, body: { msg: '任务不存在' } };
    return { status: 200, body: { task: t } };
  }

  mm = m(/^\/api\/tasks\/([\w-]+)\/pause$/);
  if (mm && method === 'POST') {
    const ok = queue.pause(mm[1]);
    if (ok) {
      const t = store.findTask(mm[1]);
      store.updateTask(mm[1], {
        status: 'paused',
        pausedAt: Date.now(),
        progress: { ...(t?.progress || {}), current: `已暂停 · ${t?.progress?.current || ''}`.trim() },
      });
    }
    return { status: ok ? 200 : 409, body: { ok, msg: ok ? '已暂停' : '任务不在运行中' } };
  }

  mm = m(/^\/api\/tasks\/([\w-]+)\/resume$/);
  if (mm && method === 'POST') {
    const ok = queue.resume(mm[1]);
    if (ok) {
      const t = store.findTask(mm[1]);
      store.updateTask(mm[1], {
        status: 'running',
        pausedAt: null,
        progress: { ...(t?.progress || {}), current: String(t?.progress?.current || '').replace(/^已暂停 · /, '') },
      });
    }
    return { status: ok ? 200 : 409, body: { ok, msg: ok ? '已继续' : '任务不在暂停状态' } };
  }

  mm = m(/^\/api\/tasks\/([\w-]+)\/stop$/);
  if (mm && method === 'POST') {
    const ok = queue.abort(mm[1]);
    store.updateTask(mm[1], { status: 'stopped', finishedAt: Date.now() });
    bus.log(mm[1], 'warn', '⛔ 任务已停止');
    return { status: 200, body: { ok } };
  }

  return { status: 404, body: { msg: 'unknown api', path: pathname } };
}

/** 与 fetch 同签名的本地请求器。url 形如 '/api/xxx'。 */
export async function localRequest(url, init = {}) {
  const method = (init.method || 'GET').toUpperCase();
  let pathname = String(url);
  let query = '';
  try {
    const u = new URL(pathname, 'http://local');
    pathname = u.pathname;
    query = u.search;
  } catch {
    /* 已经是相对路径 */
  }
  const body = init.body ? (typeof init.body === 'string' ? JSON.parse(init.body) : init.body) : {};

  const wrap = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    headers: { get: () => 'application/json' },
    json: async () => data,
    text: async () => JSON.stringify(data),
  });

  try {
    const { status, body: data } = await handleLocal(method, pathname, { query, body });
    return wrap(status, data);
  } catch (err) {
    return wrap(err?.status || 500, { msg: String(err?.message || err) });
  }
}

export { bus };

