/**
 * 事件总线：所有任务进度 / 日志都从这里广播。
 * 服务器模式下 Web 端用 SSE 订阅；本机模式（App 内跑引擎）下 UI 直接监听。
 *
 * 用 runtime 的极简 Emitter 而不是 node:events —— 引擎要能在浏览器里跑。
 */
import { Emitter } from './runtime/env.mjs';

class Bus extends Emitter {
  constructor() {
    super();
    this.ring = []; // 保留最近 500 条，供新连上的客户端回放
  }
  emitEvent(type, payload) {
    const evt = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, type, at: Date.now(), ...payload };
    this.ring.push(evt);
    if (this.ring.length > 500) this.ring.shift();
    this.emit('event', evt);
    return evt;
  }
  log(taskId, level, message, extra = {}) {
    const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${message}`;
    // 浏览器/WebView 里不刷控制台，日志由 UI 的日志面板呈现
    if (typeof window === 'undefined') console.log(`[${level}]${taskId ? ` (${taskId})` : ''} ${message}`);
    return this.emitEvent('log', { taskId: taskId || null, level, message, line, ...extra });
  }
  since(id) {
    if (!id) return this.ring.slice(-50);
    const idx = this.ring.findIndex((e) => e.id === id);
    return idx >= 0 ? this.ring.slice(idx + 1) : this.ring.slice(-50);
  }
}

export const bus = new Bus();
