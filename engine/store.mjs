/**
 * 数据存储层（存储后端无关）。
 *
 * 这里只有内存结构 + 读写接口；真正落盘由外面注入的 `save` 决定：
 *   Node   → store-node.mjs（fs + 原子写）
 *   浏览器 → web/engine-api.mjs（localStorage）
 *
 * 同构的代价就是这一处「注入」，换来的是同一套业务代码两边跑。
 */
import { uuid } from './runtime/env.mjs';

export const EMPTY_DB = {
  accounts: [],
  sessions: [],
  courses: [],
  tasks: [],
  settings: {},
};

export class Store {
  /**
   * @param {object} opts
   * @param {object|null} opts.initial 初始数据
   * @param {(db:object)=>void|Promise<void>} [opts.save] 持久化回调
   * @param {number} [opts.debounceMs] 写盘去抖
   */
  constructor({ initial = null, save = null, debounceMs = 120 } = {}) {
    this.db = { ...structuredClone(EMPTY_DB), ...(initial || {}) };
    this._save = save;
    this._debounceMs = debounceMs;
    this._timer = null;
  }

  /* ------------------------------------------------------------ 持久化 */

  persist() {
    if (!this._save) return;
    if (this._timer) return;
    this._timer = setTimeout(() => {
      this._timer = null;
      this.#doSave();
    }, this._debounceMs);
  }

  flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this.#doSave();
  }

  #doSave() {
    if (!this._save) return;
    try {
      const r = this._save(this.db);
      if (r && typeof r.catch === 'function') r.catch((err) => console.warn('[store] 写入失败:', err?.message || err));
    } catch (err) {
      console.warn('[store] 写入失败:', err?.message || err);
    }
  }

  /** 导出快照（备份 / 迁移 / 调试） */
  snapshot() {
    return structuredClone(this.db);
  }

  /* ------------------------------------------------------------ accounts */
  addAccount(acc) {
    const row = {
      id: uuid(),
      platform: acc.platform,
      username: acc.username,
      nickname: acc.nickname || acc.username,
      studentNo: acc.studentNo || '',
      school: acc.school || '',
      credential: acc.credential || {},
      /** 适配器配置：板块域名覆盖、验证码方式等，必须持久化 */
      config: acc.config || {},
      session: acc.session || null,
      status: 'online',
      createdAt: Date.now(),
      lastLoginAt: Date.now(),
    };
    this.db.accounts.push(row);
    this.persist();
    return row;
  }
  findAccount(id) {
    return this.db.accounts.find((a) => a.id === id);
  }
  findAccountByCred(platform, username) {
    return this.db.accounts.find((a) => a.platform === platform && a.username === username);
  }
  updateAccount(id, patch) {
    const acc = this.findAccount(id);
    if (!acc) return null;
    Object.assign(acc, patch);
    this.persist();
    return acc;
  }
  removeAccount(id) {
    this.db.accounts = this.db.accounts.filter((a) => a.id !== id);
    this.db.courses = this.db.courses.filter((c) => c.accountId !== id);
    this.db.tasks = this.db.tasks.filter((t) => t.accountId !== id);
    this.persist();
  }

  /* ------------------------------------------------------------- courses */
  replaceCourses(accountId, courses) {
    this.db.courses = this.db.courses.filter((c) => c.accountId !== accountId);
    for (const c of courses) this.db.courses.push({ accountId, ...c, syncedAt: Date.now() });
    this.persist();
    return this.db.courses.filter((c) => c.accountId === accountId);
  }
  coursesOf(accountId) {
    return this.db.courses.filter((c) => c.accountId === accountId);
  }
  updateCourse(accountId, courseId, patch) {
    const c = this.db.courses.find((x) => x.accountId === accountId && x.courseId === courseId);
    if (!c) return null;
    Object.assign(c, patch);
    this.persist();
    return c;
  }

  /* --------------------------------------------------------------- tasks */
  addTask(task) {
    const row = {
      id: uuid(),
      status: 'pending',
      progress: { done: 0, total: 0, percent: 0, current: '' },
      logs: [],
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      error: null,
      stats: { reported: 0, failed: 0, skipped: 0, bytes: 0 },
      ...task,
    };
    this.db.tasks.unshift(row);
    // 只留最近 50 个任务：浏览器 localStorage 容量有限（约 5MB）
    if (this.db.tasks.length > 50) this.db.tasks.length = 50;
    this.persist();
    return row;
  }
  findTask(id) {
    return this.db.tasks.find((t) => t.id === id);
  }
  updateTask(id, patch) {
    const t = this.findTask(id);
    if (!t) return null;
    Object.assign(t, patch);
    this.persist();
    return t;
  }
  tasksOf(accountId) {
    return accountId ? this.db.tasks.filter((t) => t.accountId === accountId) : this.db.tasks;
  }

  /* ------------------------------------------------------------ settings */
  getSettings() {
    return this.db.settings || {};
  }
  setSettings(patch) {
    this.db.settings = { ...this.db.settings, ...patch };
    this.persist();
    return this.db.settings;
  }
}

export function createStore(opts) {
  return new Store(opts);
}
