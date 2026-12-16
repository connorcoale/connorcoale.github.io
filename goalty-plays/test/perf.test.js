/**
 * Performance-optimization regression tests.
 *
 * These don't assert wall-clock speed (that would be flaky); they pin the *semantics* the
 * fast paths must preserve:
 *   - `makePoseIndex(play)` + `poseAt(play, t, index)` is identical to the public 2-arg
 *     `poseAt(play, t)`, even when waypoints arrive unsorted and receivers are caught.
 *   - `lerpStops`'s binary search keeps the hold-before / interpolate / hold-after rules.
 *   - `gif.mapFrame`'s typed-array LUT produces exactly the same indices as the legacy Map
 *     cache (the Map path is kept for the existing cache-inspection test).
 *
 * Open perf.html in a browser for the actual timings.
 */

(function (global) {
  'use strict';

  const T = global.GoaltyTest;
  const { assert, test } = T;
  const { createPlay, lerpStops, makePoseIndex, poseAt } = global.Goalty.format;
  const { gif } = global.Goalty;

  const eq = (a, b, msg) => assert.equal(a, b, msg);

  const r2 = (v) => Math.round(v * 100) / 100;

  // Deterministic PRNG so any failure is reproducible run-to-run.
  let seed = 0x2f6e2b1;
  function rnd() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  }

  function poseJson(p) {
    return JSON.stringify({ time: r2(p.time), entities: p.entities, disc: p.disc });
  }

  test('makePoseIndex matches 2-arg poseAt across sampled times', () => {
    const play = createPlay('perf');
    const dur = play.duration;

    // Give every player a few waypoints; shuffle them so the precomputed sort in
    // `makePoseIndex` is exercised (the 2-arg path sorts too, so both must agree).
    play.entities.forEach((e, i) => {
      const keys = [];
      let t = 0;
      const steps = 2 + (i % 3);
      for (let s = 0; s < steps; s += 1) {
        t += (dur / (steps + 1)) * (0.5 + rnd() * 0.8);
        keys.push([r2(Math.min(dur, t)), e.start[0] + rnd() * 6 - 3, e.start[1] + rnd() * 6 - 3]);
      }
      // Shuffle (Fisher-Yates) so keys are out of time order.
      for (let k = keys.length - 1; k > 0; k -= 1) {
        const j = Math.floor(rnd() * (k + 1));
        [keys[k], keys[j]] = [keys[j], keys[k]];
      }
      e.waypoints = keys;
    });

    // Two throws (o1 -> o2, o2 -> o3) with flight keys; receivers must freeze at the catch.
    play.disc.states = [[0, 'o1'], [1.2, null], [2.0, 'o2'], [3.4, null], [4.0, 'o3']];
    play.disc.flight = [[1.2, 15, 12], [1.6, 20, 10], [2.0, 25, 14], [3.4, 25, 14], [4.0, 18, 8]];

    const idx = makePoseIndex(play);
    const times = [];
    for (let t = 0; t <= dur + 0.5; t += 0.1) times.push(r2(t));
    for (let k = 0; k < 40; k += 1) times.push(r2(rnd() * (dur + 1)));

    for (const t of times) {
      eq(poseJson(poseAt(play, t)), poseJson(poseAt(play, t, idx)), `pose at t=${t}`);
    }
  });

  test('lerpStops binary search keeps hold/clamp/interpolate semantics', () => {
    const s = [[1, 0, 0], [3, 4, 6], [5, 4, 6]];
    const p = (t) => JSON.stringify(lerpStops(s, t));
    eq(p(-5), '[0,0]', 'before the first key holds it');
    eq(p(1), '[0,0]', 'on the first key');
    eq(p(2), '[2,3]', 'interpolates between the first two keys');
    eq(p(3), '[4,6]', 'on the middle key');
    eq(p(4), '[4,6]', 'flat interior segment');
    eq(p(5), '[4,6]', 'on the last key');
    eq(p(99), '[4,6]', 'after the last key holds it');
    eq(JSON.stringify(lerpStops([[2, 7, 8]], 0)), '[7,8]', 'single stop clamps before');
    eq(JSON.stringify(lerpStops([[2, 7, 8]], 5)), '[7,8]', 'single stop clamps after');
    eq(lerpStops([], 1), null, 'empty returns null');
  });

  test('gif.mapFrame typed-array LUT matches the Map cache', () => {
    const pal = [
      [15, 23, 42],
      [255, 255, 255],
      [29, 78, 216],
      [219, 234, 254],
      [30, 58, 138],
      [185, 28, 28],
      [254, 226, 226],
      [127, 29, 29],
    ];
    const w = 64;
    const h = 48;
    const n = w * h;
    const data = new Uint8ClampedArray(n * 4);
    let s = 7;
    for (let i = 0; i < n; i += 1) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const c = pal[s % pal.length];
      data[i * 4] = c[0];
      data[i * 4 + 1] = c[1];
      data[i * 4 + 2] = c[2];
      // Mix in translucent pixels so the alpha-composite path is exercised too.
      data[i * 4 + 3] = s % 3 === 0 ? 128 : 255;
    }
    const a = gif.mapFrame(data, w, h, pal, new Int16Array(32768).fill(-1));
    const b = gif.mapFrame(data, w, h, pal, new Map());
    eq(Array.from(a).join(','), Array.from(b).join(','), 'identical indices from both caches');
  });
})(globalThis);
