/**
 * Milestone 0 acceptance test: a hand-written .glt file must round-trip through the
 * loader with no loss and no drift, and the loader must be hostile to bad input.
 *
 * Run with: ./test/run.sh, or open test/index.html in a browser (no server needed).
 */

(function (global) {
  'use strict';

  const T = global.GoaltyTest;
  const { assert, test } = T;
  const { byteLength, readFixture } = T.env;

  const {
    FORMAT,
    GltError,
    LIMITS,
    VERSION,
    createPlay,
    normalize,
    parse,
    serialize,
    validate,
  } = global.Goalty.format;
  const { LAYOUT_IDS, betweenPoint, clampToField, fieldRef, getLayout, isInsideField, zoneAt } = global.Goalty.field;

const exampleText = readFixture('examples/clear-side-pick-and-roll.glt');

// The example lives on disk; a bare JS shell has no filesystem, so those tests skip
// there instead of failing. node, deno, and the browser all run them.
const NO_FS = 'needs a filesystem (run under node/deno, or open test/index.html)';
const withExample = exampleText ? test : (name) => test.skip(name, NO_FS);

/* ------------------------------------------------------------- the example */

withExample('hand-written example loads cleanly', () => {
  const { play, warnings } = parse(exampleText);
  assert.deepEqual(warnings, [], 'example should not need fixing');
  assert.equal(play.format, FORMAT);
  assert.equal(play.version, VERSION);
  assert.equal(play.name, 'Clear-side pick and roll');
  assert.equal(play.field.layout, 'usa-4v4-rect');
  assert.equal(play.duration, 10);
  assert.equal(play.entities.length, 8);
  assert.equal(play.entities.filter((e) => e.team === 'O').length, 4);
  assert.equal(play.entities.filter((e) => e.team === 'D').length, 4);
  assert.equal(play.disc.states[0][1], 'o1');
  assert.equal(play.disc.states.at(-1)[1], 'o4');
});

withExample('example waypoints are sorted and inside the field', () => {
  const layout = getLayout('usa-4v4-rect');
  const { play } = parse(exampleText);
  for (const e of play.entities) {
    const times = e.waypoints.map((w) => w[0]);
    assert.deepEqual(times, [...times].sort((a, b) => a - b), `${e.id} not sorted`);
    for (const [, x, y] of e.waypoints) {
      assert.ok(isInsideField(layout, [x, y]), `${e.id} waypoint (${x}, ${y}) off field`);
    }
  }
});

/* ------------------------------------------------------------- round trips */

withExample('example round-trips through serialize -> parse with zero loss', () => {
  const first = parse(exampleText).play;
  const once = serialize(first);
  const second = parse(once).play;
  assert.deepEqual(second, first);
  assert.equal(serialize(second), once, 'serialization must be deterministic');
});

withExample('serialization is idempotent and stable across repeated passes', () => {
  let text = serialize(parse(exampleText).play);
  for (let i = 0; i < 5; i += 1) {
    const next = serialize(parse(text).play);
    assert.equal(next, text);
    text = next;
  }
});

test('a freshly created play round-trips', () => {
  const play = createPlay('Test play');
  const text = serialize(play);
  const back = parse(text).play;
  assert.deepEqual(back, play);
  assert.equal(back.entities.length, 8);
  assert.deepEqual(
    back.entities.map((e) => e.team),
    ['O', 'O', 'O', 'O', 'D', 'D', 'D', 'D'],
  );
});

test('betweenPoint stands between two points and never past the middle', () => {
  assert.deepEqual(betweenPoint([0, 0], [10, 0], 2), [2, 0], 'gap away, toward the target');
  assert.deepEqual(betweenPoint([0, 0], [0, 8], 3), [0, 3], 'works on any bearing');
  assert.deepEqual(betweenPoint([0, 0], [10, 0], 8), [5, 0], 'clamped to the midpoint');
  assert.deepEqual(betweenPoint([4, 4], [4, 4 - 10], 1.4), [4, 2.6], 'reads the target back the other way');
  assert.equal(betweenPoint([5, 5], [5, 5], 1.4), null, 'coincident points have no between');
  assert.equal(betweenPoint([0, 0], [1, 0], 2, 1.4), null, 'no room at a sane spacing');
  assert.deepEqual(betweenPoint([0, 0], [6, 0], 2, 1.4), [2, 0], 'room to spare is used');
  // a defender placed this way touches but never overlaps its attacker, at any distance
  for (const d of [0.1, 1, 3, 7, 40]) {
    const p = betweenPoint([0, 0], [d, 0], 1.4, 1.4);
    assert.ok(p === null || Math.abs(p[0] - Math.min(1.4, d / 2)) < 0.011, `belt ${d}`);
  }
});

test('a fresh play starts 4v4 in a goal-area set', () => {
  const play = createPlay('set');
  const layout = getLayout('usa-4v4-rect');
  const start = (id) => play.entities.find((e) => e.id === id).start;
  const cy = layout.width / 2;
  const [leftPole, rightPole] = [16, 10]; // screen-side poles: the goal is drawn at the bottom
  assert.deepEqual(start('o1'), [27.67, cy], 'o1: 5 yd north of the brick');
  assert.deepEqual(start('o2'), [30.67, leftPole + 1], 'o2: 2 yd north of the brick, 1 yd left of the left pole');
  assert.deepEqual(start('o3'), [30.67, rightPole - 1], 'o3: 2 yd north of the brick, 1 yd right of the right pole');
  assert.deepEqual(start('o4'), [41, cy], 'o4: 1 yd south of the reverse brick');
  assert.deepEqual(layout.brick, [32.666666666666664, cy]);
  assert.deepEqual(layout.reverseBrick, [40, cy]);
  // every defender touches their attacker and stands on the goal side of them
  for (const n of [1, 2, 3, 4]) {
    const o = start(`o${n}`);
    const d = start(`d${n}`);
    const gap = Math.hypot(d[0] - o[0], d[1] - o[1]);
    assert.ok(Math.abs(gap - 1.4) < 0.02, `d${n} is tangent to o${n} (${gap.toFixed(2)} yd)`);
    const toBrick = (p) => Math.hypot(p[0] - layout.reverseBrick[0], p[1] - layout.reverseBrick[1]);
    assert.ok(toBrick(d) < toBrick(o), `d${n} is between o${n} and the reverse brick`);
  }
  // no two markers overlap, and no attacker is closer to a wrong defender than that
  for (let i = 0; i < play.entities.length; i += 1) {
    for (let j = i + 1; j < play.entities.length; j += 1) {
      const a = play.entities[i].start;
      const b = play.entities[j].start;
      assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 1.38, `${play.entities[i].id}/${play.entities[j].id} overlap`);
    }
  }
});

withExample('pretty output parses to the same play as compact output', () => {
  const play = parse(exampleText).play;
  assert.deepEqual(parse(serialize(play, { pretty: true })).play, play);
});

withExample('serialized files stay small', () => {
  const bytes = byteLength(serialize(parse(exampleText).play));
  assert.ok(bytes < 4096, `expected a compact file, got ${bytes} bytes`);
});

/* ------------------------------------------------------------ coercions */

test('clamps duration, coordinates and duplicate waypoint times', () => {
  const { play, warnings } = normalize({
    format: FORMAT,
    version: 1,
    name: '  messy  ',
    field: fieldRef('usa-4v4-rect'),
    duration: 99,
    entities: [
      {
        id: 'o1',
        team: 'O',
        label: '1',
        start: [-5, 999],
        facing: 725,
        // unsorted, duplicate t, one off-field, one malformed
        waypoints: [
          [5, 20, 13],
          [1, 10, 13],
          [1, 12, 14],
          [2, -40, 13],
          [3, 'nope', 13],
        ],
      },
    ],
    disc: { states: [[0, 'o1']], flight: [] },
  });

  assert.equal(play.duration, LIMITS.durationMax);
  assert.equal(play.name, 'messy');
  const e = play.entities[0];
  assert.ok(e.start[0] >= 0 && e.start[0] <= 46);
  assert.ok(e.start[1] >= 0 && e.start[1] <= 26);
  assert.equal(e.facing, 5); // 725 -> 5
  assert.deepEqual(
    e.waypoints.map((w) => w[0]),
    [1, 2, 5],
  );
  assert.deepEqual(e.waypoints[0], [1, 12, 14], 'duplicate t keeps the last one');
  assert.ok(e.waypoints[1][1] >= 0, 'off-field waypoint pulled inside');
  assert.ok(warnings.length > 0);
  // and the result is itself stable
  assert.equal(serialize(play), serialize(normalize(play).play));
});

test('unknown disc owner becomes an in-flight disc', () => {
  const { play, warnings } = normalize({
    format: FORMAT,
    version: 1,
    name: 'ghost holder',
    field: fieldRef(),
    duration: 5,
    entities: [{ id: 'o1', team: 'O', label: '1', start: [5, 5], facing: 0, waypoints: [] }],
    disc: { states: [[0, 'nobody'], [2, 'o1']], flight: [[1, 10, 10]] },
  });
  assert.deepEqual(play.disc.states, [
    [0, null],
    [2, 'o1'],
  ]);
  assert.ok(warnings.some((w) => w.includes('unknown player')));
});

test('disc ownership is extended backwards to t = 0', () => {
  const { play } = normalize({
    format: FORMAT,
    version: 1,
    name: 'late states',
    field: fieldRef(),
    duration: 5,
    entities: [{ id: 'o1', team: 'O', label: '1', start: [5, 5], facing: 0, waypoints: [] }],
    disc: { states: [[3, 'o1']], flight: [] },
  });
  assert.deepEqual(play.disc.states, [
    [0, 'o1'],
    [3, 'o1'],
  ]);
});

test('entity and waypoint caps are enforced', () => {
  const entities = Array.from({ length: 30 }, (_, i) => ({
    id: `o${i + 1}`,
    team: 'O',
    label: String(i + 1),
    start: [5 + (i % 10), 5 + (i % 5)],
    facing: 0,
    waypoints: Array.from({ length: 260 }, (_, k) => [k * 0.01, 10, 10]),
  }));
  const { play, warnings } = normalize({
    format: FORMAT,
    version: 1,
    name: 'big',
    field: fieldRef(),
    duration: 10,
    entities,
    disc: { states: [[0, 'o1']], flight: [] },
  });
  assert.equal(play.entities.length, LIMITS.entities);
  assert.equal(play.entities[0].waypoints.length, LIMITS.waypoints);
  assert.ok(warnings.some((w) => w.includes('limit')));
});

withExample('unknown top-level keys are dropped with a warning', () => {
  const { play, warnings } = normalize({
    ...parse(exampleText).play,
    futureFeature: { nope: true },
  });
  assert.equal(play.futureFeature, undefined);
  assert.ok(warnings.some((w) => w.includes('futureFeature')));
});

test('missing optional bits fall back to sane defaults', () => {
  const { play } = normalize({
    format: FORMAT,
    version: 1,
    field: { layout: 'usa-4v4-rect' },
    entities: [{ id: 'o1', start: [5, 5] }],
  });
  assert.equal(play.name, 'Untitled play');
  assert.equal(play.field.length, 46);
  assert.equal(play.field.width, 26);
  assert.equal(play.duration, LIMITS.defaultDuration);
  assert.equal(play.disc.states[0][1], 'o1');
  assert.equal(play.entities[0].team, 'O');
  assert.equal(play.entities[0].label, '1');
});

/* ------------------------------------------------------------ rejections */

test('rejects documents that are not plays', () => {
  const cases = [
    ['', /Empty file/],
    ['not json', /Not valid JSON/],
    ['[]', /expected a JSON object/],
    [JSON.stringify({ format: 'something-else', version: 1 }), /Not a Goalty Playmaker file/],
    [JSON.stringify({ format: FORMAT }), /version/],
    [JSON.stringify({ format: FORMAT, version: 2 }), /newer version/],
    [
      JSON.stringify({
        format: FORMAT,
        version: 1,
        field: { layout: 'moon-base', length: 46, width: 26, units: 'yd' },
      }),
      /Unknown field layout/,
    ],
  ];
  for (const [text, pattern] of cases) {
    assert.throws(() => parse(text), (err) => err instanceof GltError && pattern.test(err.message), text);
  }
});

withExample('validate() reports instead of throwing', () => {
  const bad = validate({ format: 'nope' });
  assert.equal(bad.ok, false);
  assert.equal(bad.play, null);
  assert.ok(bad.errors.length > 0);

  const good = validate(parse(exampleText).play);
  assert.equal(good.ok, true);
  assert.deepEqual(good.warnings, []);
});

/* -------------------------------------------------------------- geometry */

test('rect layout geometry matches the rules doc', () => {
  const l = getLayout('usa-4v4-rect');
  assert.equal(l.length, 46);
  assert.equal(l.width, 26);
  assert.equal(l.clearLineX, 10);
  assert.equal(l.goalLineX, 34); // 46 - 12 yd goal box
  assert.deepEqual(l.hoopPosts, [
    [34, 10],
    [34, 16],
  ]);
  // front brick is 4 ft (1.333 yd) in front of the hoop; reverse brick 6 yd behind it
  assert.ok(Math.abs(l.brick[0] - (34 - 4 / 3)) < 1e-9 && l.brick[1] === 13);
  assert.deepEqual(l.reverseBrick, [40, 13]);

  // goal area and key area are 22 ft wide on the goal line: 2 ft past each hoop end,
  // so their base points sit just outside the 18 ft hoop.
  for (const area of [l.goalArea, l.keyArea]) {
    assert.ok(Math.abs(area.width - 22 / 3) < 1e-9, 'area should be 22 ft wide');
    const [a, b] = area.posts;
    assert.equal(a[0], l.goalLineX);
    assert.equal(b[0], l.goalLineX);
    assert.ok(Math.abs(Math.abs(b[1] - a[1]) - 22 / 3) < 1e-9);
    assert.equal((a[1] + b[1]) / 2, l.width / 2, 'areas are centred on the goal line');
    // 2 ft past each end of the hoop, i.e. wider than the hoop on both sides
    assert.equal(a[1], l.hoopPosts[0][1] - 2 / 3);
    assert.equal(b[1], l.hoopPosts[1][1] + 2 / 3);
  }
  assert.equal(l.goalArea.depth, 6);
  assert.equal(l.keyArea.depth, 4 / 3);
  assert.deepEqual(l.goalArea.apex, l.reverseBrick);
  assert.deepEqual(l.keyArea.apex, l.brick);
  // the reverse brick is the goal area's back point, 6 yd from the back line
  assert.equal(l.reverseBrick[0], l.length - 6);

  // Each area's boundary is the half-ellipse standing on its two base points: the
  // semi-axis along x is the depth, the one across is half the width. That is what puts
  // the apex exactly on the brick while keeping the area 22 ft wide on the goal line.
  for (const [area, arc] of [
    [l.keyArea, l.keyArc],
    [l.goalArea, l.goalArc],
  ]) {
    const [from, to] = area.posts;
    assert.equal(arc.rx, area.depth, 'semi-axis along the field is the area depth');
    assert.equal(arc.ry, area.width / 2, 'semi-axis across the field is half the width');
    assert.ok(Math.abs((from[1] + to[1]) / 2 - area.apex[1]) < 1e-9);
    // the far point of the ellipse is the apex, so the apex lands on the brick
    const out = arc.sweep === 1 ? 1 : -1;
    assert.ok(Math.abs(from[0] + out * arc.rx - area.apex[0]) < 1e-9);
  }
  assert.deepEqual(l.goalArea.apex, [40, 13]);
  assert.ok(l.goalArc.sweep === 1 && l.keyArc.sweep === 0, 'goal bulges back, key bulges forward');
});

test('all advertised layouts derive without errors', () => {
  for (const id of LAYOUT_IDS) {
    const l = getLayout(id);
    assert.ok(l.bounds && l.keyArc && l.goalArc, id);
    assert.equal(l.id, id);
  }
});

test('clampToField keeps points on the rect surface', () => {
  const l = getLayout('usa-4v4-rect');
  assert.deepEqual(clampToField(l, [-10, 40], 1), [1, 25]);
  assert.deepEqual(clampToField(l, [20, 13], 1), [20, 13]);
  assert.deepEqual(clampToField(l, [999, -999], 1), [45, 1]);
});

test('4v4 rectangle is the only layout on offer', () => {
  assert.deepEqual(LAYOUT_IDS, ['usa-4v4-rect']);
  assert.equal(getLayout().id, 'usa-4v4-rect');
  assert.throws(() => getLayout('traditional-circle'), /unknown field layout/);
});

test('zoneAt classifies the rect zones', () => {
  const l = getLayout('usa-4v4-rect');
  assert.equal(zoneAt(l, [5, 13]), 'clear-box');
  assert.equal(zoneAt(l, [20, 13]), 'central-zone');
  assert.equal(zoneAt(l, [40, 13]), 'goal-box');
});
})(globalThis);
