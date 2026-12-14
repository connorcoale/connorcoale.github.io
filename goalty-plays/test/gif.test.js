/**
 * GIF encoder tests: file naming, palette quantization, and a real LZW round-trip
 * through a tiny decoder written from the GIF89a spec.
 */

(function (global) {
  'use strict';

  const { assert, test } = global.GoaltyTest;
  const { gif } = global.Goalty;

  const eq = (a, b, msg) => assert.equal(a, b, msg);
  const ok = (v, msg) => assert.ok(v, msg);

  const u16 = (b, p) => b[p] | (b[p + 1] << 8);

  function readSubBlocks(bytes, pos) {
    const parts = [];
    while (pos < bytes.length) {
      const n = bytes[pos++];
      if (!n) break;
      parts.push(bytes.subarray(pos, pos + n));
      pos += n;
    }
    let total = 0;
    for (const p of parts) total += p.length;
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return { data: out, pos };
  }

  function lzwDecode(data, minCodeSize) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    let codeSize = minCodeSize + 1;
    let next = clear + 2;
    let dict = [];
    for (let i = 0; i < clear; i += 1) dict[i] = [i];
    let bitPos = 0;
    const read = () => {
      let v = 0;
      for (let i = 0; i < codeSize; i += 1) {
        const bit = (data[bitPos >> 3] >> (bitPos & 7)) & 1;
        v |= bit << i;
        bitPos += 1;
      }
      return v;
    };
    const out = [];
    let prev = null;
    for (;;) {
      const code = read();
      if (code === clear) {
        dict = [];
        for (let i = 0; i < clear; i += 1) dict[i] = [i];
        next = clear + 2;
        codeSize = minCodeSize + 1;
        prev = null;
        continue;
      }
      if (code === eoi) break;
      let entry;
      if (code < clear) entry = dict[code];
      else if (code >= clear + 2 && code < next) entry = dict[code];
      else if (code === next && prev) entry = prev.concat(prev[0]);
      else throw new Error(`bad LZW code ${code} (next ${next})`);
      for (const v of entry) out.push(v);
      if (prev) {
        if (next < 4096) {
          dict[next] = prev.concat(entry[0]);
          next += 1;
          if (next === 1 << codeSize && codeSize < 12) codeSize += 1;
        }
      }
      prev = entry;
    }
    return out;
  }

  function parseGif(bytes) {
    const sig = String.fromCharCode(...bytes.subarray(0, 6));
    const width = u16(bytes, 6);
    const height = u16(bytes, 8);
    const packed = bytes[10];
    const gct = [];
    let pos = 13;
    const tableSize = 1 << ((packed & 7) + 1);
    for (let i = 0; i < tableSize; i += 1) {
      gct.push([bytes[pos], bytes[pos + 1], bytes[pos + 2]]);
      pos += 3;
    }
    const frames = [];
    let loops = false;
    while (pos < bytes.length) {
      const marker = bytes[pos++];
      if (marker === 0x3b) break;
      if (marker === 0x21) {
        const label = bytes[pos++];
        if (label === 0xff) {
          const n = bytes[pos++];
          const name = String.fromCharCode(...bytes.subarray(pos, pos + n));
          pos += n;
          if (name === 'NETSCAPE2.0') loops = true;
          pos = readSubBlocks(bytes, pos).pos;
        } else if (label === 0xf9) {
          const n = bytes[pos++];
          const block = bytes.subarray(pos, pos + n);
          pos += n;
          const term = bytes[pos++];
          eq(term, 0, 'GCE terminator');
          frames.push({ delay: u16(block, 1), disposal: (block[0] >> 2) & 7 });
        } else {
          const n = bytes[pos++];
          pos += n;
          pos = readSubBlocks(bytes, pos).pos;
        }
      } else if (marker === 0x2c) {
        pos += 8; // left, top, width, height
        const imgPacked = bytes[pos++];
        const minCodeSize = bytes[pos++];
        const sub = readSubBlocks(bytes, pos);
        pos = sub.pos;
        const frame = frames[frames.length - 1];
        frame.minCodeSize = minCodeSize;
        frame.indices = lzwDecode(sub.data, minCodeSize);
        frame.localTable = !!(imgPacked & 0x80);
      } else {
        throw new Error(`unexpected GIF marker ${marker}`);
      }
    }
    return { sig, width, height, gct, frames, loops, pos, packed };
  }

  test('gif.fileName sanitizes with underscores and ends in .gif', () => {
    eq(gif.fileName('My Play'), 'My_Play.gif');
    eq(gif.fileName('  Endzone / Strike #1!  '), 'Endzone_Strike_1.gif');
    eq(gif.fileName('already_safe-name'), 'already_safe_name.gif');
    eq(gif.fileName('...'), 'Untitled_Play.gif');
    eq(gif.fileName(''), 'Untitled_Play.gif');
    ok(gif.fileName('x'.repeat(200)).length <= 68, 'long names are capped');
    ok(gif.fileName('../../evil').endsWith('.gif') && !gif.fileName('../../evil').includes('/'));
  });

  test('gif.quantize builds a compact palette covering the main flat colours', () => {
    const data = new Uint8ClampedArray(4 * 100);
    for (let i = 0; i < 100; i += 1) {
      const c = i < 70 ? [255, 255, 255] : i < 85 ? [219, 234, 254] : [15, 23, 42];
      data[i * 4] = c[0];
      data[i * 4 + 1] = c[1];
      data[i * 4 + 2] = c[2];
      data[i * 4 + 3] = 255;
    }
    const pal = gif.quantize([data], 32);
    ok(pal.length >= 2 && pal.length <= 32, `palette size ${pal.length}`);
    ok(pal.some((c) => c[0] === 255 && c[1] === 255 && c[2] === 255), 'contains white');
    ok(pal.some((c) => c[0] < 40 && c[1] < 40 && c[2] < 60), 'contains dark ink');
  });

  test('GIF writer round-trips LZW indices and frame delays', () => {
    const palette = [
      [255, 255, 255],
      [15, 23, 42],
      [219, 234, 254],
      [185, 28, 28],
      [29, 78, 216],
      [254, 226, 226],
      [30, 58, 138],
      [127, 29, 29],
    ];
    const w = 37;
    const h = 29;
    // Noise plus flat runs: enough distinct codes to cross LZW code-size boundaries.
    const frameA = new Uint8Array(w * h);
    const frameB = new Uint8Array(w * h);
    let seed = 7;
    for (let i = 0; i < w * h; i += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      frameA[i] = seed % palette.length;
      frameB[i] = i < w * h / 2 ? 0 : seed % palette.length;
    }
    const writer = gif.createWriter(w, h, palette);
    writer.addFrame(frameA, 4);
    writer.addFrame(frameB, 5);
    const bytes = writer.finish();
    eq(writer.frameCount, 2, 'two frames written');
    const parsed = parseGif(bytes);
    eq(parsed.sig, 'GIF89a', 'signature');
    eq(parsed.width, w, 'width');
    eq(parsed.height, h, 'height');
    ok(parsed.loops, 'loops via NETSCAPE2.0');
    eq(parsed.frames.length, 2, 'two frames parsed');
    eq(parsed.frames[0].delay, 4, 'frame 0 delay');
    eq(parsed.frames[1].delay, 5, 'frame 1 delay');
    eq(parsed.frames[0].indices.length, w * h, 'frame 0 length');
    eq(parsed.frames[1].indices.length, w * h, 'frame 1 length');
    for (let i = 0; i < w * h; i += 1) {
      if (parsed.frames[0].indices[i] !== frameA[i]) {
        throw new Error(`frame 0 pixel ${i}: ${parsed.frames[0].indices[i]} != ${frameA[i]}`);
      }
      if (parsed.frames[1].indices[i] !== frameB[i]) {
        throw new Error(`frame 1 pixel ${i}: ${parsed.frames[1].indices[i]} != ${frameB[i]}`);
      }
    }
  });

  test('gif.mapFrame maps flat colours to exact palette entries and caches cells', () => {
    const pal = [
      [255, 255, 255],
      [15, 23, 42],
      [255, 0, 0],
      [0, 255, 0],
    ];
    const data = new Uint8ClampedArray([
      255, 255, 255, 255,
      15, 23, 42, 255,
      250, 2, 2, 255,
      0, 250, 0, 255,
    ]);
    const cache = new Map();
    const out = gif.mapFrame(data, 4, 1, pal, cache);
    eq(Array.from(out).join(','), '0,1,2,3', 'indices');
    ok(cache.size >= 4, 'mapping cached by colour cell');
  });
})(globalThis);
