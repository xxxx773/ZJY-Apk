/**
 * 任务调度器。
 *
 * 设计要点（这三条是「像人」的关键）：
 *  1) 同账号串行：同一账号的请求永远走同一条队列，避免并发被风控判定为脚本。
 *  2) 全局并发上限：worker pool 控制同时跑的任务数。
 *  3) 心跳节流：进度上报按 batchSeconds 聚合，不是每来一帧就发一次。
 *
 * 支持 pause / resume / abort，全部通过 AbortSignal 传递到适配器。
 */
import { bus } from './bus.mjs';
import { ENV, PauseGate } from './runtime/env.mjs';

export class TaskQueue {
  constructor({ concurrency = 2 } = {}) {
    this.concurrency = concurrency;
    this.running = new Map(); // taskId -> controller
    this.pending = [];
    this.accountLocks = new Map(); // accountId -> Promise chain
  }

  /** 同账号串行执行器：同一账号的请求排队，不会并发打同一个平台 */
  withAccountLock(accountId, fn) {
    const prev = this.accountLocks.get(accountId) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const guard = next.catch(() => {});
    this.accountLocks.set(accountId, guard);
    guard.finally(() => {
      if (this.accountLocks.get(accountId) === guard) this.accountLocks.delete(accountId);
    });
    return next;
  }

  get activeCount() {
    return this.running.size;
  }

  /**
   * 提交一个长任务。
   * @param {object} opts
   * @param {string} opts.taskId
   * @param {string} opts.accountId
   * @param {(ctx: {signal: AbortSignal, report: Function, onProgress: Function}) => Promise<any>} opts.runner
   */
  submit({ taskId, accountId, runner, title = '' }) {
    if (typeof runner !== 'function') throw new Error('queue.submit 需要 runner 函数');
    const controller = new AbortController();
    const entry = { controller, taskId, accountId, title, runner };
    this.pending.push(entry);
    bus.emitEvent('task.queued', { taskId, accountId, title, queued: this.pending.length });
    this.#drain();
    return controller;
  }

  #drain() {
    while (this.running.size < this.concurrency && this.pending.length) {
      const entry = this.pending.shift();
      this.running.set(entry.taskId, entry);
      entry.startedAt = Date.now();
      // 每个任务一个暂停闸门，引擎在批次/章节边界等它
      entry.gate = new PauseGate({ signal: entry.controller.signal });
      const ctx = {
        signal: entry.controller.signal,
        gate: entry.gate,
        report: (msg, extra) => bus.log(entry.taskId, 'info', msg, extra),
        onProgress: (progress) => bus.emitEvent('task.progress', { taskId: entry.taskId, ...progress }),
      };
      bus.emitEvent('task.start', { taskId: entry.taskId, accountId: entry.accountId, title: entry.title });
      this.withAccountLock(entry.accountId, () => entry.runner(ctx))
        .then((result) => {
          bus.emitEvent('task.done', { taskId: entry.taskId, result });
        })
        .catch((err) => {
          const aborted = entry.controller.signal.aborted;
          const message = aborted ? '任务已手动停止' : String(err?.message || err);
          // 任务失败必须留痕，否则前端只能看到"卡住"
          bus.log(entry.taskId, aborted ? 'warn' : 'error', `任务结束：${message}`);
          bus.emitEvent('task.error', { taskId: entry.taskId, aborted, message });
        })
        .finally(() => {
          this.running.delete(entry.taskId);
          this.#drain();
        });
    }
  }

  /**
   * 真·暂停：任务原地挂起，不 abort、不丢状态，resume 后从挂起点继续。
   * 引擎会在下一个安全点（批次 / 章节边界）停住。
   */
  pause(taskId) {
    const e = this.running.get(taskId);
    if (!e?.gate) return false;
    if (!e.gate.pause()) return false;
    bus.log(taskId, 'warn', '⏸ 任务已暂停（点上「继续」会从当前章节接着刷）');
    bus.emitEvent('task.paused', { taskId });
    return true;
  }

  resume(taskId) {
    const e = this.running.get(taskId);
    if (!e?.gate) return false;
    const pausedFor = e.gate.pausedSeconds();
    if (!e.gate.resume()) return false;
    bus.log(taskId, 'info', `▶ 任务已继续（暂停了 ${pausedFor} 秒）`);
    bus.emitEvent('task.resumed', { taskId });
    return true;
  }

  isPaused(taskId) {
    return !!this.running.get(taskId)?.gate?.paused;
  }

  abort(taskId) {
    const e = this.running.get(taskId) || this.pending.find((p) => p.taskId === taskId);
    if (!e) return false;
    // 先放行暂停中的任务，否则它永远等在闸门后面
    e.gate?.resume();
    e.controller.abort(new Error('aborted'));
    this.pending = this.pending.filter((p) => p.taskId !== taskId);
    return true;
  }

  abortAll() {
    for (const id of [...this.running.keys()]) this.abort(id);
    this.pending = [];
  }

  stats() {
    const paused = [...this.running.values()].filter((e) => e.gate?.paused).length;
    return { running: this.running.size, pending: this.pending.length, paused, concurrency: this.concurrency };
  }
}

export const queue = new TaskQueue({ concurrency: Number(ENV.TASK_CONCURRENCY || 3) });
