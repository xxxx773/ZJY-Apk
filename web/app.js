/* 职教助手 —— 账号密码登录（滑块是官方的，由界面弹出来给用户自己滑）+ 刷课 + 日志
 * 引擎直接跑在这个页面里（web/engine-api.mjs），没有服务端、没有网络层。 */
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let localApi = null;
  async function getLocal() {
    if (!localApi) localApi = await import('./engine-api.mjs');
    return localApi;
  }

  const state = {
    accountId: localStorage.getItem('accountId') || null,
    accounts: [],
    domains: [],
    captcha: null,
    courses: [],
    picked: new Set(),
    courseDomain: 'all',
    search: '',
    paramsOpen: false,
    coursesOpen: false,
    task: null,
  };

  /**
   * 版本号：装的是新包还是旧包，看这个一眼就知道。
   * 改了界面一定跟着改这里，否则"我明明改了怎么没生效"又要扯半天。
   */
  const APP_VERSION = 'v0.3.0';

  const stateLabel = { running: '刷课中', paused: '已暂停', done: '已完成', stopped: '已停止', pending: '排队中' };
  let logSeen = new Set();

  /* ------------------------------------------------------------- 基础 */

  function toast(msg, ms = 2200) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._t);
    t._t = setTimeout(() => t.classList.remove('show'), ms);
  }

  async function req(path, { method = 'GET', body } = {}) {
    const { localRequest } = await getLocal();
    const res = await localRequest(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { msg: text }; }
    if (!res.ok) {
      const err = new Error(data?.msg || `HTTP ${res.status}`);
      err.data = data;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function setLoginMsg(msg, cls = '') {
    const el = $('#loginMsg');
    el.textContent = msg;
    el.className = 'login-msg ' + cls;
  }

  /* --------------------------------------------------------------- 启动 */

  async function boot() {
    $('#appVersion').textContent = APP_VERSION;
    bindLogin();
    bindCourse();
    await loadAccounts();
    connectEvents();

    if (state.accountId && (await accountStillWorks())) {
      showApp(true);
      await Promise.all([refreshDomains(), loadCourses(), loadTasks()]);
    } else {
      showApp(false);
      setTimeout(() => $('#username')?.focus(), 240);
    }
  }

  async function accountStillWorks() {
    try {
      const r = await req(`/api/accounts/${state.accountId}/domains`);
      return (r.domains || []).some((d) => d.loggedIn);
    } catch {
      return false;
    }
  }

  function showApp(show) {
    $('#loginPage').classList.toggle('hide', show);
    $('#appPage').classList.toggle('hide', !show);
  }

  /* ============================================================== 登录
   *
   *  1. 用户在 App 里填账号密码
   *  2. 点「登录」→ 弹出**官方滑块**（阿里云验证码组件，SDK 从阿里 CDN 拉）
   *  3. 用户自己滑 → 拿到 captchaVerifyParam
   *  4. 账号密码 + captchaVerifyParam → SSO 换 loginToken → 逐板块换 access_token
   *
   * 滑块一律由用户滑；App 不做图像识别、不猜轨迹、也不缓存验证结果。
   */

  const CAPTCHA_SRC = 'https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js';
  const CAPTCHA_LOGO = 'https://file.icve.com.cn/app/site/prod/zyzyzx_components/zhzj_logo.webp';
  let captchaInstance = null;
  let captchaScriptPromise = null;

  function bindLogin() {
    $('#switchAccount').addEventListener('click', () => {
      showApp(false);
      setLoginMsg('');
      setTimeout(() => $('#username')?.focus(), 200);
    });
    $('#loginBtn').addEventListener('click', onLoginClick);
    $('#password').addEventListener('keydown', (e) => { if (e.key === 'Enter') onLoginClick(); });
  }

  async function onLoginClick() {
    const username = $('#username').value.trim();
    const password = $('#password').value;
    if (!username || !password) { setLoginMsg('账号和密码都要填', 'err'); return; }

    setLoginMsg('正在加载官方安全验证…');
    $('#loginBtn').disabled = true;
    try {
      const param = await askCaptcha();
      if (!param) { setLoginMsg('', ''); return; }   // 用户自己取消了
      await doPasswordLogin(username, password, param);
    } catch (err) {
      setLoginMsg(err.message || '登录失败', 'err');
    } finally {
      $('#loginBtn').disabled = false;
      $('#loginText').textContent = '登录';
    }
  }

  /** 拉起官方滑块，resolve 出 captchaVerifyParam；用户取消则 resolve('') */
  function askCaptcha() {
    return new Promise(async (resolve) => {
      try {
        await ensureCaptcha();
      } catch (err) {
        setLoginMsg(
          captchaInstance ? String(err.message || err) : `安全验证没加载出来（${err.message}）。检查网络后重试。`,
          'err',
        );
        resolve('');
        return;
      }
      $('#loginText').textContent = '等待验证';
      pendingCaptchaResolve = resolve;
      try {
        captchaInstance.show();
      } catch (err) {
        pendingCaptchaResolve = null;
        setLoginMsg('安全验证打不开：' + (err.message || err), 'err');
        resolve('');
      }
    });
  }

  let pendingCaptchaResolve = null;

  function loadCaptchaScript() {
    if (captchaScriptPromise) return captchaScriptPromise;
    captchaScriptPromise = new Promise((resolve, reject) => {
      window.AliyunCaptchaConfig = { region: 'cn', prefix: state.captcha?.prefix || '106eu7' };
      if (window.initAliyunCaptcha) { resolve(); return; }
      const existing = document.querySelector(`script[src="${CAPTCHA_SRC}"]`);
      if (existing) {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error('脚本加载失败')), { once: true });
        return;
      }
      const s = document.createElement('script');
      s.src = CAPTCHA_SRC;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('脚本加载失败'));
      document.head.appendChild(s);
    });
    return captchaScriptPromise;
  }

  async function ensureCaptcha() {
    if (captchaInstance) return;
    const plat = await req('/api/platforms').catch(() => null);
    state.captcha = plat?.captcha || { sceneId: 'e7gyz100', prefix: '106eu7' };
    await loadCaptchaScript();
    if (!window.initAliyunCaptcha) throw new Error('官方验证码脚本不可用');

    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => { if (!settled) reject(new Error('验证码组件初始化超时')); }, 15000);
      window.initAliyunCaptcha({
        SceneId: state.captcha.sceneId,
        mode: 'popup',
        element: '#captcha-host',
        button: '#loginBtn',
        captchaLogoImg: CAPTCHA_LOGO,
        language: 'cn',
        slideStyle: { width: 360, height: 40 },
        success(param) {
          settled = true;
          clearTimeout(timer);
          if (pendingCaptchaResolve) { pendingCaptchaResolve(String(param || '')); pendingCaptchaResolve = null; }
        },
        fail() {
          if (pendingCaptchaResolve) { pendingCaptchaResolve(''); pendingCaptchaResolve = null; }
          setLoginMsg('验证没通过，再试一次', 'err');
        },
        getInstance(inst) {
          captchaInstance = inst;
          settled = true;
          clearTimeout(timer);
          resolve();
        },
      });
    });
  }

  async function doPasswordLogin(username, password, captchaVerifyParam) {
    setLoginMsg('正在登录…');
    $('#loginText').textContent = '登录中';
    try {
      const r = await req('/api/login/password', {
        method: 'POST',
        body: { username, password, captchaVerifyParam, sceneId: state.captcha?.sceneId },
      });
      $('#password').value = '';
      await afterLogin(r.account, r.okDomains || []);
    } catch (err) {
      const msg = err.message || '登录失败';
      setLoginMsg(msg, 'err');
      if (/验证码|人机验证|captcha/i.test(msg)) captchaInstance = null;   // 验证失效，下次重新初始化
    }
  }

  async function afterLogin(account, okDomains = []) {
    state.accountId = account.id;
    localStorage.setItem('accountId', state.accountId);
    showApp(true);
    $('#coursesCard').open = true;   // 刚登录，直接把课程摊开
    toast(`登录成功${account.nickname ? '：' + account.nickname : ''}${okDomains.length ? ` · 可用板块 ${okDomains.join(' / ')}` : ''}`, 3000);
    await loadAccounts();
    await Promise.all([refreshDomains(), loadCourses(), loadTasks()]);
  }

  /* ============================================================== 账号 */

  async function loadAccounts() {
    const r = await req('/api/accounts');
    state.accounts = r.accounts || [];
    if (!state.accountId && state.accounts[0]) {
      state.accountId = state.accounts[0].id;
      localStorage.setItem('accountId', state.accountId);
    }
    const cur = state.accounts.find((a) => a.id === state.accountId);
    $('#accountLine').textContent = cur
      ? `${cur.nickname || cur.username}${cur.school ? ' · ' + cur.school : ''}`
      : '未登录';
  }

  async function refreshDomains() {
    if (!state.accountId) return;
    try {
      const r = await req(`/api/accounts/${state.accountId}/domains`);
      state.domains = (r.domains || []).map((d) => ({ ...d, ...(state.domains.find((x) => x.domain === d.domain) || {}) }));
      renderFilter();
    } catch { /* 忽略 */ }
  }

  /* ============================================================== 课程 */

  function bindCourse() {
    $('#syncBtn').addEventListener('click', (e) => {
      e.preventDefault();      // 同步按钮在 <summary> 里，别顺带把面板开关切了
      e.stopPropagation();
      syncCourses();
    });
    $('#brushBtn').addEventListener('click', startBrush);
    $('#pauseBtn').addEventListener('click', togglePause);
    $('#stopBtn').addEventListener('click', stopTask);
    $('#clearLog').addEventListener('click', () => { $('#log').textContent = ''; logSeen.clear(); });
    $('#tickSeconds').addEventListener('input', (e) => { $('#tickVal').textContent = `${e.target.value} 秒`; });
    $('#speed').addEventListener('input', (e) => { $('#speedVal').textContent = `${e.target.value}x`; });

    // 课程筛选：几百门课的时候靠这个找人
    $('#courseSearch').addEventListener('input', (e) => { state.search = e.target.value.trim(); renderCourses(); });
    $('#pickIncomplete').addEventListener('click', () => pickAllIncomplete());
    $('#pickClear').addEventListener('click', () => { state.picked.clear(); renderCourses(); });

    // 讨论：勾了才发，勾了才展开内容框
    $('#autoDiscuss').addEventListener('change', (e) => {
      $('#discussBox').classList.toggle('hide', !e.target.checked);
      $('#paramsHint').textContent = e.target.checked ? '会发讨论' : '默认即可';
    });
    $('#paramsCard').addEventListener('toggle', (e) => { state.paramsOpen = e.target.open; });
    $('#coursesCard').addEventListener('toggle', (e) => { state.coursesOpen = e.target.open; });
  }

  /** 一键：把所有未完成、且当前筛选可见的课程选上 */
  function pickAllIncomplete() {
    const list = visibleCourses().filter((c) => (Number(c.percent) || 0) < 100);
    if (!list.length) { toast('当前列表里没有未完成的课'); return; }
    for (const c of list) state.picked.add(c.key);
    renderCourses();
    toast(`已选 ${list.length} 门未完成课程`);
  }

  async function syncCourses() {
    if (!state.accountId) return;
    const btn = $('#syncBtn');
    btn.disabled = true;
    $('#syncText').textContent = '同步中';
    try {
      const r = await req(`/api/accounts/${state.accountId}/sync`, { method: 'POST' });
      $('#coursesCard').open = true;     // 同步完自动展开，不然刷了个寂寞
      await Promise.all([refreshDomains(), loadCourses()]);
      const failed = (r.errors || []).filter((e) => e.error);
      toast(`同步完成：${r.count} 门${failed.length ? `（${failed.length} 个板块失败）` : ''}`, 2600);
      if (failed.length) appendLog('⚠️ ' + failed.map((f) => `${f.domain}: ${f.error}`).join('；'));
    } catch (err) {
      toast('同步失败：' + err.message, 3000);
      appendLog('❌ 同步失败：' + err.message);
    } finally {
      btn.disabled = false;
      $('#syncText').textContent = '同步';
    }
  }

  async function loadCourses() {
    if (!state.accountId) return;
    try {
      const r = await req(`/api/accounts/${state.accountId}/courses`);
      state.courses = (r.courses || []).map((c) => ({ ...c, key: `${c.domain}|${c.courseId}` }));
      const keys = new Set(state.courses.map((c) => c.key));
      for (const k of [...state.picked]) if (!keys.has(k)) state.picked.delete(k);
      renderFilter();
      renderCourses();
    } catch { /* 忽略 */ }
  }

  function renderFilter() {
    const box = $('#domainFilter');
    if (!state.courses.length) { box.className = ''; box.innerHTML = ''; return; }
    box.className = 'chips';
    const counts = {};
    state.courses.forEach((c) => { counts[c.domain] = (counts[c.domain] || 0) + 1; });
    const logged = state.domains.filter((d) => d.loggedIn !== false);
    box.innerHTML = [`<button class="chip${state.courseDomain === 'all' ? ' on' : ''}" data-d="all">全部 ${state.courses.length}</button>`]
      .concat(logged.map((d) => `<button class="chip${state.courseDomain === d.domain ? ' on' : ''}" data-d="${d.domain}">${esc(d.short || d.label)} ${counts[d.domain] || 0}</button>`))
      .join('');
    $$('#domainFilter .chip').forEach((c) => c.addEventListener('click', () => {
      state.courseDomain = c.dataset.d;
      renderFilter();
      renderCourses();
    }));
  }

  const visibleCourses = () => {
    const kw = (state.search || '').toLowerCase();
    return state.courses.filter((c) => {
      if (state.courseDomain !== 'all' && c.domain !== state.courseDomain) return false;
      if (!kw) return true;
      return `${c.title} ${c.teacher || ''} ${c.className || ''} ${c.domainLabel || ''}`.toLowerCase().includes(kw);
    });
  };

  function renderCourses() {
    const box = $('#courseList');
    if (!state.accountId) { box.innerHTML = '<div class="empty">先登录</div>'; updatePicked(); return; }
    const list = visibleCourses();

    if (!state.courses.length) {
      box.innerHTML = '<div class="empty">还没有课程，点右上角「同步」</div>';
      updatePicked();
      return;
    }
    if (!list.length) {
      box.innerHTML = '<div class="empty">没有匹配的课程</div>';
      updatePicked();
      return;
    }

    // 未完成的排前面，一眼就能看到该刷哪些
    const sorted = [...list].sort((a, b) => (Number(a.percent) || 0) - (Number(b.percent) || 0));
    box.innerHTML = sorted.map((c) => {
      const on = state.picked.has(c.key);
      const pct = Math.min(100, Number(c.percent) || 0);
      const done = pct >= 100;
      // 只显示课程名 + 进度：平台给的元信息不准，显示出来只会误导
      return `<div class="course${on ? ' on' : ''}${done ? ' done' : ''}" data-key="${esc(c.key)}">
        <span class="box"><svg class="ico ico-sm"><use href="#i-check"/></svg></span>
        <div class="course-main">
          <div class="course-title">${esc(c.title)}</div>
          <div class="course-foot">
            <div class="bar"><i style="width:${pct}%"></i></div>
            <span class="course-pct num">${pct.toFixed(0)}%</span>
          </div>
        </div>
      </div>`;
    }).join('');

    $$('#courseList .course').forEach((el) => el.addEventListener('click', () => {
      const k = el.dataset.key;
      if (state.picked.has(k)) state.picked.delete(k);
      else state.picked.add(k);
      renderCourses();
    }));
    updatePicked();
  }

  function updatePicked() {
    $('#pickedInfo').textContent = state.picked.size ? `已选 ${state.picked.size} 门` : '未选课程';

    // 折叠状态下也得看得见整体情况，所以把统计放到标题上
    const all = state.courses;
    const undone = all.filter((c) => (Number(c.percent) || 0) < 100).length;
    const pct = all.length
      ? Math.round((all.reduce((s, c) => s + Math.min(100, Number(c.percent) || 0), 0) / all.length) * 10) / 10
      : 0;
    $('#coursesStat').textContent = all.length
      ? `${all.length} 门 · 未完成 ${undone} · 整体 ${pct}%`
      : '未同步';
  }

  /* ============================================================== 刷课 */

  async function startBrush() {
    if (!state.accountId) { toast('先登录'); return; }
    const picked = state.courses.filter((c) => state.picked.has(c.key));
    if (!picked.length) { toast('先勾选要刷的课程'); return; }

    const options = {
      tickSeconds: Number($('#tickSeconds').value),
      speed: Number($('#speed').value),
      paceMs: [400, 1400],
      onlyIncomplete: $('#onlyIncomplete').checked,
      discussEnabled: $('#autoDiscuss').checked,     // 不勾就不发讨论
      discussText: $('#discussText').value.trim() || undefined,
    };
    try {
      const r = await req('/api/tasks/brush', {
        method: 'POST',
        body: {
          accountId: state.accountId,
          refs: picked.map((c) => ({
            domain: c.domain,
            courseId: c.courseId,
            courseInfoId: c.courseInfoId,
            classId: c.classId || c.clazzId,
            clazzId: c.clazzId || c.classId,
            title: c.title,
          })),
          options,
        },
      });
      toast(`开始刷课（${picked.length} 门）`);
      $('#log').textContent = '';
      logSeen.clear();
      await loadTasks();
      await focusTask(r.taskId);
      $('#taskCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      toast('提交失败：' + err.message, 3000);
    }
  }

  async function loadTasks() {
    try {
      const r = await req(`/api/tasks${state.accountId ? `?accountId=${state.accountId}` : ''}`);
      const running = (r.tasks || []).find((t) => ['running', 'paused', 'pending'].includes(t.status));
      if (running) state.task = running;
      renderTask();
    } catch { /* 忽略 */ }
  }

  function renderTask() {
    const t = state.task;
    const card = $('#taskCard');
    if (!t) { card.classList.add('hide'); return; }
    card.classList.remove('hide');

    const pct = Math.round(Number(t.progress?.percent) || 0);
    $('#taskState').textContent = stateLabel[t.status] || t.status;
    const dot = $('#taskDot');
    dot.className = 'dot' + (t.status === 'running' ? ' blink' : t.status === 'paused' || t.status === 'pending' ? ' hollow' : '');
    $('#taskPct').textContent = `${pct}%`;
    $('#taskBar').style.width = `${pct}%`;
    $('#taskCur').textContent = t.progress?.current || t.title || '';

    const live = ['running', 'paused'].includes(t.status);
    $('#pauseBtn').classList.toggle('hide', !live);
    $('#stopBtn').classList.toggle('hide', !live);
    const paused = t.status === 'paused';
    $('#pauseText').textContent = paused ? '继续' : '暂停';
    $('#pauseBtn').querySelector('use').setAttribute('href', paused ? '#i-play' : '#i-pause');
  }

  async function togglePause() {
    const t = state.task;
    if (!t) return;
    try {
      await req(`/api/tasks/${t.id}/${t.status === 'paused' ? 'resume' : 'pause'}`, { method: 'POST' });
      toast(t.status === 'paused' ? '已继续' : '已暂停');
      await loadTasks();
    } catch (err) {
      toast('操作失败：' + err.message, 3000);
    }
  }

  async function stopTask() {
    const t = state.task;
    if (!t) return;
    try {
      await req(`/api/tasks/${t.id}/stop`, { method: 'POST' });
      toast('已停止');
      state.task = null;
      renderTask();
    } catch (err) {
      toast('操作失败：' + err.message, 3000);
    }
  }

  /* ============================================================== 日志 */

  function appendLog(line) {
    if (!line) return;
    const el = $('#log');
    const cls = /✅|🎉|完成|成功/.test(line) ? 'ok'
      : /❌|⚠️|失败|异常/.test(line) ? 'err'
        : /⏸|⛔|跳过|停止|暂停/.test(line) ? 'warn' : 'info';
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = line + '\n';
    el.appendChild(span);
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 70) el.scrollTop = el.scrollHeight;
  }

  async function focusTask(taskId) {
    try {
      const r = await req(`/api/tasks/${taskId}`);
      state.task = r.task;
      renderTask();
      for (const l of r.task.logs || []) {
        const key = `${l.at}|${l.msg}`;
        if (logSeen.has(key)) continue;
        logSeen.add(key);
        appendLog(l.msg);
      }
      if (logSeen.size > 4000) logSeen = new Set([...logSeen].slice(-2000));
    } catch { /* 忽略 */ }
  }

  function handleEvent(data) {
    if (data.type === 'log') { appendLog(data.line || data.message); return; }
    if (['task.start', 'task.done', 'task.error', 'task.queued', 'task.paused', 'task.resumed'].includes(data.type)) {
      loadTasks();
      if (data.type === 'task.done') { toast('刷课完成', 2500); loadCourses(); }
      if (data.type === 'task.paused') toast('已暂停', 1800);
    }
  }

  async function connectEvents() {
    try {
      const { bus } = await getLocal();
      bus.on('event', handleEvent);
    } catch (err) {
      toast('引擎加载失败：' + err.message, 5000);
    }
  }

  boot();
})();
