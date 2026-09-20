/**
 * 纯 JS 哈希：md5 / sha1 / hmac-sha1。
 *
 * 为什么不直接用 node:crypto？因为引擎要跑在浏览器/WebView 里，
 * `import 'node:crypto'` 会让整个模块在浏览器加载失败。
 * 这几个算法都是几十行的定长运算，纯 JS 实现到处都能跑。
 *
 * 正确性由 scripts/verify-core.mjs 对照 node:crypto 逐条校验。
 */
import { utf8Bytes, bytesToHex, bytesToBase64 } from './env.mjs';

/* -------------------------------------------------------------------- MD5 */

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = (() => {
  const k = new Uint32Array(64);
  for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  return k;
})();

const rotl = (x, c) => ((x << c) | (x >>> (32 - c))) >>> 0;

/** 通用 padding：littleEndian=true 用于 MD5，false 用于 SHA-1 */
function pad(bytes, littleEndian) {
  const len = bytes.length;
  const withOne = len + 1;
  const blocks = Math.ceil((withOne + 8) / 64);
  const out = new Uint8Array(blocks * 64);
  out.set(bytes);
  out[len] = 0x80;
  const bitLen = len * 8;
  const off = blocks * 64 - 8;
  if (littleEndian) {
    // 低 32 位在前
    out[off] = bitLen & 0xff;
    out[off + 1] = (bitLen >>> 8) & 0xff;
    out[off + 2] = (bitLen >>> 16) & 0xff;
    out[off + 3] = (bitLen >>> 24) & 0xff;
    // 高 32 位（浏览器里消息不会超过 4GB，写 0）
    out[off + 4] = 0;
    out[off + 5] = 0;
    out[off + 6] = 0;
    out[off + 7] = 0;
  } else {
    const hi = Math.floor(bitLen / 4294967296);
    const lo = bitLen >>> 0;
    out[off] = (hi >>> 24) & 0xff;
    out[off + 1] = (hi >>> 16) & 0xff;
    out[off + 2] = (hi >>> 8) & 0xff;
    out[off + 3] = hi & 0xff;
    out[off + 4] = (lo >>> 24) & 0xff;
    out[off + 5] = (lo >>> 16) & 0xff;
    out[off + 6] = (lo >>> 8) & 0xff;
    out[off + 7] = lo & 0xff;
  }
  return out;
}

/** @returns {Uint8Array} 16 字节摘要 */
export function md5Bytes(input) {
  const msg = pad(input instanceof Uint8Array ? input : utf8Bytes(input), true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);
  for (let off = 0; off < msg.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      M[i] = (msg[j] | (msg[j + 1] << 8) | (msg[j + 2] << 16) | (msg[j + 3] << 24)) >>> 0;
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + MD5_K[i] + M[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotl(f, MD5_S[i])) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const words = [a0, b0, c0, d0];
  for (let i = 0; i < 4; i++) {
    out[i * 4] = words[i] & 0xff;
    out[i * 4 + 1] = (words[i] >>> 8) & 0xff;
    out[i * 4 + 2] = (words[i] >>> 16) & 0xff;
    out[i * 4 + 3] = (words[i] >>> 24) & 0xff;
  }
  return out;
}

export function md5(input) {
  return bytesToHex(md5Bytes(input));
}

/* ------------------------------------------------------------------- SHA-1 */

/** @returns {Uint8Array} 20 字节摘要 */
export function sha1Bytes(input) {
  const msg = pad(input instanceof Uint8Array ? input : utf8Bytes(input), false);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const W = new Uint32Array(80);
  for (let off = 0; off < msg.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      W[i] = ((msg[j] << 24) | (msg[j + 1] << 16) | (msg[j + 2] << 8) | msg[j + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i++) W[i] = rotl(W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16], 1);

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f;
      let k;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + W[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  for (const [i, h] of [h0, h1, h2, h3, h4].entries()) {
    out[i * 4] = (h >>> 24) & 0xff;
    out[i * 4 + 1] = (h >>> 16) & 0xff;
    out[i * 4 + 2] = (h >>> 8) & 0xff;
    out[i * 4 + 3] = h & 0xff;
  }
  return out;
}

export function sha1(input) {
  return bytesToHex(sha1Bytes(input));
}

/* -------------------------------------------------------------------- HMAC */

const BLOCK_SIZE = 64; // md5 / sha1 的分组大小

export function hmac(hashFn, key, message) {
  let k = key instanceof Uint8Array ? key : utf8Bytes(key);
  if (k.length > BLOCK_SIZE) k = hashFn(k);
  const padded = new Uint8Array(BLOCK_SIZE);
  padded.set(k);

  const ipad = new Uint8Array(BLOCK_SIZE + message.length);
  // 摘要长度：md5 16 字节，sha1 20 字节
  const digest = hashFn === md5Bytes ? 16 : 20;
  const opad = new Uint8Array(BLOCK_SIZE + digest);
  for (let i = 0; i < BLOCK_SIZE; i++) {
    ipad[i] = padded[i] ^ 0x36;
    opad[i] = padded[i] ^ 0x5c;
  }
  ipad.set(message, BLOCK_SIZE);

  const inner = hashFn(ipad);
  opad.set(inner, BLOCK_SIZE);
  return hashFn(opad);
}

export function hmacSha1(key, message) {
  return bytesToHex(hmac(sha1Bytes, key, message instanceof Uint8Array ? message : utf8Bytes(message)));
}

/* ------------------------------------------------- node:crypto 兼容的小包装 */

/**
 * 让适配器代码不用关心环境：
 *   createHash('md5').update(x).digest('hex')
 *   sign(key, x, 'hex')
 */
export function createHash(algorithm) {
  let acc = new Uint8Array(0);
  const algo = String(algorithm).toLowerCase();
  const fn = algo === 'md5' ? md5Bytes : algo === 'sha1' ? sha1Bytes : null;
  if (!fn) throw new Error(`未实现的算法: ${algorithm}（纯 JS 版只有 md5 / sha1）`);
  return {
    update(chunk) {
      const bytes = chunk instanceof Uint8Array ? chunk : utf8Bytes(chunk);
      const next = new Uint8Array(acc.length + bytes.length);
      next.set(acc);
      next.set(bytes, acc.length);
      acc = next;
      return this;
    },
    digest(encoding) {
      const out = fn(acc);
      if (encoding === 'hex') return bytesToHex(out);
      if (encoding === 'base64') return bytesToBase64(out);
      return out;
    },
  };
}

export function createHmac(algorithm, key) {
  const algo = String(algorithm).toLowerCase();
  const fn = algo === 'sha1' ? sha1Bytes : algo === 'md5' ? md5Bytes : null;
  if (!fn) throw new Error(`未实现的 HMAC 算法: ${algorithm}`);
  let acc = new Uint8Array(0);
  return {
    update(chunk) {
      const bytes = chunk instanceof Uint8Array ? chunk : utf8Bytes(chunk);
      const next = new Uint8Array(acc.length + bytes.length);
      next.set(acc);
      next.set(bytes, acc.length);
      acc = next;
      return this;
    },
    digest(encoding) {
      const out = hmac(fn, key instanceof Uint8Array ? key : utf8Bytes(key), acc);
      if (encoding === 'hex') return bytesToHex(out);
      if (encoding === 'base64') return bytesToBase64(out);
      return out;
    },
  };
}
