/**
 * Goalty Playmaker — GIF encoder (no DOM, no dependencies)
 *
 * A small GIF89a writer tuned for the playmaker's flat-colour field drawings: one global
 * palette (at most 32 colours unless asked otherwise), full frames, LZW compression. The
 * browser side draws each frame to a canvas and hands the RGBA pixels here.
 *
 * Loaded as a CLASSIC script so file:// works; publishes to `window.Goalty.gif`.
 */

(function (global) {
  'use strict';

  const G = (global.Goalty = global.Goalty || {});

  /** A growable byte buffer. Keeping frames in typed arrays avoids huge JS number arrays. */
  function ByteSink(cap) {
    this.buf = new Uint8Array(Math.max(64, cap | 0 || 64));
    this.len = 0;
  }

  ByteSink.prototype.ensure = function (extra) {
    const need = this.len + extra;
    if (need <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < need) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  };

  ByteSink.prototype.byte = function (b) {
    this.ensure(1);
    this.buf[this.len++] = b & 255;
  };

  ByteSink.prototype.bytes = function (arr) {
    this.ensure(arr.length);
    this.buf.set(arr, this.len);
    this.len += arr.length;
  };

  ByteSink.prototype.u16 = function (v) {
    this.byte(v & 255);
    this.byte((v >> 8) & 255);
  };

  ByteSink.prototype.take = function () {
    return this.buf.slice(0, this.len);
  };

  /**
   * Paint a name into a filesystem-safe base: letters/numbers stay, every other run becomes
   * one underscore, accents are folded when Unicode normalization is available. The result
   * always ends in `.gif` and never carries a path separator.
   */
  function fileName(raw) {
    let text = String(raw == null ? '' : raw);
    if (typeof text.normalize === 'function') {
      text = text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    }
    let base = text
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (base.length > 64) base = base.slice(0, 64).replace(/_+$/g, '');
    return `${base || 'Untitled_Play'}.gif`;
  }

  /**
   * Median-cut palette from one or more RGBA frame buffers. Histogram cells are 5 bits per
   * channel (32768 cells), which is plenty for the playmaker's handful of base colours and
   * keeps the cut fast even with several sampled frames.
   */
  function quantize(samples, maxColors = 32) {
    const cells = new Map();
    for (const data of samples || []) {
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        let r = data[i];
        let g = data[i + 1];
        let b = data[i + 2];
        if (a !== 255) {
          const u = a / 255;
          r = Math.round(r * u + 255 * (1 - u));
          g = Math.round(g * u + 255 * (1 - u));
          b = Math.round(b * u + 255 * (1 - u));
        }
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        let rec = cells.get(key);
        if (!rec) {
          rec = { r: 0, g: 0, b: 0, count: 0 };
          cells.set(key, rec);
        }
        rec.r += r;
        rec.g += g;
        rec.b += b;
        rec.count += 1;
      }
    }
    if (!cells.size) return [[0, 0, 0], [255, 255, 255]];

    let entries = [];
    for (const rec of cells.values()) {
      entries.push({ r: rec.r / rec.count, g: rec.g / rec.count, b: rec.b / rec.count, count: rec.count });
    }

    const stats = (list) => {
      let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0, count = 0;
      for (const e of list) {
        if (e.r < rMin) rMin = e.r;
        if (e.r > rMax) rMax = e.r;
        if (e.g < gMin) gMin = e.g;
        if (e.g > gMax) gMax = e.g;
        if (e.b < bMin) bMin = e.b;
        if (e.b > bMax) bMax = e.b;
        count += e.count;
      }
      const ranges = { r: rMax - rMin, g: gMax - gMin, b: bMax - bMin };
      let axis = 'r';
      if (ranges.g > ranges[axis]) axis = 'g';
      if (ranges.b > ranges[axis]) axis = 'b';
      return { entries: list, ranges, axis, count, score: count * (ranges[axis] + 1) };
    };

    let boxes = [stats(entries)];
    const target = Math.max(2, Math.min(256, maxColors | 0 || 32));
    while (boxes.length < target) {
      let best = -1;
      let bestScore = -1;
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i];
        if (box.entries.length < 2 || box.ranges[box.axis] === 0) continue;
        if (box.score > bestScore) {
          bestScore = box.score;
          best = i;
        }
      }
      if (best < 0) break;
      const box = boxes[best];
      const axis = box.axis;
      const sorted = box.entries.slice().sort((a, b) => a[axis] - b[axis]);
      const half = box.count / 2;
      let acc = 0;
      let split = 1;
      for (let i = 0; i < sorted.length - 1; i += 1) {
        acc += sorted[i].count;
        if (acc >= half) {
          split = i + 1;
          break;
        }
      }
      if (split <= 0) split = 1;
      if (split >= sorted.length) split = sorted.length - 1;
      boxes.splice(best, 1, stats(sorted.slice(0, split)), stats(sorted.slice(split)));
    }

    return boxes.map((box) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (const e of box.entries) {
        r += e.r * e.count;
        g += e.g * e.count;
        b += e.b * e.count;
        n += e.count;
      }
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    });
  }

  /**
   * Convert one RGBA frame to palette indices. A 15-bit lookup table means the nearest-colour
   * search runs once per colour cell, not once per pixel. Pass an `Int16Array(32768)` filled
   * with -1 for the fast path, or omit the cache entirely; a plain `Map` is still accepted
   * for callers that want to inspect the cache.
   */
  function nearestIndex(pal, key) {
    const cr = ((key >> 10) & 31) * 8 + 4;
    const cg = ((key >> 5) & 31) * 8 + 4;
    const cb = (key & 31) * 8 + 4;
    let best = 0;
    let bestD = Infinity;
    for (let j = 0; j < pal.length; j += 1) {
      const dr = pal[j][0] - cr;
      const dg = pal[j][1] - cg;
      const db = pal[j][2] - cb;
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    }
    return best;
  }

  function mapFrame(data, width, height, palette, cache) {
    const out = new Uint8Array(width * height);
    const lookup = cache || new Int16Array(32768).fill(-1);
    const lut = ArrayBuffer.isView(lookup) ? lookup : null;
    const pal = palette;
    for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
      let r = data[p];
      let g = data[p + 1];
      let b = data[p + 2];
      const a = data[p + 3];
      if (a !== 255) {
        const u = a / 255;
        r = Math.round(r * u + 255 * (1 - u));
        g = Math.round(g * u + 255 * (1 - u));
        b = Math.round(b * u + 255 * (1 - u));
      }
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let idx;
      if (lut) {
        idx = lut[key];
        if (idx < 0) {
          idx = nearestIndex(pal, key);
          lut[key] = idx;
        }
      } else {
        idx = lookup.get(key);
        if (idx === undefined) {
          idx = nearestIndex(pal, key);
          lookup.set(key, idx);
        }
      }
      out[i] = idx;
    }
    return out;
  }

  /** GIF LZW block compression, LSB-first code packing as the format requires. */
  function writeLzw(sink, pixels, minCodeSize) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    let codeSize = minCodeSize + 1;
    let nextCode = clear + 2;
    // Codes are < 4096 and pixels are < 256, so the (cur << 8) | k key space fits in
    // 1 << 20 entries. A typed array turns every dictionary probe into an indexed load
    // (0 means "absent" because real codes start above 0); it is zero-filled on creation.
    const dict = new Int32Array(1 << 20);
    let acc = 0;
    let bits = 0;

    const emit = (code) => {
      acc |= code << bits;
      bits += codeSize;
      while (bits >= 8) {
        sink.byte(acc & 255);
        acc >>>= 8;
        bits -= 8;
      }
    };

    emit(clear);
    if (!pixels.length) {
      emit(eoi);
      if (bits > 0) sink.byte(acc & 255);
      return;
    }

    let cur = pixels[0];
    for (let i = 1; i < pixels.length; i += 1) {
      const k = pixels[i];
      const key = (cur << 8) | k;
      const found = dict[key];
      if (found) {
        cur = found;
        continue;
      }
      emit(cur);
      if (nextCode < 4096) {
        dict[key] = nextCode;
        nextCode += 1;
        // The encoder's table is one entry ahead of the decoder's (the decoder only adds
        // after its second code), so the width grows one code later than the table fill.
        if (nextCode > 1 << codeSize && codeSize < 12) codeSize += 1;
      } else {
        emit(clear);
        dict.fill(0);
        nextCode = clear + 2;
        codeSize = minCodeSize + 1;
      }
      cur = k;
    }
    emit(cur);
    emit(eoi);
    if (bits > 0) sink.byte(acc & 255);
  }

  /**
   * Streaming GIF89a writer with a global palette and looping playback.
   * `addFrame` takes one index per pixel and a delay in centiseconds; `finish` returns the
   * complete file as a Uint8Array.
   */
  function createWriter(width, height, palette) {
    if (!(width > 0 && height > 0)) throw new Error('GIF needs a positive width and height');
    if (!palette || !palette.length) throw new Error('GIF needs a palette');
    let bits = 2;
    while (1 << bits < palette.length && bits < 8) bits += 1;
    const tableSize = 1 << bits;
    const sink = new ByteSink(2048);

    sink.bytes([71, 73, 70, 56, 57, 97]); // GIF89a
    sink.u16(width);
    sink.u16(height);
    sink.byte(0x80 | 0x70 | (bits - 1)); // global table, 8-bit resolution, table size
    sink.byte(0); // background index
    sink.byte(0); // pixel aspect ratio
    for (let i = 0; i < tableSize; i += 1) {
      const c = palette[i] || [0, 0, 0];
      sink.byte(c[0]);
      sink.byte(c[1]);
      sink.byte(c[2]);
    }
    // Netscape 2.0 application extension: loop forever.
    sink.bytes([0x21, 0xff, 0x0b]);
    sink.bytes([78, 69, 84, 83, 67, 65, 80, 69, 50, 46, 48]); // NETSCAPE2.0
    sink.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);

    let frames = 0;
    return {
      addFrame(indices, delayCs = 4) {
        const delay = Math.max(0, Math.min(65535, Math.round(delayCs)));
        // Graphic control extension: disposal = do not dispose, no transparency.
        sink.bytes([0x21, 0xf9, 0x04, 0x04]);
        sink.u16(delay);
        sink.bytes([0x00, 0x00]);
        // Image descriptor: full-canvas, global table, not interlaced.
        sink.byte(0x2c);
        sink.u16(0);
        sink.u16(0);
        sink.u16(width);
        sink.u16(height);
        sink.byte(0x00);
        sink.byte(bits); // LZW minimum code size
        const frame = new ByteSink(Math.max(1024, (width * height) >> 1));
        writeLzw(frame, indices, bits);
        const data = frame.buf.subarray(0, frame.len);
        for (let off = 0; off < data.length; off += 255) {
          const n = Math.min(255, data.length - off);
          sink.byte(n);
          sink.bytes(data.subarray(off, off + n));
        }
        sink.byte(0x00);
        frames += 1;
      },
      finish() {
        sink.byte(0x3b);
        return sink.take();
      },
      get frameCount() {
        return frames;
      },
    };
  }

  G.gif = Object.freeze({
    fileName,
    quantize,
    mapFrame,
    createWriter,
  });
})(globalThis);
