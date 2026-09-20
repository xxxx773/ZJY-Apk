/**
 * 纯 JS 的 AES-128-ECB + PKCS7。
 *
 * 为什么需要它：智慧职教 SPOC 的进度上报不是明文 JSON，而是
 *
 *   POST {SPOC}/spoc/studyRecord/update
 *   { "param": URLEncode( Base64( AES-ECB-PKCS5( JSON, key ) ) ) }
 *   key = md5(accessToken) 的前 16 个字符（当作 ASCII 密钥，不是 hex 解码）
 *
 * 浏览器里没有 node:crypto，加密又必须跟官方一字不差，所以自己实现一份。
 * 正确性由 scripts/verify-runtime.mjs 逐条对照 node:crypto 验证（含 NIST 向量）。
 *
 * 只实现**加密**、只支持 16 字节密钥 —— 够用就好，不引入用不到的分支。
 */
import { md5 } from './hash.mjs';
import { utf8Bytes, bytesToBase64 } from './env.mjs';

/* ------------------------------------------------------------ GF(2^8) 工具 */

/** GF(2^8) 乘法，模 x^8+x^4+x^3+x+1 (0x11b) */
function gfMul(a, b) {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    const hi = a & 0x80;
    a = (a << 1) & 0xff;
    if (hi) a ^= 0x1b;
    b >>= 1;
  }
  return p & 0xff;
}

/** 乘 2（xtime） */
const xtime = (a) => (((a << 1) & 0xff) ^ ((a & 0x80) ? 0x1b : 0));

/** S 盒按定义算出来（GF 求逆 + 仿射变换），避免抄 256 个常量抄错 */
const SBOX = (() => {
  const inv = new Uint8Array(256);
  for (let i = 1; i < 256; i++) {
    for (let j = 1; j < 256; j++) {
      if (gfMul(i, j) === 1) {
        inv[i] = j;
        break;
      }
    }
  }
  const box = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const x = inv[i]; // inv[0] = 0
    let y = 0;
    for (let b = 0; b < 8; b++) {
      const bit =
        ((x >> b) ^ (x >> ((b + 4) % 8)) ^ (x >> ((b + 5) % 8)) ^
         (x >> ((b + 6) % 8)) ^ (x >> ((b + 7) % 8)) ^ ((0x63 >> b) & 1)) & 1;
      y |= bit << b;
    }
    box[i] = y & 0xff;
  }
  return box;
})();

/* ---------------------------------------------------------------- 轮密钥 */

/**
 * AES-128 密钥扩展：10 轮 → 11 组轮密钥 = 176 字节。
 * 字节顺序与状态一致（列优先：第 r 轮第 c 列的第 j 字节在 16r + 4c + j）。
 */
function expandKey(key) {
  const Nk = 4;
  const Nr = 10;
  const w = new Array(4 * (Nr + 1));
  for (let i = 0; i < Nk; i++) {
    w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
  }
  let rcon = 1;
  for (let i = Nk; i < w.length; i++) {
    let t = w[i - 1];
    if (i % Nk === 0) {
      // RotWord → SubWord → XOR Rcon
      t = ((t << 8) | (t >>> 24)) >>> 0;
      t =
        ((SBOX[(t >>> 24) & 0xff] << 24) |
         (SBOX[(t >>> 16) & 0xff] << 16) |
         (SBOX[(t >>> 8) & 0xff] << 8) |
         SBOX[t & 0xff]) >>> 0;
      t = (t ^ (rcon << 24)) >>> 0;
      rcon = xtime(rcon);
    }
    w[i] = (w[i - Nk] ^ t) >>> 0;
  }
  const rk = new Uint8Array(16 * (Nr + 1));
  for (let r = 0; r <= Nr; r++) {
    for (let c = 0; c < 4; c++) {
      const word = w[4 * r + c];
      for (let j = 0; j < 4; j++) rk[16 * r + 4 * c + j] = (word >>> (24 - 8 * j)) & 0xff;
    }
  }
  return rk;
}

/* ------------------------------------------------------------ 单块加解密 */

function addRoundKey(s, rk, offset) {
  for (let i = 0; i < 16; i++) s[i] ^= rk[offset + i];
}

function subBytes(s) {
  for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];
}

/** 第 r 行循环左移 r 字节；s[col*4 + row] */
function shiftRows(s) {
  for (let r = 1; r < 4; r++) {
    const row = [s[r], s[4 + r], s[8 + r], s[12 + r]];
    for (let c = 0; c < 4; c++) s[4 * c + r] = row[(c + r) % 4];
  }
}

function mixColumns(s) {
  for (let c = 0; c < 4; c++) {
    const i = 4 * c;
    const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
    const t = a0 ^ a1 ^ a2 ^ a3;
    s[i] = a0 ^ t ^ xtime(a0 ^ a1);
    s[i + 1] = a1 ^ t ^ xtime(a1 ^ a2);
    s[i + 2] = a2 ^ t ^ xtime(a2 ^ a3);
    s[i + 3] = a3 ^ t ^ xtime(a3 ^ a0);
  }
}

function encryptBlock(block, rk) {
  const s = Uint8Array.from(block);
  addRoundKey(s, rk, 0);
  for (let r = 1; r <= 10; r++) {
    subBytes(s);
    shiftRows(s);
    if (r !== 10) mixColumns(s);
    addRoundKey(s, rk, 16 * r);
  }
  return s;
}

/* ------------------------------------------------------------------ 对外 */

/**
 * AES-128-ECB 加密（自动 PKCS7 填充）。
 * @param {Uint8Array} keyBytes 必须 16 字节
 * @param {Uint8Array} data 任意长度
 * @returns {Uint8Array} 16 的整数倍
 */
export function aes128EcbEncrypt(keyBytes, data) {
  if (keyBytes.length !== 16) throw new Error(`AES-128 需要 16 字节密钥，拿到 ${keyBytes.length}`);
  const rk = expandKey(keyBytes);

  // PKCS7：块长 16，所以 PKCS5Padding 与 PKCS7 等价
  const padLen = 16 - (data.length % 16);
  const padded = new Uint8Array(data.length + padLen);
  padded.set(data, 0);
  padded.fill(padLen, data.length);

  const out = new Uint8Array(padded.length);
  for (let off = 0; off < padded.length; off += 16) {
    out.set(encryptBlock(padded.subarray(off, off + 16), rk), off);
  }
  return out;
}

/**
 * SPOC 进度上报的签名参数。
 *
 *   key16 = md5(accessToken) 的前 16 个字符（ASCII，**不做 hex 解码**）
 *   param = URLEncode( Base64( AES-128-ECB( JSON ) ) )
 *
 * @param {string} accessToken SPOC 域的 access_token
 * @param {object} payload 明文 JSON 对象
 * @returns {string} 形如 `{"param":"..."}` 的完整请求体
 */
export function spocParam(accessToken, payload) {
  const key16 = md5(String(accessToken || '')).slice(0, 16);
  const cipher = aes128EcbEncrypt(utf8Bytes(key16), utf8Bytes(JSON.stringify(payload)));
  const b64 = bytesToBase64(cipher);
  return JSON.stringify({ param: encodeURIComponent(b64) });
}
