/** mock 平台通用工具（被 platform.mjs 与 icve-surface.mjs 共用） */
import { randomUUID } from 'node:crypto';

export const now = () => Date.now();
export const rnd = (n) => Math.floor(Math.random() * n);

export function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(Object.fromEntries(new URLSearchParams(raw)));
      }
    });
  });
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function makeCaptcha(store, prefix = '') {
  const answer = String(1000 + rnd(9000));
  const id = `${prefix}${randomUUID()}`;
  store.set(id, { answer, at: now(), used: false });
  const colors = ['#1f6feb', '#d1242f', '#1a7f37', '#8250df', '#bc4c00'];
  let glyphs = '';
  for (let i = 0; i < 4; i++) {
    const x = 16 + i * 26;
    const y = 34 + rnd(6);
    const rot = rnd(26) - 13;
    glyphs += `<text x="${x}" y="${y}" font-size="30" font-family="monospace" font-weight="bold" fill="${colors[rnd(colors.length)]}" transform="rotate(${rot} ${x} ${y})">${answer[i]}</text>`;
  }
  let noise = '';
  for (let i = 0; i < 4; i++) {
    noise += `<line x1="${rnd(120)}" y1="${rnd(52)}" x2="${rnd(120)}" y2="${rnd(52)}" stroke="#94a3b8" stroke-width="1"/>`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="52"><rect width="120" height="52" fill="#f6f8fa"/>${noise}${glyphs}</svg>`;
  return {
    id,
    answer,
    image: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
  };
}

export function sendJson(res, code, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}
