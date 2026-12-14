/**
 * Path tests: a drawn polyline becomes timed keys. Pure geometry, no DOM.
 */

(function (global) {
  'use strict';

  const { test, assert } = global.GoaltyTest;
  const { TOLERANCE, simplify, arcLength, resample, progress, trackKeys } = global.Goalty.path;

  /** A straight line of n points, so simplification has something to throw away. */
  const line = (n, x0 = 0, y0 = 0, x1 = 10, y1 = 0) =>
    Array.from({ length: n }, (_, i) => [x0 + ((x1 - x0) * i) / (n - 1), y0 + ((y1 - y0) * i) / (n - 1)]);

  test('simplify keeps the ends and drops what is already straight', () => {
    const pts = line(11);
    const out = simplify(pts, 0.05);
    assert.deepEqual(out, [[0, 0], [10, 0]], 'a straight drag is two keys');

    // a deliberate corner survives: it is far from the chord
    const corner = [[0, 0], [5, 0], [5, 6]];
    assert.deepEqual(simplify(corner, 0.1), [[0, 0], [5, 0], [5, 6]], 'a corner is a corner');

    // the same corner, simplified hard, is just its ends
    assert.deepEqual(simplify(corner, 4), [[0, 0], [5, 6]], 'a big tolerance eats the corner');

    // short input and junk pass through, so a one-point tap cannot crash the recorder
    assert.deepEqual(simplify([[3, 4]], 0.1), [[3, 4]]);
    assert.deepEqual(simplify([], 0.1), []);
    assert.deepEqual(simplify(null, 0.1), []);
    assert.deepEqual(simplify([[0, 0], [1, 1]], 0.1), [[0, 0], [1, 1]], 'two points are already minimal');
  });

  test('simplify leaves the end points alone, whatever the tolerance', () => {
    const pts = [[0, 0], [1, 0.2], [2, -0.1], [3, 0], [4, 0.3], [5, 0]];
    const out = simplify(pts, 10);
    assert.deepEqual(out, [[0, 0], [5, 0]], 'even at a huge tolerance both ends survive');
  });

  test('arcLength measures the drawn path, not the straight line', () => {
    assert.equal(arcLength([[0, 0], [3, 0], [3, 4]]), 7, '3 + 4');
    assert.equal(arcLength([[0, 0]]), 0, 'a single point has no length');
    assert.equal(arcLength([]), 0);
  });

  test('resample spaces points evenly along the path', () => {
    const pts = resample([[0, 0], [10, 0]], 5);
    assert.equal(pts.length, 5);
    assert.deepEqual(pts.map((p) => Math.round(p[0] * 100) / 100), [0, 2.5, 5, 7.5, 10], 'even steps');

    // an L: the sample at 2/3 of the way round has turned the corner
    const l = resample([[0, 0], [4, 0], [4, 8]], 4);
    assert.deepEqual(l, [[0, 0], [4, 0], [4, 4], [4, 8]], 'points land on the corner and past it');

    assert.equal(resample([[1, 1], [1, 1]], 4).length, 2, 'a zero-length drag stays two points');
    assert.equal(resample([], 4).length, 0, 'nothing in, nothing out');
    // asking for fewer than two still gives two
    assert.equal(resample([[0, 0], [1, 1]], 1).length, 2);
  });

  test('the tolerance is a quarter of a player radius', () => {
    assert.ok(TOLERANCE > 0.05 && TOLERANCE < 0.3, `sane smoothing (${TOLERANCE} yd)`);
  });

  test('a straight drag is two keys, however many samples it took', () => {
    assert.deepEqual(trackKeys(line(200), 0, 3), [
      [0, 0, 0],
      [3, 10, 0],
    ], 'no filler keys along a straight run');
  });

  test('trackKeys turns a drawn path into timed keys', () => {
    const keys = trackKeys(line(21), 2, 4);
    assert.equal(keys[0][0], 2, 'starts at t0');
    assert.equal(keys[keys.length - 1][0], 6, 'ends at t0 + duration');
    assert.equal(keys[keys.length - 1][1], 10, 'ends where the drag ended');
    // times climb, coordinates are 2dp, and the straight drag is only two keys
    for (let i = 1; i < keys.length; i += 1) assert.ok(keys[i][0] > keys[i - 1][0], 'time climbs');
    for (const k of keys) {
      assert.equal(k.length, 3);
      assert.equal(Math.round(k[1] * 100) / 100, k[1], 'x is 2dp');
      assert.equal(Math.round(k[2] * 100) / 100, k[2], 'y is 2dp');
    }
    assert.deepEqual(trackKeys(line(21), 0, 4), [
      [0, 0, 0],
      [4, 10, 0],
    ], 'a straight drag is start and end');
  });

  test('trackKeys respects the key budget without losing the ends', () => {
    const curve = Array.from({ length: 60 }, (_, i) => [Math.sin(i / 6) * 5, i / 6]);
    const keys = trackKeys(curve, 0, 20, 5);
    assert.ok(keys.length <= 5, `stayed inside the budget (${keys.length})`);
    assert.ok(keys.length >= 2, 'kept a start and an end');
    assert.equal(keys[keys.length - 1][1], Math.round(curve[curve.length - 1][0] * 100) / 100);
  });

  test('trackKeys keeps curves curved', () => {
    // a quarter circle of radius 4, sampled finely
    const arc = Array.from({ length: 80 }, (_, i) => {
      const a = (Math.PI / 2) * (i / 79);
      return [Math.cos(a) * 4, Math.sin(a) * 4];
    });
    const keys = trackKeys(arc, 0, 2);
    assert.ok(keys.length > 2, 'a curve gets more than its two ends');
    // every key is on (or within rounding of) the circle
    for (const [, x, y] of keys) {
      assert.ok(Math.abs(Math.hypot(x, y) - 4) < 0.16, `radius held at (${x}, ${y})`);
    }
    const drawn = arcLength(keys.map(([, x, y]) => [x, y]));
    assert.ok(Math.abs(drawn - arcLength(arc)) < 0.1, 'the drawn length survives');
  });

  test('progress is cumulative distance, one entry per sample', () => {
    assert.deepEqual(progress([[0, 0], [3, 4], [3, 14]]), [0, 5, 15], 'pythagorean steps');
    assert.deepEqual(progress([[2, 2]]), [0], 'a single sample has covered nothing');
    assert.deepEqual(progress([]), [], 'nothing drawn, nothing timed');
  });

  test('a paired track borrows the gesture clock, so the pair stays a pair', () => {
    // One gesture: the attacker covers 10 yd, its marker covers 5 — sampled at the same
    // instants. Timed independently each is stretched over the whole duration, and the pair
    // drifts apart as it plays; on one clock every vertex lands when it was drawn.
    const bent = [[0, 0], [2, 0], [2, 6], [8, 6]]; // 14 yd of path
    const clock = progress(bent);

    // A marker that only covers a third of the ground, drawn at the same instants.
    const marker = [[4, 4], [5, 5], [6, 9], [8, 10]]; // 7.8 yd of path, no collinear vertices
    const alone = trackKeys(marker, 0, 7);
    const shared = trackKeys(marker, 0, 7, Infinity, clock);

    assert.equal(shared[0][0], 0, 'starts at t0');
    assert.equal(shared[shared.length - 1][0], 7, 'ends exactly at the end');
    assert.deepEqual(shared.map(([t]) => t), [0, 1, 4, 7],
      'vertex times come from the gesture clock, not from the marker\'s own shorter path');
    assert.deepEqual(alone.map(([t]) => t), [0, 1.27, 4.99, 7],
      'timed alone, the same marker stretches its own path over the whole duration');
  });

  test('the clock survives the key budget being cut', () => {
    const pts = Array.from({ length: 40 }, (_, i) => [i * 0.1, Math.sin(i * 0.3) * 2]);
    const clock = progress(pts);
    const keys = trackKeys(pts, 1, 3, 6, clock);
    assert.ok(keys.length <= 6, 'the budget is respected');
    assert.equal(keys[0][0], 1, 'starts at t0');
    assert.equal(keys[keys.length - 1][0], 4, 'ends at t0 + duration');
    for (let i = 1; i < keys.length; i += 1) {
      assert.ok(keys[i][0] >= keys[i - 1][0], 'time never runs backwards');
    }
  });
})(globalThis);
