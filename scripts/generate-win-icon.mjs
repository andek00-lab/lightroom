import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const SRC_PNG = path.resolve('public/assets/aistudio/PhotoClip_e4eef5f9.png');
const OUT_DIR = path.resolve('build');
const OUT_PNG = path.join(OUT_DIR, 'icon.png');
const OUT_ICO = path.join(OUT_DIR, 'icon.ico');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter None
    rgba.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function decodePngToRgba(filePath) {
  const buf = fs.readFileSync(filePath);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = Buffer.alloc(width * height * bpp);

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcOff = y * (stride + 1) + 1;
    const dstOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcOff + x];
      const a = x >= bpp ? recon[dstOff + x - bpp] : 0;
      const b = y > 0 ? recon[dstOff - stride + x] : 0;
      const c = y > 0 && x >= bpp ? recon[dstOff - stride + x - bpp] : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff;
      recon[dstOff + x] = out;
    }
  }

  const rgba = Buffer.alloc(width * height * 4);
  if (bpp === 4) {
    recon.copy(rgba);
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgba[j] = recon[i];
      rgba[j + 1] = recon[i + 1];
      rgba[j + 2] = recon[i + 2];
      rgba[j + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function renderSquareIconRgba(src, targetSize) {
  const out = Buffer.alloc(targetSize * targetSize * 4);
  // Square crop centered on top portion matching UI logo framing (object-cover object-top)
  const cropSide = Math.min(src.width, src.height);
  const srcX0 = Math.floor((src.width - cropSide) / 2);
  const srcY0 = 0;

  const cornerRadius = targetSize * 0.18;

  for (let y = 0; y < targetSize; y++) {
    for (let x = 0; x < targetSize; x++) {
      // Box supersampling (3x3) for crisp anti-aliased edges and sharp icon scaling
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;
      const samples = 3;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / targetSize;
          const v = (y + (sy + 0.5) / samples) / targetSize;

          // Rounded square mask
          const px = u * targetSize;
          const py = v * targetSize;
          const dx = Math.max(0, Math.abs(px - targetSize / 2) - (targetSize / 2 - cornerRadius));
          const dy = Math.max(0, Math.abs(py - targetSize / 2) - (targetSize / 2 - cornerRadius));
          const inside = dx * dx + dy * dy <= cornerRadius * cornerRadius;

          const fx = srcX0 + u * (cropSide - 1);
          const fy = srcY0 + v * (cropSide - 1);
          const ix = Math.min(src.width - 2, Math.max(0, Math.floor(fx)));
          const iy = Math.min(src.height - 2, Math.max(0, Math.floor(fy)));
          const tx = fx - ix;
          const ty = fy - iy;

          const i00 = (iy * src.width + ix) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + src.width * 4;
          const i11 = i01 + 4;

          const bilerp = (ch) =>
            src.rgba[i00 + ch] * (1 - tx) * (1 - ty) +
            src.rgba[i10 + ch] * tx * (1 - ty) +
            src.rgba[i01 + ch] * (1 - tx) * ty +
            src.rgba[i11 + ch] * tx * ty;

          rAcc += bilerp(0);
          gAcc += bilerp(1);
          bAcc += bilerp(2);
          aAcc += inside ? bilerp(3) : 0;
        }
      }

      const n = samples * samples;
      const idx = (y * targetSize + x) * 4;
      out[idx] = Math.round(rAcc / n);
      out[idx + 1] = Math.round(gAcc / n);
      out[idx + 2] = Math.round(bAcc / n);
      out[idx + 3] = Math.round(aAcc / n);
    }
  }
  return out;
}

// Encode 32-bit BGRA DIB BMP payload for ICO entries <= 64px (100% NSIS + Windows Explorer compatible)
function encodeIcoBmpDib(size, rgba) {
  const headerSize = 40;
  const xorBytes = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andBytes = andRowBytes * size;
  const dib = Buffer.alloc(headerSize + xorBytes + andBytes);

  dib.writeUInt32LE(headerSize, 0); // biSize
  dib.writeInt32LE(size, 4); // biWidth
  dib.writeInt32LE(size * 2, 8); // biHeight (XOR + AND)
  dib.writeUInt16LE(1, 12); // biPlanes
  dib.writeUInt16LE(32, 14); // biBitCount
  dib.writeUInt32LE(0, 16); // BI_RGB
  dib.writeUInt32LE(xorBytes + andBytes, 20);

  // Bottom-up BGRA scanlines
  let p = headerSize;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const si = (y * size + x) * 4;
      dib[p++] = rgba[si + 2]; // B
      dib[p++] = rgba[si + 1]; // G
      dib[p++] = rgba[si]; // R
      dib[p++] = rgba[si + 3]; // A
    }
  }

  // 1-bit AND mask (bottom-up)
  const andOffset = headerSize + xorBytes;
  for (let y = size - 1; y >= 0; y--) {
    const rowStart = andOffset + (size - 1 - y) * andRowBytes;
    for (let x = 0; x < size; x++) {
      const a = rgba[(y * size + x) * 4 + 3];
      if (a < 16) {
        dib[rowStart + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return dib;
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(entries.length * 16);
  let offset = 6 + dir.length;

  entries.forEach((entry, idx) => {
    const d = idx * 16;
    dir[d] = entry.size >= 256 ? 0 : entry.size;
    dir[d + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[d + 2] = 0; // colors
    dir[d + 3] = 0; // reserved
    dir.writeUInt16LE(1, d + 4); // planes
    dir.writeUInt16LE(32, d + 6); // bpp
    dir.writeUInt32LE(entry.payload.length, d + 8);
    dir.writeUInt32LE(offset, d + 12);
    offset += entry.payload.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.payload)]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const decoded = decodePngToRgba(SRC_PNG);
const rgba256 = renderSquareIconRgba(decoded, 256);
const png256 = encodePngRgba(256, 256, rgba256);
fs.writeFileSync(OUT_PNG, png256);

const sizesBmp = [16, 32, 48, 64];
const icoEntries = sizesBmp.map((size) => ({
  size,
  payload: encodeIcoBmpDib(size, renderSquareIconRgba(decoded, size)),
}));
icoEntries.push({ size: 256, payload: png256 });

const icoBuf = buildIco(icoEntries);
fs.writeFileSync(OUT_ICO, icoBuf);

console.log(`Generated ${OUT_PNG} (${png256.length} B) and ${OUT_ICO} (${icoBuf.length} B)`);
