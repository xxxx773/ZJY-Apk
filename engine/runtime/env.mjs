/**
 * 运行时垫片：让 server/src 下的引擎层既能跑在 Node，也能跑在浏览器/WebView。
 *
 * 这一层存在的唯一理由：引擎要在两个宿主里复用。
 * 所以引擎代码里**不允许**再出现 `import ... from 'node:*'`。
 */

/* ------------------------------------------------------------------ 环境 */

export const IS_NODE = typeof process !== 'undefined' && !!process.versions?.node;
export const IS_BROWSER = !IS_NODE && typeof window !== 'undefined';

/**
 * 环境变量访问器。浏览器里没有 process，直接写 process.env.X 会 ReferenceError。
 * 引擎侧一律用 ENV.X，保证两边都能加载。
 */
export const ENV = IS_NODE ? process.env : {};

export function uuid() {
  if (IS_NODE) return globalThis.crypto.randomUUID();
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  // 兜底：非安全上下文下 WebCrypto 可能不可用
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/* ------------------------------------------------------------------ 定时 */

/**
 * sleep，支持 AbortSignal。
 * 替代 node:timers/promises 的 setTimeout(ms, undefined, { signal })。
 */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error(reason ? String(reason) : 'aborted');
  err.name = 'AbortError';
  return err;
}

/* --------------------------------------------------------------- 事件总线 */

/** 极简 EventEmitter（替代 node:events），只要 on/off/once/emit */
export class Emitter {
  constructor() {
    this._handlers = new Map();
  }
  on(event, fn) {
    if (!this._handlers.has(event)) this._handlers.set(event, new Set());
    this._handlers.get(event).add(fn);
    return this;
  }
  off(event, fn) {
    this._handlers.get(event)?.delete(fn);
    return this;
  }
  once(event, fn) {
    const wrap = (...args) => {
      this.off(event, wrap);
      fn(...args);
    };
    return this.on(event, wrap);
  }
  emit(event, ...args) {
    const set = this._handlers.get(event);
    if (!set) return false;
    for (const fn of [...set]) {
      try {
        fn(...args);
      } catch (err) {
        // 一个监听器炸了不能拖垮总线
        console.error('[emitter] handler error', err);
      }
    }
    return true;
  }
  setMaxListeners() {
    return this;
  }
}

/* --------------------------------------------------------------- 暂停闸门 */

/**
 * 真·暂停：不打断任务，只让它在下一个安全点挂起。
 *
 * 和 abort 的区别：
 *   abort  → signal 触发，任务抛错退出，进度只保留"已提交到平台的部分"
 *   pause  → 任务原地等待，恢复后从挂起点继续，既不丢内存里的状态也不多发请求
 *
 * 引擎在每个批次 / 每个章节边界调 waitIfPaused()，所以暂停是"优雅"的：
 * 不会停在上报中途，也不会留下半个请求。
 */
export class PauseGate {
  constructor({ signal } = {}) {
    this._paused = false;
    this._waiters = [];
    this._signal = signal;
    this.pausedAt = null;
  }

  get paused() {
    return this._paused;
  }

  pause() {
    if (this._paused) return false;
    this._paused = true;
    this.pausedAt = Date.now();
    return true;
  }

  resume() {
    if (!this._paused) return false;
    this._paused = false;
    this.pausedAt = null;
    const waiters = this._waiters;
    this._waiters = [];
    for (const resolve of waiters) resolve();
    return true;
  }

  /** 任务在暂停点等待；恢复或中止时返回 */
  async waitIfPaused() {
    while (this._paused) {
      if (this._signal?.aborted) throw abortError(this._signal);
      await new Promise((resolve, reject) => {
        this._waiters.push(resolve);
        const onAbort = () => reject(abortError(this._signal));
        this._signal?.addEventListener?.('abort', onAbort, { once: true });
      });
    }
  }

  /** 已经暂停了多久（给日志/UI 用） */
  pausedSeconds() {
    return this.pausedAt ? Math.round((Date.now() - this.pausedAt) / 1000) : 0;
  }
}

/* ----------------------------------------------------------------- base64 */

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (IS_NODE) return Buffer.from(u8).toString('base64');
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const clean = String(b64).replace(/^data:[^;,]+;base64,/, '').replace(/\s+/g, '');
  if (IS_NODE) return new Uint8Array(Buffer.from(clean, 'base64'));
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function utf8ToBase64(str) {
  if (IS_NODE) return Buffer.from(String(str), 'utf8').toString('base64');
  return bytesToBase64(new TextEncoder().encode(String(str)));
}

export function base64ToUtf8(b64) {
  if (IS_NODE) return Buffer.from(String(b64), 'base64').toString('utf8');
  return new TextDecoder().decode(base64ToBytes(b64));
}

/* ---------------------------------------------------------------- 十六进制 */

const HEX = '0123456789abcdef';
export function bytesToHex(bytes) {
  let out = '';
  for (const b of bytes) out += HEX[b >> 4] + HEX[b & 15];
  return out;
}

export function utf8Bytes(str) {
  return new TextEncoder().encode(String(str));
}
