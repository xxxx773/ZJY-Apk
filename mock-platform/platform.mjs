/**
 * 模拟课程平台 (fixture)。
 *
 * 作用：在没有真实平台凭据的情况下，提供一套**与真实 /prod-api 同构**的接口，
 * 让「登录 → 同步课程 → 刷课（视频 / 资源 / 数字教程）→ 讨论 → 日志」整条链路
 * 都能端到端跑通。
 *
 * 四个板块挂同一套契约，靠路径前缀区分：
 *   /icve/mooc/...      MOOC 学院
 *   /icve/spoc/...      SPOC / 职教云课堂
 *   /icve/resource/...  资源库
 *   /icve/digital/...   数字教程
 *
 * 另外只有一个平台级健康检查：
 *   GET /api/health
 *
 * 契约细节见 icve-surface.mjs。
 */
import http from 'node:http';
import { readBody } from './util.mjs';
import { createIcveSurface } from './icve-surface.mjs';

/* ------------------------------------------------------- 数据种子 (fixture) */

function seed() {
  return {
    users: [
      {
        uid: 'U9001',
        username: 'demo',
        password: 'demo123',
        name: '测试同学',
        studentNo: '2024010001',
        school: '示例大学',
      },
    ],
    sessions: new Map(),
    captchas: new Map(),
    callLog: [],
  };
}

export function createPlatform({ port = 4100, host = '127.0.0.1', seedData = null, quiet = true } = {}) {
  const db = seedData || seed();
  const icveSurface = createIcveSurface(db);

  const json = (res, code, body, extraHeaders = {}) => {
    const payload = JSON.stringify(body);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(payload),
      'cache-control': 'no-store',
      ...extraHeaders,
    });
    res.end(payload);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const path = url.pathname;
    const method = req.method.toUpperCase();
    const body = method === 'POST' || method === 'PUT' ? await readBody(req) : {};

    try {
      if (method === 'GET' && path === '/api/health') {
        return json(res, 200, { code: 200, ok: true, domains: Object.keys(db.icve) });
      }

      // 智慧职教四个板块：/icve/{mooc|spoc|resource|digital}/...
      if (path.startsWith('/icve/')) {
        const handled = await icveSurface(req, res, url, method, body);
        if (handled !== false) return;
      }

      return json(res, 404, { code: 404, msg: 'not found', path });
    } catch (err) {
      return json(res, 500, { code: 500, msg: String(err?.message || err) });
    }
  });

  return {
    db,
    server,
    port,
    host,
    get url() {
      return `http://${host}:${port}`;
    },
    start: () =>
      new Promise((resolve) => server.listen(port, host, () => resolve(`http://${host}:${port}`))),
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

export const _internals = { seed };
