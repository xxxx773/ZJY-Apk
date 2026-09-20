/**
 * 最小 PNG 编解码（只用 node:zlib，不引任何图形库）。
 *
 * 编码：固定 8bit RGBA、filter 0（自己生成的图，怎么简单怎么来）。
 * 解码：8bit 的 RGB / RGBA / 灰度 / 调色板 + 全部 5 种 filter —— 够读设计稿导出的图。
 */
import zlib from 'node:zlib';

/* ------------------------------------------------------------------ 编码 */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** @param {Uint8Array} rgba 长度 w*h*4 */
export function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ 解码 */

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * @returns {{w:number,h:number,px:Uint8Array}} px 是 RGBA
 */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  let off = 8;
  let w = 0;
  let h = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idat = [];

  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      depth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = Buffer.from(data);
    else if (type === 'tRNS') trns = Buffer.from(data);
    else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8) throw new Error(`只支持 8bit，实际 ${depth}`);
  if (interlace !== 0) throw new Error('不支持交错 PNG');

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的颜色类型 ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const stride = w * bpp;
  const lines = new Uint8Array(w * h * bpp);

  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? lines[dst + x - bpp] : 0;
      const b = y > 0 ? lines[prev + x] : 0;
      const c = y > 0 && x >= bpp ? lines[prev + x - bpp] : 0;
      const v = raw[src + x];
      lines[dst + x] =
        filter === 0 ? v
          : filter === 1 ? (v + a) & 0xff
            : filter === 2 ? (v + b) & 0xff
              : filter === 3 ? (v + ((a + b) >> 1)) & 0xff
                : filter === 4 ? (v + paeth(a, b, c)) & 0xff
                  : (() => { throw new Error(`不支持的 filter ${filter}`); })();
    }
  }

  const px = new Uint8Array(w * h * 4);
  for (let i = 0, n = w * h; i < n; i++) {
    const s = i * bpp;
    const d = i * 4;
    if (colorType === 6) {
      px[d] = lines[s]; px[d + 1] = lines[s + 1]; px[d + 2] = lines[s + 2]; px[d + 3] = lines[s + 3];
    } else if (colorType === 2) {
      px[d] = lines[s]; px[d + 1] = lines[s + 1]; px[d + 2] = lines[s + 2]; px[d + 3] = 255;
    } else if (colorType === 0) {
      px[d] = px[d + 1] = px[d + 2] = lines[s]; px[d + 3] = 255;
    } else if (colorType === 4) {
      px[d] = px[d + 1] = px[d + 2] = lines[s]; px[d + 3] = lines[s + 1];
    } else {
      const p = lines[s] * 3;
      px[d] = palette[p]; px[d + 1] = palette[p + 1]; px[d + 2] = palette[p + 2];
      px[d + 3] = trns && lines[s] < trns.length ? trns[lines[s]] : 255;
    }
  }
  return { w, h, px };
}

/* --------------------------------------------------------------- 缩放 */

/** 双线性缩放（用于把设计稿缩到各密度尺寸） */
export function resizeRgba(src, sw, sh, dw, dh) {
  const out = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = ((y + 0.5) * sh) / dh - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(sh - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < dw; x++) {
      const sx = ((x + 0.5) * sw) / dw - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(sw - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const d = (y * dw + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p00 = src[(y0 * sw + x0) * 4 + c];
        const p10 = src[(y0 * sw + x1) * 4 + c];
        const p01 = src[(y1 * sw + x0) * 4 + c];
        const p11 = src[(y1 * sw + x1) * 4 + c];
        const top = p00 + (p10 - p00) * fx;
        const bot = p01 + (p11 - p01) * fx;
        out[d + c] = Math.round(top + (bot - top) * fy);
      }
    }
  }
  return out;
}
