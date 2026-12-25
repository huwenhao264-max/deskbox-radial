// Read a single icon group without starting or loading the target program.
// Synchronous reads are bounded and seek just the headers + icon bytes. This
// also covers PNG-compressed ICOs and EXE resources when Shell is unavailable.
const fs = require('fs');
const path = require('path');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

function bitmap(bytes, nativeImage) {
  if (bytes.subarray(0, 8).equals(PNG)) {
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    if (!w || w > 512 || h !== w) return null;
    return 'data:image/png;base64,' + bytes.toString('base64');
  }
  // Standard bottom-up 32-bit BGRA icon DIB. Let Windows handle old indexed
  // formats, palette entries, bitfields and AND-mask-only transparency.
  const header = bytes.readUInt32LE(0);
  const w = bytes.readInt32LE(4), h = bytes.readInt32LE(8) / 2;
  if (header !== 40 || w < 1 || w > 512 || w !== h ||
      bytes.readUInt16LE(14) !== 32 || bytes.readUInt32LE(16) !== 0 ||
      bytes.readUInt32LE(32) !== 0 || header + w * h * 4 > bytes.length) return null;
  const pixels = Buffer.alloc(w * h * 4);
  let visible = false;
  for (let y = 0; y < h; ++y) {
    let src = header + (h - 1 - y) * w * 4;
    let dst = y * w * 4;
    for (let x = 0; x < w; ++x, src += 4, dst += 4) {
      const a = bytes[src + 3];
      if (a) visible = true;
      for (let c = 0; c < 3; c++) pixels[dst + c] = Math.round(bytes[src + c] * a / 255);
      pixels[dst + 3] = a;
    }
  }
  if (!visible) return null;
  const img = nativeImage.createFromBitmap(pixels, { width: w, height: h });
  return img.isEmpty() ? null : img.toDataURL();
}

function readIconResource(file, index, nativeImage) {
  let fd;
  if (!/\.(ico|exe|dll|icl|cpl|mun)$/i.test(file) || /^[/\\]{2}/.test(file)) return null;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    let budget = 4 * 1024 * 1024;
    function read(off, len) {
      if (!Number.isSafeInteger(off) || !Number.isSafeInteger(len) || off < 0 ||
          len < 1 || len > 1024 * 1024 || off + len > stat.size || (budget -= len) < 0)
        throw Error('Invalid icon range');
      const b = Buffer.alloc(len);
      if (fs.readSync(fd, b, 0, len, off) !== len) throw Error('Short read');
      return b;
    }
    const ico = path.extname(file).toLowerCase() === '.ico';
    let group, readFrame;
    if (ico) {
      const n = read(0, 6).readUInt16LE(4);
      if (!n || n > 256) return null;
      group = read(0, 6 + n * 16);
      readFrame = pos => read(group.readUInt32LE(pos + 12), group.readUInt32LE(pos + 8));
    } else {
      if (read(0, 2).toString('ascii') !== 'MZ') return null;
      const nt = read(60, 4).readUInt32LE();
      const head = read(nt, 24);
      if (head.readUInt32LE() !== 0x4550) return null;
      const n = head.readUInt16LE(6), optLen = head.readUInt16LE(20);
      if (n > 96 || optLen > 4096) return null;
      const opt = read(nt + 24, optLen);
      const dir = {267: 96, 523: 112}[opt.readUInt16LE()];
      if (!dir || opt.readUInt32LE(dir - 4) < 3) return null;
      const root = opt.readUInt32LE(dir + 16), size = opt.readUInt32LE(dir + 20);
      if (!root || !size) return null;
      const sec = read(nt + 24 + optLen, n * 40);
      function atRva(rva, len) {
        for (let i = 0; i < n * 40; i += 40) {
          const delta = rva - sec.readUInt32LE(i + 12);
          if (delta >= 0 && delta + len <= sec.readUInt32LE(i + 16))
            return read(sec.readUInt32LE(i + 20) + delta, len);
        }
        throw Error('Invalid resource RVA');
      }
      function res(off, len) {
        if (off + len > size) throw Error('Outside resources');
        return atRva(root + off, len);
      }
      function entries(ptr) {
        if (!(ptr & 0x80000000)) throw Error('Expected directory');
        const off = ptr & 0x7fffffff;
        const d = res(off, 16), count = d.readUInt16LE(12) + d.readUInt16LE(14);
        if (!count || count > 16384) throw Error('Invalid directory count');
        const table = res(off + 16, count * 8);
        return Array.from({ length: count }, (_, i) => ({
          id: table.readUInt32LE(i * 8), ptr: table.readUInt32LE(i * 8 + 4)
        }));
      }
      function leaf(e) {
        const lang = entries(e.ptr)[0];
        if (lang.ptr & 0x80000000) throw Error('Expected leaf');
        const r = res(lang.ptr, 16);
        return atRva(r.readUInt32LE(), r.readUInt32LE(4));
      }
      const types = entries(0x80000000);
      const groups = entries(types.find(t => t.id === 14).ptr);
      group = leaf(index < 0 ? groups.find(g => g.id === -index) : groups[index]);
      const frames = entries(types.find(t => t.id === 3).ptr);
      readFrame = pos => leaf(frames.find(f => f.id === group.readUInt16LE(pos + 12)));
    }
    if (group.readUInt32LE(0) !== 65536) return null;
    const count = group.readUInt16LE(4), stride = ico ? 16 : 14;
    if (count < 1 || count > 256 || 6 + count * stride > group.length) return null;
    const frames = Array.from({ length: count }, (_, i) => 6 + i * stride);
    const score = p => (group[p] || 256) * 256 + Math.min(group.readUInt16LE(p + 6), 64);
    for (const p of frames.sort((a,b) => score(b) - score(a)).slice(0, 16)) {
      try {
        const data = bitmap(readFrame(p), nativeImage);
        if (data) return data;
      } catch { /* try a smaller frame */ }
    }
  } catch { /* Windows may still resolve this resource */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return null;
}

module.exports = { readIconResource };
