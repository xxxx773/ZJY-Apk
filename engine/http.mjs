/**
 * HTTP 层：Cookie 会话保持 + 限速 + 指数退避重试 + UA 伪装。
 * 平台适配器只关心业务，不关心这些工程细节。
 *
 * 同构：Node 与浏览器/WebView 都能跑（用 runtime 的 sleep，不依赖 node:timers）。
 * 在 App 本机模式下，请求会被 Capacitor 的 CapacitorHttp 接管走原生 HTTP，从而绕过 CORS。
 */
import { sleep, ENV } from './runtime/env.mjs';

export const DEFAULT_UAS = [
  'Mozilla/5.0 (Linux; Android 14; PGT-AN10 Build/UP1A.231005.007) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 13; 22021211RC Build/TKQ1.221114.001) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
];

/** 极简 CookieJar：按域保存，自动回写 Set-Cookie。 */
export class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  setFromResponse(url, setCookieHeaders = []) {
    const host = new URL(url).hostname;
    for (const raw of setCookieHeaders) {
      const head = String(raw).split(';')[0];
      const i = head.indexOf('=');
      if (i <= 0) continue;
      const key = `${host}\t${head.slice(0, i).trim()}`;
      this.cookies.set(key, head.slice(i + 1).trim());
    }
  }
  headerFor(url) {
    const host = new URL(url).hostname;
    const parts = [];
    for (const [k, v] of this.cookies) {
      const [h, name] = k.split('\t');
      if (h === host) parts.push(`${name}=${v}`);
    }
    return parts.join('; ');
  }

  /** 兜底：同域多级域名都能匹配到（passport2.icve.com.cn 的 cookie 也要能用在 mooc.icve.com.cn 上） */
  headerForLoose(url) {
    const host = new URL(url).hostname;
    const parts = [];
    for (const [k, v] of this.cookies) {
      const [h, name] = k.split('\t');
      if (h === host || h.endsWith(`.${host}`) || host.endsWith(`.${h}`)) parts.push(`${name}=${v}`);
    }
    return parts.join('; ');
  }

  /**
   * 从原生层（安卓 WebView 的 CookieManager）导入 cookie 字符串。
   * 用户在 App 内自己滑完验证码后，cookie 就在系统里了，这里把它灌进 jar。
   */
  importCookieString(host, cookieString) {
    const hostname = String(host).replace(/^https?:\/\//, '').split('/')[0];
    let n = 0;
    for (const part of String(cookieString || '').split(';')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      const name = part.slice(0, i).trim();
      const value = part.slice(i + 1).trim();
      if (!name) continue;
      this.cookies.set(`${hostname}\t${name}`, value);
      n++;
    }
    return n;
  }

  /** 列出某个域下已保存的 cookie 名（调试用，不输出值） */
  namesFor(url) {
    const host = new URL(url).hostname;
    return [...this.cookies.keys()]
      .map((k) => k.split('\t'))
      .filter(([h]) => h === host || h.endsWith(`.${host}`) || host.endsWith(`.${h}`))
      .map(([, name]) => name);
  }

  toJSON() {
    return [...this.cookies.entries()];
  }
  static fromJSON(rows) {
    const jar = new CookieJar();
    for (const row of rows || []) {
      if (Array.isArray(row) && row.length === 2) jar.cookies.set(row[0], row[1]);
    }
    return jar;
  }
}

export class HttpError extends Error {
  constructor(status, body, url) {
    super(`HTTP ${status} @ ${url} :: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body)?.slice(0, 300)}`);
    this.status = status;
    this.body = body;
    this.url = url;
    this.name = 'HttpError';
  }
}

/** 令牌桶限速器：保证整体 QPS 不超过配置，避免被风控。 */
export class RateLimiter {
  constructor(qps = 3) {
    this.minInterval = Math.max(0, Math.floor(1000 / Math.max(qps, 0.1)));
    this.last = 0;
  }
  async acquire() {
    const wait = this.last + this.minInterval - Date.now();
    if (wait > 0) await sleep(wait + Math.floor(Math.random() * 120));
    this.last = Date.now();
  }
}

export class HttpClient {
  constructor({
    baseUrl = '',
    jar = new CookieJar(),
    qps = 3,
    retries = 2,
    timeout = 15000,
    defaultHeaders = {},
    userAgent = null,
    onRequest = null,
    onResponse = null,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.jar = jar;
    this.limiter = new RateLimiter(qps);
    this.retries = retries;
    this.timeout = timeout;
    this.defaultHeaders = defaultHeaders;
    this.userAgent = userAgent || DEFAULT_UAS[Math.floor(Math.random() * DEFAULT_UAS.length)];
    this.onRequest = onRequest;
    this.onResponse = onResponse;
    this.stats = { requests: 0, failures: 0, retries: 0 };
  }

  url(path, query) {
    const u = new URL(path.startsWith('http') ? path : this.baseUrl + (path.startsWith('/') ? path : `/${path}`));
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  async request(method, path, { query, body, headers = {}, form, raw = false, rawBody = false, expect = 'json', signal, timeout } = {}) {
    const url = this.url(path, query);
    if (ENV.HTTP_TRACE) console.log(`[http] ${method} ${url}`);
    const init = {
      method,
      headers: {
        'user-agent': this.userAgent,
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...this.defaultHeaders,
        ...headers,
      },
      signal: signal || AbortSignal.timeout(timeout || this.timeout),
      redirect: 'follow',
    };
    const cookie = this.jar.headerFor(url) || this.jar.headerForLoose(url);
    if (cookie) init.headers.cookie = cookie;

    if (form) {
      init.headers['content-type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      init.body = new URLSearchParams(form).toString();
    } else if (body !== undefined) {
      // rawBody：body 已经是拼好的字符串（SPOC 的 {"param":"..."} 就这样发），不要再包一层引号
      if (rawBody) {
        if (!init.headers['content-type']) init.headers['content-type'] = 'application/json; charset=utf-8';
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
      } else {
        init.headers['content-type'] = 'application/json; charset=utf-8';
        init.body = JSON.stringify(body);
      }
    }

    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) {
        this.stats.retries++;
        await sleep(400 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
      }
      await this.limiter.acquire();
      this.stats.requests++;
      try {
        this.onRequest?.({ method, url, attempt });
        const res = await fetch(url, init);
        const setCookie = typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : [res.headers.get('set-cookie')].filter(Boolean);
        this.jar.setFromResponse(url, setCookie);

        const text = await res.text();
        let data = text;
        if (expect === 'json') {
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = text;
          }
        }
        this.onResponse?.({ method, url, status: res.status, body: data });

        if (!res.ok) {
          // 5xx / 429 值得重试；4xx 业务错误直接抛出交给适配器判断
          if ((res.status >= 500 || res.status === 429) && attempt < this.retries) {
            lastErr = new HttpError(res.status, data, url);
            continue;
          }
          throw new HttpError(res.status, data, url);
        }
        return raw ? { status: res.status, headers: res.headers, text, data } : data;
      } catch (err) {
        if (err?.name === 'AbortError') {
          lastErr = new Error(`请求超时: ${method} ${url}`);
          continue;
        }
        lastErr = err;
        if (err instanceof HttpError && err.status < 500 && err.status !== 429) throw err;
        if (attempt >= this.retries) break;
      }
    }
    this.stats.failures++;
    throw lastErr;
  }

  get(path, opts) {
    return this.request('GET', path, opts);
  }
  post(path, opts) {
    return this.request('POST', path, opts);
  }

  snapshot() {
    return { headers: this.defaultHeaders, jar: this.jar.toJSON(), baseUrl: this.baseUrl };
  }
}
