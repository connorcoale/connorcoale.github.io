/**
 * Goalty Playmaker — drawn paths → timed keyframes
 *
 * Pure geometry: no DOM, no globals beyond `window.Goalty`. The recorder hands these
 * functions the raw pointer samples (already corrected for the grab offset and clamped to
 * the field) and gets back the `[t, x, y]` keys the file stores.
 *
 * Three jobs, each with a reason:
 *
 *   simplify  a drag is 50–400 samples; a keyframe list is not. Ramer–Douglas–Peucker
 *             throws away every point that is within `tol` of the line between its
 *             neighbours, so a straight run becomes two keys and a curve keeps its shape.
 *   resample  only when the simplified path still has more points than the key budget
 *             allows: the shape is kept and the vertex count comes down.
 *   trackKeys simplify + (resample) + a share of the duration by arc length.
 *
 * There is deliberately no "one key every N milliseconds" pass. The file stores a
 * piecewise-linear path, so the simplified vertices *are* the curve: giving each segment a
 * time proportional to its length plays the drawn path back at a constant speed with the
 * fewest keys that can describe it. Adding keys along a straight run would cost bytes and
 * buy nothing.
 *
 * Loaded as a CLASSIC script after field.js (no ES modules, so file:// works);
 * publishes to `window.Goalty.path`.
 */

(function (global) {
  'use strict';

  const G = (global.Goalty = global.Goalty || {});

  /** How far a drawn point may sit off its neighbours' chord before it is kept, in yards. */
  const TOLERANCE = 0.15;

  const r2 = (v) => Math.round(v * 100) / 100;

  /* ------------------------------------------------------------------ helpers */

  /** Perpendicular distance from `p` to the segment ab — the RDP measure. */
  function distanceToLine(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len;
  }

  /**
   * Ramer–Douglas–Peucker, iterative so a long drag cannot blow the stack.
   * The first and last points always survive, so a track keeps both ends.
   */
  function simplify(points, tol) {
    const src = Array.isArray(points) ? points.filter((p) => Array.isArray(p) && p.length >= 2) : [];
    if (src.length < 3 || !(tol > 0)) return src.map((p) => p.slice());
    const keep = src.map(() => false);
    keep[0] = true;
    keep[src.length - 1] = true;
    const stack = [[0, src.length - 1]];
    while (stack.length) {
      const [i, j] = stack.pop();
      let far = -1;
      let farD = 0;
      for (let k = i + 1; k < j; k += 1) {
        const d = distanceToLine(src[k], src[i], src[j]);
        if (d > farD) {
          farD = d;
          far = k;
        }
      }
      if (far > 0 && farD > tol) {
        keep[far] = true;
        stack.push([i, far], [far, j]);
      }
    }
    // `slice` rather than a fresh pair: a caller may have attached a column to each point
    // (a shared clock), and a vertex's columns must survive the same filter as the vertex.
    return src.filter((_, i) => keep[i]).map((p) => p.slice());
  }

  /** Total drawn length, in yards. */
  function arcLength(points) {
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
      total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    }
    return total;
  }

  /**
   * `n` points spaced evenly *by distance* along the polyline, both ends included.
   * Equal time steps on these keys is then equal speed on the field, which is what makes a
   * paused drag not look like a stutter.
   */
  function resample(points, n) {
    const src = Array.isArray(points) ? points : [];
    const want = Math.max(2, Math.round(n) || 2);
    if (src.length < 2) {
      const only = src[0] ? [src[0][0], src[0][1]] : [0, 0];
      return src.length === 1 ? [only, [only[0], only[1]]] : [];
    }
    const total = arcLength(src);
    if (!(total > 1e-9)) return [src[0].slice(0, 2), src[src.length - 1].slice(0, 2)];
    const step = total / (want - 1);
    const out = [[src[0][0], src[0][1]]];
    let seg = 1;
    let walked = 0;
    for (let k = 1; k < want - 1; k += 1) {
      const target = step * k;
      while (seg < src.length - 1) {
        const a = src[seg - 1];
        const b = src[seg];
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (walked + segLen >= target) break;
        walked += segLen;
        seg += 1;
      }
      const a = src[seg - 1];
      const b = src[seg] || a;
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u = segLen > 1e-9 ? (target - walked) / segLen : 0;
      out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
    }
    const last = src[src.length - 1];
    out.push([last[0], last[1]]);
    return out;
  }

  /* ------------------------------------------------------------------ tracks */

  /**
   * A drawn path becomes timed keys: `[[t, x, y], …]` from `t0` to `t0 + duration`, each
   * segment taking a share of the time equal to its share of the length. Coordinates are
   * rounded to the file's two decimals, and a vertex that collapses onto its neighbour at
   * that precision is dropped — a key 0.001 yd away only costs bytes.
   *
   * `cap` is the caller's remaining key budget for that object (`LIMITS.waypoints` minus
   * whatever is already there); over it, the path is respaced down rather than truncated,
   * so the track still ends where the drag ended.
   */
  /**
   * Raw pointer samples → the `[t, x, y]` keys a track stores.
   *
   * `clock` is optional and is what makes a *pair* stay a pair. Two objects moved by one
   * gesture are sampled at the same instants, but their paths are different lengths — timed
   * independently, the attacker's 4 yd of arc and the defender's 3 yd would each be stretched
   * over the whole duration, so the two tracks would drift apart as they play. Handing both
   * tracks the clock of the gesture (`clock[i]` = distance covered by the *gesture* when
   * sample i was taken) puts every vertex at the moment it was actually drawn, whatever
   * each track's own length is.
   */
  function trackKeys(points, t0, duration, cap = Infinity, clock = null) {
    const dt = Math.max(0, Number(duration) || 0);
    const start = Number(t0) || 0;
    const src = Array.isArray(points) ? points.filter((p) => Array.isArray(p) && p.length >= 2) : [];
    const ticks = Array.isArray(clock) && clock.length === src.length ? clock : null;
    const tagged = ticks ? src.map((p, i) => [p[0], p[1], Number(ticks[i]) || 0]) : src;
    let pts = simplify(tagged, TOLERANCE);
    const room = Math.max(2, Math.floor(cap) || Infinity);
    if (pts.length > room) {
      // Spacing the keys out by distance would throw the clock away, so with one attached the
      // surplus vertices are dropped by index instead: shape and timing both survive.
      if (ticks) {
        const stride = Math.ceil(pts.length / room);
        const kept = pts.filter((_, i) => i % stride === 0);
        if (kept[kept.length - 1] !== pts[pts.length - 1]) kept.push(pts[pts.length - 1]);
        pts = kept;
      } else {
        pts = resample(pts, room);
      }
    }
    if (pts.length === 0) return [];
    if (pts.length === 1) return [[r2(start), r2(pts[0][0]), r2(pts[0][1])]];

    // Walk the path once, then hand out the duration in proportion to distance covered —
    // or, for a paired draw, in proportion to the gesture's own clock.
    let travelled;
    if (ticks) {
      travelled = pts.map((p) => p[2]);
    } else {
      travelled = [0];
      for (let i = 1; i < pts.length; i += 1) {
        travelled.push(travelled[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
      }
    }
    const from = travelled[0];
    const total = travelled[travelled.length - 1] - from;
    const out = [];
    for (let i = 0; i < pts.length; i += 1) {
      const x = r2(pts[i][0]);
      const y = r2(pts[i][1]);
      const share = total > 1e-9 ? (travelled[i] - from) / total : i / (pts.length - 1);
      const t = i === pts.length - 1 ? r2(start + dt) : r2(start + dt * share);
      const prev = out[out.length - 1];
      const last = i === pts.length - 1;
      if (prev && prev[1] === x && prev[2] === y && !last) continue; // collapsed at 2dp
      if (prev && prev[0] === t && !last) continue; // two vertices inside one 1/100 s
      out.push([t, x, y]);
    }
    return out;
  }

  /** Cumulative distance along a path, one entry per point — the gesture's clock. */
  function progress(points) {
    const src = Array.isArray(points) ? points : [];
    const out = [];
    let total = 0;
    for (let i = 0; i < src.length; i += 1) {
      if (i > 0) total += Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1]);
      out.push(total);
    }
    return out;
  }

  G.path = Object.freeze({
    TOLERANCE,
    simplify,
    arcLength,
    resample,
    progress,
    trackKeys,
  });
})(globalThis);
