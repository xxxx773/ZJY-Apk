/**
 * 智慧职教 / 职教云 (icve) 适配器 —— **按真实接口实现**。
 *
 * 端点不是猜的，是照着已经跑通的实现逐个对的（见 docs/DOMAINS.md 的对照表）。
 * 三个板块的真实域名跟直觉不一样，先记下来：
 *
 *   spoc      SPOC / 职教云课堂   https://zjy2.icve.com.cn/prod-api
 *   mooc      MOOC 学院          列表在 zjy2，课件/上报在 https://ai.icve.com.cn/prod-api
 *   resource  资源库              https://zyk.icve.com.cn/prod-api
 *
 * 登录是**两段式**：
 *   1) 官方登录页换到 loginToken（账号密码 + 官方滑块换来的，见 loginByPassword）
 *   2) GET {origin}/prod-api/auth/passLogin?token=<loginToken>
 *      → data.access_token（JWT）→ 之后所有请求 Authorization: Bearer <access_token>
 *
 * 进度提交也不是"一小时一次慢慢报"，而是**一个课件交一条记录**：
 *   SPOC：POST /spoc/studyRecord/update  body = {"param": URLEncode(AES-ECB(JSON, md5(token)[0:16]))}
 *   MOOC：POST /course/studyRecord       body = 明文 JSON（actualNum/lastNum/totalNum 全填总时长）
 * 所以 brush 引擎里对应的 kind 是 `record`（一次性提交），不是 `video`（分批上报）。
 */
import { md5 } from '../runtime/hash.mjs';
import { ENV } from '../runtime/env.mjs';
import { BaseAdapter } from './base.mjs';
import { HttpClient, CookieJar } from '../http.mjs';
import { spocParam } from '../runtime/aes.mjs';
import { uuid, sleep, base64ToUtf8 } from '../runtime/env.mjs';

const env = ENV;

/** 进度语义：真实平台只给「已学/未学」，没有秒数 */
export const PROGRESS_KIND = {
  RECORD: 'record',         // 课件：交一条学习记录即算完成
  VIDEO: 'video',           // （旧的分批秒数语义，保留给 mock 对照）
  PAGE: 'page',
  RESOURCE: 'resource',
  DISCUSSION: 'discussion',
};

/** SPOC 那一套接口形状（资源库/数字教程沿用同一形状，但路径未实测） */
const SPOC_SHAPE = {
  COURSES: '/spoc/courseInfoStudent/myCourseList',
  TREE: '/spoc/courseDesign/study/record',
  REPORT: '/spoc/studyRecord/update',
  DISCUSS_LIST: '/spoc/courseInfoDiscuss/list',
  DISCUSS_REPLY: '/spoc/courseInfoReply',
};

/** MOOC 那一套接口形状 */
const MOOC_SHAPE = {
  COURSES: '/spoc/course/mooc/getMyCourseList',   // ⚠️ 列表在 zjy2 上
  DESIGN_LIST: '/course/courseDesign/getDesignList',
  CELL_LIST: '/course/courseDesign/getCellList',
  COMPLETED: '/course/studyRecord/completed/courseware',
  REPORT: '/course/studyRecord',
};

const ZJY2 = 'https://zjy2.icve.com.cn/prod-api';

export const DOMAIN_SPECS = {
  spoc: {
    key: 'spoc',
    label: 'SPOC / 职教云课堂',
    short: 'SPOC',
    shape: 'spoc',
    origin: 'https://zjy2.icve.com.cn',
    baseUrl: env.ICVE_SPOC_BASE || 'https://zjy2.icve.com.cn/prod-api',
    passLoginUrl: 'https://zjy2.icve.com.cn/prod-api/auth/passLogin',
    loginUrl: env.ICVE_SPOC_LOGIN_URL || 'https://zjyw.icve.com.cn/#/loginPage?businessSource=2',
    progressKind: PROGRESS_KIND.RECORD,
    ep: { ...SPOC_SHAPE },
    query: { COURSES: { pageNum: 1, pageSize: 100 } },
  },

  mooc: {
    key: 'mooc',
    label: 'MOOC 学院',
    short: 'MOOC',
    shape: 'mooc',
    origin: 'https://ai.icve.com.cn',
    baseUrl: env.ICVE_MOOC_BASE || 'https://ai.icve.com.cn/prod-api',
    listBaseUrl: ZJY2,                                     // 课程列表在 zjy2
    passLoginUrl: 'https://ai.icve.com.cn/prod-api/auth/passLogin',
    passLoginFallback: 'https://mooc.icve.com.cn/prod-api/auth/passLogin',
    loginUrl: env.ICVE_MOOC_LOGIN_URL || 'https://mooc.icve.com.cn/#/loginPage',
    progressKind: PROGRESS_KIND.RECORD,
    /** ai 域要额外三个头才认（见 ZjyDomain / StudyService.postJson） */
    aiBusiness: true,
    ep: { ...MOOC_SHAPE },
    query: { COURSES: { pageNum: 1, pageSize: 9999, selectType: 0, courseType: 0 } },
  },

  resource: {
    key: 'resource',
    label: '资源库',
    short: '资源库',
    shape: 'spoc',
    origin: 'https://zyk.icve.com.cn',
    baseUrl: env.ICVE_RESOURCE_BASE || 'https://zyk.icve.com.cn/prod-api',
    passLoginUrl: 'https://zyk.icve.com.cn/prod-api/auth/passLogin',
    loginUrl: env.ICVE_SPOC_LOGIN_URL || 'https://zjyw.icve.com.cn/#/loginPage?businessSource=2',
    referer: 'https://zyk.icve.com.cn/icve-study/courseDetailed',
    progressKind: PROGRESS_KIND.RECORD,
    ep: {
      ...SPOC_SHAPE,
      COURSES: env.ICVE_EP_RES_COURSES || '/teacher/courseInfoStudent/myCourseList',
    },
    query: { COURSES: { pageNum: 1, pageSize: 9999 } },
    unverified: ['TREE', 'REPORT', 'DISCUSS_LIST', 'DISCUSS_REPLY'],
  },
};

/** key 别名：平台侧/历史叫法都收进来，避免对不上 */
const DOMAIN_ALIASES = {
  zyk: 'resource',
  ai: 'mooc',
  zjy2: 'spoc',
};

const ALL_DOMAINS = Object.keys(DOMAIN_SPECS);

export const DOMAIN_KEYS = ALL_DOMAINS;

/** SSO 统一登录域：账号密码登录 + 用户资料都从这里走 */
const SSO_BASE = env.ICVE_SSO_BASE || 'https://sso.icve.com.cn/prod-api';
const SSO_USER_INFO = '/user/userInfo';
const SSO_LOGIN = '/data/userLoginV2';

/**
 * 官方滑块的场景参数（阿里云验证码）。
 * 这两个值不是编的：官方前端 sso.icve.com.cn 的登录组件里就是它们，
 * App 侧只需要把 SDK 拉起来、弹出来让用户自己滑，拿到 captchaVerifyParam 交给登录接口。
 */
export const CAPTCHA = {
  script: env.ICVE_CAPTCHA_SRC || 'https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js',
  region: 'cn',
  prefix: env.ICVE_CAPTCHA_PREFIX || '106eu7',
  sceneId: env.ICVE_CAPTCHA_SCENE || 'e7gyz100',
};

/** 看起来像 JWT 就是 access_token，否则当成 loginToken 去换 */
const isJwt = (t) => /^[\w-]+\.[\w-]+\.[\w-]*$/.test(String(t || ''));

/** 解 JWT 的 payload（access_token 里就带着用户信息） */
function decodeJwt(token) {
  try {
    const parts = String(token).split('.');
    if (parts.length < 2) return {};
    const json = base64ToUtf8(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(json);
  } catch {
    return {};
  }
}

/** 宽松取数组：真实接口的列表有时在 rows，有时在 data.list，有时就在 data —— 全试一遍 */
function pickArray(root) {
  if (root == null) return [];
  if (Array.isArray(root)) return root;
  const cands = [
    root.rows, root.list, root.records,
    root.data?.rows, root.data?.list, root.data?.records, root.data?.data,
    root.data?.data?.records, root.data?.data?.list,
    root.result?.rows, root.result?.list, root.result?.records,
    root.data,
  ];
  for (const c of cands) if (Array.isArray(c)) return c;
  return [];
}

const str = (node, ...fields) => {
  for (const f of fields) {
    const v = node?.[f];
    if (v !== undefined && v !== null && String(v).trim() !== '' && String(v) !== 'null') return String(v).trim();
  }
  return '';
};
const num = (node, fallback, ...fields) => {
  const s = str(node, ...fields);
  if (!s) return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : fallback;
};

export class IcveAdapter extends BaseAdapter {
  static platform = 'icve';
  static label = '智慧职教';
  static defaultBaseUrl = DOMAIN_SPECS.spoc.baseUrl;
  static needsCaptcha = true;      // 滑块在官方页面里过，App 不碰
  static domains = ALL_DOMAINS;
  static domainSpecs = DOMAIN_SPECS;

  constructor(opts = {}) {
    super({
      ...opts,
      config: {
        ...opts.config,
        baseUrl: opts.config?.baseUrl || DOMAIN_SPECS[opts.config?.domain || 'spoc'].baseUrl,
      },
    });
    this.userName = this.account.username || '';
    this.primaryDomain = this.config.domain || this.account.session?.domain || 'spoc';
    if (!DOMAIN_SPECS[this.primaryDomain]) this.primaryDomain = 'spoc';

    /** SSO 的第一段凭证（换 access_token 用） */
    this.loginToken = this.account.session?.loginToken || '';

    this.domains = structuredClone(DOMAIN_SPECS);
    for (const [k, v] of Object.entries(this.config.domainBaseUrls || {})) {
      if (!v) continue;
      const known = this.domains[k];
      /**
       * 只认当前支持的板块。
       *
       * 老账号的本地存档里可能留着已经被删掉的板块（比如数字教材 `digital` / `hep`），
       * 早先这里会给不认识的 key 现场捏一个板块出来 —— 结果同步日志里就会冒出
       * 「digital 同步失败」这种来自旧存档的幽灵失败。现在直接忽略。
       */
      if (!known) continue;
      const origin = String(v).replace(/\/+$/, '');
      // 覆盖 baseUrl 时 passLogin 也要跟着走同一个源，否则登录会打到真实平台去
      this.domains[k] = { ...known, baseUrl: v, listBaseUrl: v, passLoginUrl: `${origin}/auth/passLogin`, passLoginFallback: undefined };
    }
    // 端点路径覆盖（本地自测用）
    for (const [k, ep] of Object.entries(this.config.epOverrides || {})) {
      if (this.domains[k] && ep) this.domains[k].ep = { ...this.domains[k].ep, ...ep };
    }
    this.domainKeys = Object.keys(this.domains);

    /** 每个板块各自的 access_token（Bearer）；同样把已删板块的残留滤掉 */
    this.accessTokens = {};
    for (const [k, v] of Object.entries(this.account.session?.accessTokens || {})) {
      if (this.domains[k] && v) this.accessTokens[k] = v;
    }
    this.logins = {};
    for (const [k, v] of Object.entries(this.account.session?.logins || {})) {
      if (this.domains[k]) this.logins[k] = v;
    }
    this.profile = this.account.session?.profile || null;

    /** SSO 域也可以被指向 mock（本地自测用） */
    this.ssoBase = this.config.ssoBase || SSO_BASE;

    this.clients = new Map();
    for (const d of this.domainKeys) {
      this.clients.set(d, this.#makeClient(d, this.account.session?.domains?.[d]));
    }
  }

  /* ------------------------------------------------------------- 基础设施 */

  /** 某个板块的 Bearer */
  tokenOf(domain = this.primaryDomain) {
    return this.accessTokens[domain] || this.accessTokens[this.primaryDomain] || '';
  }

  #extraHeaders(domain) {
    const cfg = this.domains[domain] || {};
    const h = {};
    if (cfg.referer) h.referer = cfg.referer;
    const token = this.tokenOf(domain);
    if (cfg.aiBusiness && token) {
      // ai.icve.com.cn 除了 Authorization 还要这两个头
      h.Token = `Inco-${token}`;
      h['X-AI-Token'] = `Bearer ${token}`;
    }
    return h;
  }

  #makeClient(domain, snapshot = null) {
    const cfg = this.domains[domain];
    if (!cfg) throw new Error(`未知的板块: ${domain}`);
    const token = this.tokenOf(domain);
    return new HttpClient({
      baseUrl: cfg.baseUrl,
      jar: CookieJar.fromJSON(snapshot?.jar),
      qps: Number(this.config.qps || 3),
      defaultHeaders: {
        ...(this.config.headers || {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...this.#extraHeaders(domain),
      },
    });
  }

  client(domain = this.primaryDomain) {
    const d = domain || this.primaryDomain;
    if (!this.clients.has(d)) this.clients.set(d, this.#makeClient(d));
    return this.clients.get(d);
  }

  /** 列表接口可能挂在另一个域上（MOOC 就是） */
  listClient(domain = this.primaryDomain) {
    const cfg = this.domains[domain || this.primaryDomain];
    if (!cfg?.listBaseUrl || cfg.listBaseUrl === cfg.baseUrl) return this.client(domain);
    const key = `${domain}:list`;
    if (!this.clients.has(key)) {
      const token = this.tokenOf(domain);
      this.clients.set(key, new HttpClient({
        baseUrl: cfg.listBaseUrl,
        jar: CookieJar.fromJSON(this.account.session?.domains?.[domain]?.jar),
        qps: Number(this.config.qps || 3),
        defaultHeaders: {
          ...(this.config.headers || {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      }));
    }
    return this.clients.get(key);
  }

  cfg(domain = this.primaryDomain) {
    return this.domains[domain || this.primaryDomain];
  }
  ep(domain = this.primaryDomain) {
    return this.cfg(domain).ep;
  }
  isLoggedIn(domain) {
    return !!this.tokenOf(domain);
  }

  serializeSession() {
    const domains = {};
    for (const [d, c] of this.clients) {
      if (d.includes(':')) continue;
      domains[d] = c.snapshot();
    }
    return {
      domain: this.primaryDomain,
      domains,
      loginToken: this.loginToken,
      accessTokens: this.accessTokens,
      logins: this.logins,
      profile: this.profile,
      uid: this.uid,
      savedAt: Date.now(),
    };
  }

  /**
   * 统一断言接口成功。
   * 关键：登录态失效时平台仍返回 HTTP 200，只是 body 里 code=401/500 ——
   * 不检查就会被当成「0 门课程」蒙混过去。
   */
  #assertOk(data, label) {
    if (data === null || data === undefined) throw new Error(`${label}：接口返回为空`);
    if (typeof data === 'object') {
      const code = Number(data.code ?? 200);
      if (code === 401 || code === 403) {
        const err = new Error(`${label}：${data.msg || '登录已失效'}`);
        err.tokenExpired = true;
        throw err;
      }
      if (code === 500 || data.success === false) throw new Error(`${label}：${data.msg || '接口返回失败'}`);
    }
    return data;
  }

  /* --------------------------------------------------------------- 登录 */

  /**
   * 账号密码登录（**App 的主路径**）。
   *
   * 滑块不在 App 里画 —— 那是阿里云托管的行为验证组件，由界面弹出官方滑块让用户自己滑，
   * 滑过之后拿到 `captchaVerifyParam`，连同账号密码一起交给 SSO 换 loginToken。
   *
   * @param {{username:string, password:string, captchaVerifyParam:string, sceneId?:string}} creds
   */
  async loginByPassword({ username, password, captchaVerifyParam, sceneId = CAPTCHA.sceneId, deviceId = '' } = {}) {
    const name = String(username || '').trim();
    const pass = String(password || '');
    if (!name || !pass) throw new Error('请输入账号和密码');
    if (!captchaVerifyParam) throw new Error('请先完成安全验证');

    this.userName = name;
    let data;
    try {
      data = await new HttpClient({ baseUrl: this.ssoBase, qps: 4 }).post(SSO_LOGIN, {
        headers: { origin: 'https://sso.icve.com.cn', referer: 'https://sso.icve.com.cn/' },
        body: {
          type: 1,
          userName: name,
          password: pass,
          webPageSource: 1,
          captchaVerifyParam: String(captchaVerifyParam).trim(),
          sceneId,
          ...(deviceId ? { deviceId } : {}),
        },
      });
    } catch (err) {
      throw new Error(`登录请求失败：${err?.message || err}`);
    }

    if (Number(data?.code ?? -1) !== 200) {
      const msg = data?.msg || data?.message || data?.data?.notAllowLoginMsg || '账号或密码错误';
      const err = new Error(msg);
      if (/captcha|验证码|人机验证|f019/i.test(String(msg)) || /captcha/i.test(JSON.stringify(data || {}))) {
        err.captchaExpired = true;
      }
      if (/密码|账号|用户不存在|锁定|冻结/.test(msg)) err.badCredential = true;
      throw err;
    }

    const loginToken = str(data?.data || {}, 'token') || str(data || {}, 'token');
    if (!loginToken) throw new Error('平台没有返回登录凭证');

    const exchanged = await this.useLoginToken(loginToken);
    return { loginToken, exchanged, profile: await this.fetchUserInfo().catch(() => null) };
  }

  /**
   * 用 loginToken（SSO 第一段）逐个板块换 access_token。
   * 这是账号密码登录之后的第二步。
   */
  async useLoginToken(loginToken) {
    this.loginToken = String(loginToken || '').trim();
    if (!this.loginToken) throw new Error('登录凭证为空');
    const results = {};
    for (const d of this.domainKeys) results[d] = await this.#passLogin(d);
    this.#rebuildClients();
    const info = await this.fetchUserInfo().catch(() => null);
    if (info) this.profile = { ...(this.profile || {}), ...info };
    return results;
  }

  /**
   * 用现成凭证建会话（内嵌官方页 / 手粘 token 的兜底路径）。
   * 传进来的可能是 loginToken，也可能是 access_token（JWT），这里自己分辨。
   */
  async useCredential(credential) {
    const raw = String(credential || '').trim().replace(/^Bearer\s+/i, '');
    if (!raw) throw new Error('登录凭证为空');

    if (isJwt(raw)) {
      // 已经是 access_token：四个板块都先按它试（平台是 SSO）
      this.accessTokens = Object.fromEntries(this.domainKeys.map((d) => [d, raw]));
      this.loginToken = '';
      this.#rebuildClients();
      this.profile = { ...(this.profile || {}), ...this.#profileFromJwt(raw) };
      this.uid = this.uid || str(decodeJwt(raw), 'sub', 'userId', 'user_id', 'id');
      return Object.fromEntries(this.domainKeys.map((d) => [d, { ok: true, via: 'access_token' }]));
    }
    return this.useLoginToken(raw);
  }

  /** 兼容旧调用名 */
  async useToken(token) {
    return this.useCredential(token);
  }

  /** loginToken → 该板块的 access_token */
  async #passLogin(domain) {
    const cfg = this.cfg(domain);
    const urls = [cfg.passLoginUrl, cfg.passLoginFallback].filter(Boolean);
    const errors = [];
    for (const url of urls) {
      try {
        const base = url.replace(/\/auth\/passLogin.*$/, '');
        const data = await new HttpClient({ baseUrl: base, qps: 4 }).get('/auth/passLogin', {
          query: { token: this.loginToken },
        });
        const access = str(data?.data || {}, 'access_token');
        if (Number(data?.code ?? 200) === 200 && access) {
          this.accessTokens[domain] = access;
          this.logins[domain] = { uid: this.uid || '', at: Date.now(), via: 'passLogin' };
          return { ok: true, via: url, accessToken: access };
        }
        errors.push(`${url} → ${data?.msg || data?.message || '没有返回 access_token'}`);
      } catch (err) {
        errors.push(`${url} → ${err?.message || err}`);
      }
    }
    return { ok: false, error: errors[0] || '换取 access_token 失败', errors };
  }

  #rebuildClients() {
    this.clients = new Map();
    for (const d of this.domainKeys) {
      this.clients.set(d, this.#makeClient(d, this.account.session?.domains?.[d]));
    }
  }

  /* ------------------------------------------------------------- 用户信息 */

  #profileFromJwt(token) {
    const p = decodeJwt(token);
    const inner = p.userInfo || {};
    return {
      name: str(p, 'nickName', 'userName', 'realName', 'name') || str(inner, 'nickName', 'userName', 'realName', 'name'),
      school: str(p, 'schoolName', 'deptName', 'orgName') || str(inner, 'schoolName', 'deptName', 'orgName'),
      studentNo: str(p, 'userName', 'studentNo', 'stuNo', 'account') || str(inner, 'userName', 'studentNo', 'stuNo'),
      uid: str(p, 'sub', 'userId', 'user_id', 'id') || str(inner, 'userId', 'user_id', 'id'),
    };
  }

  /** 有 loginToken 时用 SSO 的 userInfo（字段最全），否则退回解 JWT */
  async fetchUserInfo() {
    if (!this.loginToken) {
      const token = this.tokenOf();
      if (!token) return null;
      const p = this.#profileFromJwt(token);
      this.uid = this.uid || p.uid;
      return p;
    }
    try {
      const data = await new HttpClient({ baseUrl: this.ssoBase, qps: 4 }).post(SSO_USER_INFO, {
        query: { token: this.loginToken },
        headers: { authorization: `Bearer ${this.loginToken}` },
        body: {},
      });
      const u = data?.data && typeof data.data === 'object' ? data.data : {};
      const p = {
        name: str(u, 'nickName', 'realName', 'userName', 'name', 'nickname'),
        school: str(u, 'schoolName', 'deptName', 'orgName', 'school'),
        studentNo: str(u, 'userName', 'studentNo', 'stuNo', 'account'),
        uid: str(u, 'userId', 'id', 'user_id', 'sub'),
      };
      this.uid = this.uid || p.uid;
      return p;
    } catch {
      const p = this.#profileFromJwt(this.tokenOf());
      return p.name || p.studentNo ? p : null;
    }
  }

  async getUserInfo({ domain = null } = {}) {
    const d = domain || this.primaryDomain;
    const info = await this.fetchUserInfo();
    if (!info || (!info.name && !info.studentNo)) {
      const err = new Error(`${this.cfg(d).label}：拿不到用户信息，登录可能已失效`);
      err.tokenExpired = true;
      throw err;
    }
    this.profile = { ...(this.profile || {}), ...info };
    return { ...this.profile, uid: this.uid };
  }

  /* ----------------------------------------------------------- 课程列表 */

  /** 真实课程对象：SPOC 的 courseId/courseInfoId/classId 三个都要，缺一个提交就失败 */
  #mapCourse(item, domain) {
    const cfg = this.cfg(domain);
    const courseId = str(item, 'courseId', 'moocCourseId', 'courseCode', 'resourceCourseId', 'id');
    let courseInfoId = str(item, 'courseInfoId', 'moocCourseInfoId', 'courseOpenId', 'resourceCourseInfoId', 'id');
    if (cfg.shape === 'mooc' && !courseInfoId) courseInfoId = str(item, 'id');
    const classId = str(item, 'classId', 'openClassId', 'teachClassId');
    const title =
      str(item, 'courseName', 'courseInfoName', 'courseTitle', 'moocCourseName', 'name', 'title', 'resourceName') ||
      str(item.courseInfo || {}, 'courseName', 'name', 'title') ||
      str(item.course || {}, 'courseName', 'name', 'title') ||
      '未命名课程';
    const className =
      str(item, 'className', 'classTitle', 'openClassName', 'teachClassName', 'courseClassName') ||
      str(item.classInfo || {}, 'className', 'name') || '';
    const teacher =
      str(item, 'presidingTeacher', 'teacherName', 'teacher', 'teacherNames', 'author') ||
      str(item.teacherInfo || {}, 'teacherName', 'name') || '';
    const percent = Math.max(0, Math.min(100, num(item, 0, 'studySpeed', 'progress', 'studyProgress', 'learnProgress', 'finishedRate')));
    return {
      courseId: courseId || courseInfoId,
      courseInfoId,
      clazzId: classId,
      classId,
      title,
      className,
      teacher,
      lessonCount: num(item, 0, 'cellCount', 'nodeCount', 'chapterCount', 'resourceTotal'),
      percent,
      domain,
      domainLabel: cfg.label,
      progressKind: cfg.progressKind,
      raw: item,
    };
  }

  async listCourses({ domain = null } = {}) {
    const d = domain || this.primaryDomain;
    const cfg = this.cfg(d);
    if (!cfg.ep.COURSES) {
      // 没有课程列表路径就直说，不猜一个路径糊出个「0 门课」
      throw new Error(`${cfg.label} 的课程列表路径还没校准`);
    }
    const data = await this.listClient(d).get(cfg.ep.COURSES, { query: cfg.query?.COURSES || { pageNum: 1, pageSize: 100 } });
    this.#assertOk(data, `${cfg.label} 课程列表`);
    return pickArray(data).map((x) => this.#mapCourse(x, d));
  }

  /** 所有板块一起拉，返回 { byDomain, courses, errors } */
  async listAllCourses() {
    const byDomain = {};
    const errors = [];
    const courses = [];
    for (const d of this.domainKeys) {
      try {
        const list = await this.listCourses({ domain: d });
        byDomain[d] = { domain: d, label: this.cfg(d).label, progressKind: this.cfg(d).progressKind, list };
        courses.push(...list);
      } catch (err) {
        byDomain[d] = { domain: d, label: this.cfg(d).label, list: [], error: String(err?.message || err) };
        errors.push({ domain: d, error: String(err?.message || err) });
      }
    }
    return { byDomain, courses, errors };
  }

  /* ------------------------------------------------------------- 章节树 */

  /**
   * 官方刷课流程（**照搬自家后端 StudyService 的实现，一步不改**）。
   *
   *   SPOC：三层递归取课件 → 已完成(speed>=100)跳过 → AES 加密提交 → 二次验证 → 讨论
   *   MOOC：completed 清单 → design/cell 树 → 跳过作业/考试/测验/文件夹/讨论
   *         → 明文提交 → 二次验证
   *
   * 引擎不再自己发明分批上报那套：真实平台就是「一个课件交一条记录」。
   */
  async brushCourseware({ courseRef, options = {}, report = () => {}, signal, gate } = {}) {
    const domain = courseRef.domain || this.primaryDomain;
    const cfg = this.cfg(domain);
    const req = {
      courseId: courseRef.courseId,
      courseInfoId: courseRef.courseInfoId || courseRef.courseId,
      classId: courseRef.classId || courseRef.clazzId || '',
      domain,
    };
    const counter = { total: 0, completed: 0, success: 0, fail: 0, skipped: 0, verified: 0, pending: 0, discussSuccess: 0, discussFail: 0 };
    const submitted = [];
    const say = (msg) => report(`[${cfg.label}] ${courseRef.title ? `《${courseRef.title}》` : req.courseId} ${msg}`);
    const stop = async () => {
      signal?.throwIfAborted();
      if (gate?.paused) {
        say('⏸ 已暂停');
        await gate.waitIfPaused();
        signal?.throwIfAborted();
        say('▶ 已继续');
      }
    };

    if (cfg.shape === 'mooc') {
      say('进入 MOOC 模式');
      const startedAt = Date.now();
      const completedIds = await this.#moocCompletedIds(req);
      const leaves = await this.#moocLeaves(req);
      say(`获取到 ${leaves.length} 个课件节点`);

      let index = 0;
      for (const item of leaves) {
        await stop();
        index++;
        const id = str(item, 'id', 'sourceId', 'coursewareId');
        const type = this.#resourceType(item);
        const name = this.#resourceName(item, id);
        counter.total++;
        if (completedIds.has(id)) { counter.completed++; continue; }
        if (this.#shouldSkipMooc(item)) {
          counter.skipped++;
          say(`跳过非课件节点：[${type}] ${name}`);
          continue;
        }
        const itemAt = Date.now();
        say(`开始提交（${index}/${leaves.length}）：[${type}] ${name}`);
        try {
          await this.#submitMoocRecord(req, item);
          counter.success++;
          submitted.push({ id, type, name });
          say(`提交成功（${index}/${leaves.length}）：[${type}] ${name}（${Date.now() - itemAt}ms）`);
        } catch (err) {
          counter.fail++;
          say(`提交失败（${index}/${leaves.length}）：[${type}] ${name} - ${err.message}`);
        }
        await this.#pace(options, signal);
      }
      say(`MOOC 处理完成，共耗时 ${Date.now() - startedAt}ms`);
      await this.#verify(req, submitted, counter, say, 'mooc');
    } else {
      say('进入 SPOC 模式');
      const items = await this.#spocItems(req);
      say(`共 ${items.length} 个课件`);
      for (const item of items) {
        await stop();
        const id = str(item, 'id', 'sourceId', 'coursewareId');
        const type = this.#resourceType(item);
        const name = this.#resourceName(item, id);
        counter.total++;
        if (this.#isSpocComplete(item)) { counter.completed++; continue; }
        try {
          await this.#submitSpocRecord(req, item);
          counter.success++;
          submitted.push({ id, type, name });
          say(`提交成功：[${type}] ${name}`);
        } catch (err) {
          counter.fail++;
          say(`提交失败：[${type}] ${name} - ${err.message}`);
        }
        await this.#pace(options, signal);
      }
      await this.#verify(req, submitted, counter, say, 'spoc');
      // 讨论是**用户勾了才发**（discussEnabled），默认不动
      if (options.discussEnabled && cfg.ep.DISCUSS_LIST) await this.#runDiscuss(req, counter, say, options);
    }

    say(`统计：总计 ${counter.total}，原本已完成 ${counter.completed}，提交成功 ${counter.success}，`
      + `提交失败 ${counter.fail}，跳过 ${counter.skipped}，二次验证通过 ${counter.verified}，等待官方同步 ${counter.pending}`);
    return counter;
  }

  /** 批次之间的人味节奏（他们的实现是串行直发，这里只加一点抖动，倍率越高越短） */
  async #pace(options, signal) {
    const { paceMs = [400, 1200], speed = 1 } = options;
    if (!paceMs || !paceMs[1]) return;
    const wait = Math.round((paceMs[0] + Math.random() * Math.max(1, paceMs[1] - paceMs[0])) / Math.max(speed, 0.1));
    await sleep(Math.max(60, wait), signal);
  }

  /* --------------------------------------------------------------- 课件 */

  /** SPOC：三层递归 /spoc/courseDesign/study/record（level 1/2/3） */
  async #spocItems({ courseId, courseInfoId, classId, domain }) {
    const cfg = this.cfg(domain);
    const level = async (parentId, lv) => {
      const data = await this.client(domain).get(this.ep(domain).TREE, {
        query: { courseId, courseInfoId, parentId, level: lv, classId },
      });
      // 必须断言：否则平台报错会被 pickArray 吃掉，变成"0 个课件"这种假成功
      this.#assertOk(data, `${cfg.label} 章节列表`);
      return pickArray(data);
    };
    const leaves = [];
    const collect = (nodes) => {
      for (const item of nodes || []) {
        if (this.#fileType(item) === '文件夹') {
          collect(item.children || []);
        } else if (item.examId === undefined || item.examId === null || item.examId === '') {
          leaves.push(item);
        }
      }
    };
    for (const a of await level('0', 1)) {
      for (const b of await level(str(a, 'id'), 2)) {
        collect(await level(str(b, 'id'), 3));
      }
    }
    return leaves;
  }

  /** SPOC：已完成判定 —— speed / progress / studyProgress 任一 >= 100 */
  #isSpocComplete(item) {
    return num(item, 0, 'speed', 'progress', 'studyProgress') >= 100;
  }

  /** MOOC：已完成的课件 id 清单 */
  async #moocCompletedIds({ courseId, courseInfoId, domain }) {
    const data = await this.client(domain).get(this.ep(domain).COMPLETED, { query: { courseInfoId, courseId } });
    const ids = new Set();
    for (const item of pickArray(data)) {
      const id = typeof item === 'object' && item !== null
        ? str(item, 'id', 'sourceId', 'coursewareId')
        : String(item || '').trim();
      if (id) ids.add(id);
    }
    return ids;
  }

  /** MOOC：design → cell → 递归 children，叶子挂 parentId */
  async #moocLeaves({ courseId, courseInfoId, domain }) {
    const ep = this.ep(domain);
    const client = this.client(domain);
    const designs = pickArray(await client.get(ep.DESIGN_LIST, { query: { courseInfoId, courseId } }));
    const leaves = [];
    const collect = (node, parentId) => {
      const children = Array.isArray(node.children) ? node.children : [];
      if (children.length) {
        for (const child of children) collect(child, str(node, 'id') || parentId);
        return;
      }
      leaves.push({ ...node, parentId });
    };
    for (const design of designs) {
      const cells = pickArray(await client.get(ep.CELL_LIST, {
        query: { courseInfoId, courseId, parentId: str(design, 'id') },
      }));
      for (const cell of cells) collect(cell, str(design, 'id'));
    }
    return leaves;
  }

  /** MOOC：作业/考试/测验/子节点/文件夹/讨论都不是课件 */
  #shouldSkipMooc(item) {
    return ['作业', '考试', '测验', '子节点', '文件夹', '讨论'].includes(this.#fileType(item));
  }

  #fileType(item) {
    return str(item, 'fileType', 'resourceType', 'type').trim();
  }

  /** 课件类型：优先看文件名后缀，其次看 fileType */
  #resourceType(item) {
    const KNOWN = ['ZIP', 'RAR', '7Z', 'TXT', 'PPT', 'PPTX', 'DOC', 'DOCX', 'PDF', 'XLS', 'XLSX', 'MP3', 'MP4', 'AVI', 'MOV', 'WMV', 'HTML', 'HTM', 'JPG', 'JPEG', 'PNG', 'GIF'];
    for (const field of ['fileName', 'name', 'title', 'url', 'fileUrl', 'filePath']) {
      const m = /\.([a-zA-Z0-9]{1,8})(?:[?#].*)?$/.exec(str(item, field));
      if (m && KNOWN.includes(m[1].toUpperCase())) return m[1].toUpperCase();
    }
    const raw = this.#fileType(item);
    if (!raw) return '其他';
    const upper = raw.toUpperCase();
    for (const ext of KNOWN) if (upper === ext || upper.includes(ext)) return ext;
    return raw.length > 12 ? raw.slice(0, 12) : raw;
  }

  #resourceName(item, fallbackId) {
    return str(item, 'name', 'title', 'fileName') || fallbackId || '课件';
  }

  #isMoocImageType(type) {
    return ['IMG', 'IMAGE', 'PIC', 'PICTURE', 'PHOTO'].includes(String(type || '').toUpperCase());
  }

  /* --------------------------------------------------------- 进度上报 */

  /** SPOC：{"param": URLEncode(AES-ECB(JSON, md5(token)[0:16]))}，数值官方就是固定 999 */
  async #submitSpocRecord({ courseInfoId, classId, domain }, item) {
    const cfg = this.cfg(domain);
    const token = this.tokenOf(domain);
    if (!token) throw new Error('没有 access_token，请重新登录');
    const plain = {
      courseInfoId,
      classId,
      studyTime: 999,
      sourceId: str(item, 'id', 'sourceId', 'coursewareId'),
      totalNum: 999,
      actualNum: 999,
      lastNum: 999,
    };
    const data = await this.client(domain).post(cfg.ep.REPORT, {
      headers: { 'content-type': 'application/json;charset=UTF-8' },
      body: spocParam(token, plain),
      rawBody: true,
    });
    this.#assertOk(data, `${cfg.label} 学习记录`);
    return data;
  }

  /** MOOC：明文 JSON，三个数值填总时长；ai 域额外带头 */
  async #submitMoocRecord({ courseId, courseInfoId, classId, domain }, item) {
    const cfg = this.cfg(domain);
    const token = this.tokenOf(domain);
    const type = this.#resourceType(item);
    const imageLike = this.#isMoocImageType(type);
    const total = imageLike ? 1 : Math.max(1200, num(item, 1200, 'videoTime', 'duration'));
    const studyDuration = imageLike ? Math.max(30, num(item, 60, 'videoTime', 'duration', 'studyTime')) : total;
    const payload = {
      actualNum: total,
      courseId,
      courseInfoId,
      id: uuid().toUpperCase(),
      lastNum: total,
      params: {},
      resourceTotalNum: total,
      sourceId: str(item, 'id'),
      speed: 100,
      studentId: str(decodeJwt(token), 'sub', 'userId', 'user_id', 'id'),
      studyDuration,
      totalNum: total,
    };
    if (classId) payload.classId = classId;
    const data = await this.client(domain).post(cfg.ep.REPORT, { body: payload });
    this.#assertOk(data, `${cfg.label} 学习记录`);
    return data;
  }

  /** 二次验证：等官方同步一下，再回读一次确认真的写进去了 */
  async #verify(req, submitted, counter, say, shape) {
    if (!submitted.length) return;
    await sleep(700);
    try {
      const done = shape === 'mooc'
        ? await this.#moocCompletedIds(req)
        : new Set((await this.#spocItems(req)).filter((i) => this.#isSpocComplete(i)).map((i) => str(i, 'id', 'sourceId', 'coursewareId')));
      for (const s of submitted) {
        if (done.has(s.id)) counter.verified++;
        else counter.pending++;
      }
      say(`${shape === 'mooc' ? 'MOOC' : 'SPOC'} 二次验证：已确认 ${counter.verified}，等待官方同步 ${counter.pending}`);
    } catch {
      counter.pending += submitted.length;
      say('二次验证暂不可用，已提交课件标记为等待官方同步');
    }
  }

  /* ------------------------------------------------------------- 讨论 */

  /** 讨论：先列话题，再逐个回帖（跟自家后端 runDiscuss 一致） */
  async #runDiscuss({ courseId, courseInfoId, classId, domain }, counter, say, options) {
    const content = String(options.discussText || '').trim() || '好';
    let topics;
    try {
      topics = await this.listDiscussions({ courseId, courseInfoId, classId, domain });
    } catch (err) {
      say(`讨论话题拉取失败：${err.message}`);
      return;
    }
    if (!topics.length) {
      say('该课程暂无讨论话题');
      return;
    }
    for (const topic of topics) {
      try {
        await this.postDiscussion({
          courseId,
          lessonId: topic.id,
          content,
          extra: { domain, courseInfoId, classId, typeId: topic.discussType },
        });
        counter.discussSuccess++;
        say(`讨论回复成功：${content.length > 20 ? content.slice(0, 20) + '...' : content}`);
      } catch (err) {
        counter.discussFail++;
        say(`讨论回复失败：${err.message}`);
      }
    }
  }

  /**
   * 交一条学习记录（一个课件一次）。
   * @param {{courseId, lessonId, extra}} args
   */
  async reportProgress({ courseId, lessonId, extra = {} }) {
    const d = extra.domain || this.primaryDomain;
    const cfg = this.cfg(d);
    const req = {
      courseId,
      courseInfoId: extra.courseInfoId || this.config.courseInfoId || '',
      classId: extra.classId || extra.clazzId || this.config.classId || '',
      courseInfoName: '',
      domain: d,
    };
    const raw = extra.lesson?.raw || { id: lessonId };
    const data = cfg.shape === 'mooc'
      ? await this.#submitMoocRecord(req, { ...raw, id: lessonId })
      : await this.#submitSpocRecord(req, { ...raw, id: lessonId });
    return { playedSeconds: 999, kind: PROGRESS_KIND.RECORD, domain: d, raw: data };
  }

  /** 话题列表（SPOC 形状） */
  async listDiscussions({ courseId, courseInfoId, classId, domain = null } = {}) {
    const d = domain || this.primaryDomain;
    const cfg = this.cfg(d);
    if (!cfg.ep.DISCUSS_LIST) return [];
    const data = await this.client(d).get(cfg.ep.DISCUSS_LIST, {
      query: { pageNum: 1, pageSize: 9999, orderValue: 1, courseInfoId, classId, courseId },
    });
    this.#assertOk(data, `${cfg.label} 讨论列表`);
    return pickArray(data).map((t) => ({
      id: str(t, 'id', 'discussId', 'topicId'),
      title: str(t, 'title', 'name', 'content'),
      discussType: str(t, 'discussType', 'type'),
      replyCount: num(t, 0, 'replyCount', 'commentCount'),
      replied: t.isReply === true || t.studentIsReply === true || num(t, 0, 'myReplyCount', 'studentReplyCount') > 0,
      raw: t,
    })).filter((t) => t.id);
  }

  /** 回一条话题：replyId = 话题 id，typeId = discussType */
  async postDiscussion({ courseId, lessonId, content, title = '', extra = {} }) {
    const d = extra.domain || this.primaryDomain;
    const cfg = this.cfg(d);
    const text = String(content || '').trim();
    if (!text) throw new Error('讨论内容为空');
    const payload = {
      content: text,
      courseInfoId: extra.courseInfoId || this.config.courseInfoId || '',
      classId: extra.classId || extra.clazzId || this.config.classId || '',
      courseId,
      replyId: lessonId,
      typeId: extra.typeId ?? str(extra.lesson?.raw || {}, 'discussType', 'type'),
    };
    const data = await this.client(d).post(cfg.ep.DISCUSS_REPLY, { body: payload });
    this.#assertOk(data, `${cfg.label} 讨论回复`);
    return { content: text, raw: data };
  }

  /**
   * 章节/课件清单（给界面预览用；刷课走上面的 brushCourseware）。
   */
  async getCourseDetail(courseId, { domain = null, courseInfoId = '', classId = '' } = {}) {
    const d = domain || this.primaryDomain;
    const cfg = this.cfg(d);
    const req = { courseId, courseInfoId: courseInfoId || courseId, classId, domain: d };

    if (cfg.shape === 'mooc') {
      const completed = await this.#moocCompletedIds(req).catch(() => new Set());
      const leaves = await this.#moocLeaves(req);
      const lessons = leaves.filter((i) => !this.#shouldSkipMooc(i)).map((i) => ({
        lessonId: str(i, 'id', 'sourceId', 'coursewareId'),
        title: this.#resourceName(i, str(i, 'id')),
        kind: PROGRESS_KIND.RECORD,
        duration: num(i, 1200, 'videoTime', 'duration'),
        totalPages: 0,
        progress: completed.has(str(i, 'id')) ? 1 : 0,
        required: true,
        raw: i,
      })).filter((l) => l.lessonId);
      return { courseId, ...req, domainLabel: cfg.label, progressKind: cfg.progressKind, lessons, raw: { clazzId: classId } };
    }

    const items = await this.#spocItems(req);
    const lessons = items.map((i) => ({
      lessonId: str(i, 'id', 'sourceId', 'coursewareId'),
      title: this.#resourceName(i, str(i, 'id')),
      kind: PROGRESS_KIND.RECORD,
      duration: 0,
      totalPages: 0,
      progress: this.#isSpocComplete(i) ? 1 : 0,
      required: true,
      raw: i,
    })).filter((l) => l.lessonId);
    return { courseId, ...req, domainLabel: cfg.label, progressKind: cfg.progressKind, lessons, raw: { clazzId: classId } };
  }

  /* ------------------------------------------------------------- 探测 */

  /** 每个板块能不能用（能拉到课程就算通） */
  async probeDomains({ domain = null } = {}) {
    const targets = domain ? [domain] : this.domainKeys;
    const out = {};
    for (const d of targets) {
      try {
        if (!this.tokenOf(d)) throw new Error('没有 access_token（该板块没有通过 passLogin）');
        const list = await this.listCourses({ domain: d });
        out[d] = { ok: true, courses: list.length, label: this.cfg(d).label };
        if (!this.logins[d]) this.logins[d] = { uid: this.uid, at: Date.now(), via: 'token' };
      } catch (err) {
        out[d] = { ok: false, courses: 0, label: this.cfg(d).label, error: String(err?.message || err) };
      }
    }
    return out;
  }

  /** 静态声明：不登录也能知道每个板块叫什么、去哪登录 */
  static describeDomains() {
    return ALL_DOMAINS.map((k) => {
      const s = DOMAIN_SPECS[k];
      return {
        domain: k,
        label: s.label,
        short: s.short,
        origin: s.origin,
        baseUrl: s.baseUrl,
        loginUrl: s.loginUrl,
        progressKind: s.progressKind,
        verified: !s.unverified,
      };
    });
  }
}

