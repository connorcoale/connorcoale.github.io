/**
 * Milestone 0 acceptance test: a hand-written .glt file must round-trip through the
 * loader with no loss and no drift, and the loader must be hostile to bad input.
 *
 * Run with: node --test goalty-plays/test/
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FORMAT,
  GltError,
  LIMITS,
  VERSION,
  createPlay,
  normalize,
  parse,
  serialize,
  validate,
} from '../format.js';
import { LAYOUT_IDS, clampToField, fieldRef, getLayout, isInsideField, zoneAt } from '../field.js';

const here = dirname(fileURLToPath(import.meta.url));
const EXAMPLE = join(here, '..', 'examples', 'clear-side-pick-and-roll.glt');
const exampleText = readFileSync(EXAMPLE, 'utf8');

/* ------------------------------------------------------------- the example */

test('hand-written example loads cleanly', () => {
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

test('example waypoints are sorted and inside the field', () => {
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

test('example round-trips through serialize -> parse with zero loss', () => {
  const first = parse(exampleText).play;
  const once = serialize(first);
  const second = parse(once).play;
  assert.deepEqual(second, first);
  assert.equal(serialize(second), once, 'serialization must be deterministic');
});

test('serialization is idempotent and stable across repeated passes', () => {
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

test('pretty output parses to the same play as compact output', () => {
  const play = parse(exampleText).play;
  assert.deepEqual(parse(serialize(play, { pretty: true })).play, play);
});

test('serialized files stay small', () => {
  const bytes = Buffer.byteLength(serialize(parse(exampleText).play), 'utf8');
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

test('unknown top-level keys are dropped with a warning', () => {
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

test('validate() reports instead of throwing', () => {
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

  // key arc: through both posts and the front brick
  const k = l.keyArc;
  for (const [x, y] of [l.hoopPosts[0], l.hoopPosts[1], l.brick]) {
    assert.ok(Math.abs(Math.hypot(x - k.cx, y - k.cy) - k.r) < 1e-9);
  }
  // goal arc: through both posts and the reverse brick
  const g = l.goalArc;
  for (const [x, y] of [l.hoopPosts[0], l.hoopPosts[1], l.reverseBrick]) {
    assert.ok(Math.abs(Math.hypot(x - g.cx, y - g.cy) - g.r) < 1e-9);
  }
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

test('clampToField keeps points inside the circle', () => {
  const l = getLayout('traditional-circle');
  const p = clampToField(l, [100, 100], 1);
  assert.ok(isInsideField(l, p, 1));
  const q = clampToField(l, [22.5, 22.5], 1);
  assert.deepEqual(q, [22.5, 22.5]);
});

test('zoneAt classifies the rect zones', () => {
  const l = getLayout('usa-4v4-rect');
  assert.equal(zoneAt(l, [5, 13]), 'clear-box');
  assert.equal(zoneAt(l, [20, 13]), 'central-zone');
  assert.equal(zoneAt(l, [40, 13]), 'goal-box');
});
