/**
 * 校验 runtime 垫片：纯 JS 的 md5/sha1/hmac 必须和 node:crypto 完全一致。
 * 用法：node scripts/verify-runtime.mjs
 */
import crypto from 'node:crypto';
import { md5, sha1, hmacSha1, createHash, createHmac } from '../engine/runtime/hash.mjs';
import {
  bytesToBase64,
  base64ToBytes,
  utf8ToBase64,
  base64ToUtf8,
  Emitter,
  sleep,
} from '../engine/runtime/env.mjs';

let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`  ${ok ? '\u001b[32m✓\u001b[0m' : '\u001b[31m✗\u001b[0m'} ${name}${extra ? ` — ${extra}` : ''}`);
  ok ? pass++ : fail++;
};

const nodeMd5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const nodeSha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const nodeHmac = (k, m) => crypto.createHmac('sha1', k).update(m).digest('hex');

console.log('\n=== MD5 ===');
const md5Cases = [
  '',
  'a',
  'abc',
  'demo123',
  'message digest',
  'abcdefghijklmnopqrstuvwxyz',
  '1234567890'.repeat(8),
  'x'.repeat(55),
  'x'.repeat(56),
  'x'.repeat(63),
  'x'.repeat(64),
  'x'.repeat(65),
  'x'.repeat(1000),
  '中文密码测试🔐',
  '2024010001|password',
];
for (const c of md5Cases) {
  const got = md5(c);
  const want = nodeMd5(c);
  check(`md5(${c.length > 24 ? `${c.slice(0, 12)}…(${c.length})` : JSON.stringify(c)})`, got === want, got === want ? got : `got ${got} want ${want}`);
}

console.log('\n=== SHA-1 ===');
for (const c of ['', 'abc', 'demo123', 'x'.repeat(63), 'x'.repeat(64), 'x'.repeat(200), '中文测试']) {
  const got = sha1(c);
  const want = nodeSha1(c);
  check(`sha1(${c.length > 24 ? `${c.slice(0, 12)}…(${c.length})` : JSON.stringify(c)})`, got === want, got === want ? got : `got ${got} want ${want}`);
}

console.log('\n=== HMAC-SHA1 ===');
for (const [k, m] of [
  ['key', 'The quick brown fox jumps over the lazy dog'],
  ['LICENSE_BLOB', 'activeId=123&uid=456'],
  ['', 'empty key'],
  ['k'.repeat(100), 'long key triggers pre-hash'],
]) {
  const got = hmacSha1(k, m);
  const want = nodeHmac(k, m);
  check(`hmac-sha1(key=${k.slice(0, 12) || '""'}${k.length > 12 ? `…(${k.length})` : ''}, msg=${m.slice(0, 20)}…)`, got === want, got === want ? got.slice(0, 16) + '…' : `got ${got} want ${want}`);
}

console.log('\n=== node:crypto 兼容包装 ===');
check('createHash("md5").digest("hex")', createHash('md5').update('demo123').digest('hex') === nodeMd5('demo123'));
check('createHash 支持链式 update', createHash('md5').update('de').update('mo123').digest('hex') === nodeMd5('demo123'));
check('createHmac("sha1")', createHmac('sha1', 'k').update('m').digest('hex') === nodeHmac('k', 'm'));
check(
  '未实现的算法会明确报错（而不是静默算错）',
  (() => {
    try {
      createHash('sha256');
      return false;
    } catch (err) {
      return /未实现的算法/.test(err.message);
    }
  })(),
  'sha256 引擎用不到，故意不实现',
);

console.log('\n=== base64 ===');
for (const s of ['', 'demo123', '中文内容', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=']) {
  const b64 = utf8ToBase64(s);
  const back = base64ToUtf8(b64);
  check(`roundtrip ${JSON.stringify(s.slice(0, 20))}`, back === s, b64.slice(0, 24));
}
{
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const b64 = bytesToBase64(bytes);
  const back = base64ToBytes(b64);
  check('二进制字节 roundtrip', back.length === bytes.length && back.every((v, i) => v === bytes[i]), b64);
  check('二进制与 Node 一致', b64 === Buffer.from(bytes).toString('base64'));
}
check('base64ToBytes 能剥掉 dataURL 前缀', base64ToBytes('data:image/png;base64,AAEC').length === 3);

console.log('\n=== Emitter / sleep ===');
{
  const em = new Emitter();
  let n = 0;
  const fn = () => n++;
  em.on('x', fn);
  em.emit('x');
  em.off('x', fn);
  em.emit('x');
  check('on / emit / off', n === 1, `n=${n}`);

  let onceCount = 0;
  em.once('y', () => onceCount++);
  em.emit('y');
  em.emit('y');
  check('once 只触发一次', onceCount === 1, `n=${onceCount}`);

  let threw = false;
  em.on('z', () => { throw new Error('boom'); });
  try { em.emit('z'); } catch { threw = true; }
  check('单个监听器抛错不会拖垮总线', !threw);
}
{
  const t0 = Date.now();
  await sleep(60);
  check('sleep 正常等待', Date.now() - t0 >= 55, `${Date.now() - t0}ms`);

  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 30);
  const t1 = Date.now();
  let name = '';
  try {
    await sleep(5000, ctrl.signal);
  } catch (err) {
    name = err.name;
  }
  check('sleep 可被 AbortSignal 打断', name === 'AbortError' && Date.now() - t1 < 500, `${Date.now() - t1}ms ${name}`);
}

console.log(`\n──────────────────────────────\n  结果：\u001b[32m${pass} 通过\u001b[0m / \u001b[31m${fail} 失败\u001b[0m\n`);
process.exit(fail ? 1 : 0);
