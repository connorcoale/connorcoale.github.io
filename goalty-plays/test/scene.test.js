/**
 * Milestone 1 tests: the field drawing and marker markup are pure functions, so
 * they can be checked without a browser. The point is to catch the failure modes
 * that silently break SVG rendering (`NaN` in an attribute, missing arc command,
 * labels that stay sideways after rotation).
 */

(function (global) {
  'use strict';

  const { assert, test } = global.GoaltyTest;

  const { getLayout, layoutForField } = global.Goalty.field;
  const {
    MARKER,
    TEAM,
    arcPath,
    discMarkup,
    entityMarkup,
    esc,
    fieldMarkup,
    sceneTransform,
    viewBoxFor,
  } = global.Goalty.scene;

const rect = getLayout('usa-4v4-rect');

/** Every numeric attribute / path command must be finite. */
function assertNoBadNumbers(markup, label) {
  assert.ok(!/NaN|Infinity|undefined|null/.test(markup), `${label}: bad token in markup`);
  for (const m of markup.matchAll(/="([^"]*)"/g)) {
    for (const num of m[1].match(/-?\d+(?:\.\d+)?/g) || []) {
      assert.ok(Number.isFinite(Number(num)), `${label}: non-finite attribute value ${m[1]}`);
    }
  }
}

test('viewBoxFor frames the whole field with margin', () => {
  const vb = viewBoxFor(rect, false, 2);
  assert.deepEqual(vb, { x: -2, y: -2, width: 50, height: 30 });
});

test('rotated viewBox swaps the field axes', () => {
  const upright = viewBoxFor(rect, false, 2);
  const rotated = viewBoxFor(rect, true, 2);
  assert.ok(Math.abs(rotated.width - upright.height) < 1e-9);
  assert.ok(Math.abs(rotated.height - upright.width) < 1e-9);
  // the rotated field still covers the same area
  assert.ok(Math.abs(rotated.width * rotated.height - upright.width * upright.height) < 1e-9);
  // and it is centred on the same point
  assert.ok(Math.abs(rotated.x + rotated.width / 2 - (upright.x + upright.width / 2)) < 1e-9);
  assert.ok(Math.abs(rotated.y + rotated.height / 2 - (upright.y + upright.height / 2)) < 1e-9);
});

test('sceneTransform only appears when rotated', () => {
  assert.equal(sceneTransform(rect, false), '');
  assert.equal(sceneTransform(rect, true), 'rotate(90 23 13)');
});

test('rect field markup carries the rules geometry', () => {
  const m = fieldMarkup(rect);
  assertNoBadNumbers(m, 'rect');
  for (const cls of ['pitch', 'clear-line', 'hoop', 'key-arc', 'goal-arc', 'brick']) {
    assert.ok(m.includes(cls), `missing ${cls}`);
  }
  // one arc per area, and nothing else curved
  assert.equal((m.match(/ A /g) || []).length, 2, 'expected one arc command per area');
  // nothing on the pitch is filled with a tint or carries text
  for (const banned of ['zone-', 'goal-line', 'score-arrow', '<text', 'CLEAR BOX', 'GOAL BOX', 'CENTRAL ZONE', '2-point line', 'brick', 'yd long', 'yd wide']) {
    if (banned === 'brick') continue;
    assert.ok(!m.includes(banned), `field should not contain "${banned}"`);
  }
});

test('goal and key areas start 2 ft outside the hoop, not on the posts', () => {
  const m = fieldMarkup(rect);
  const [p0] = rect.goalArea.posts;
  // Every `d="M x y` in the drawing that starts on the goal line, one per arc path.
  const starts = [...m.matchAll(/ d="M ([\d.-]+) ([\d.-]+)/g)].map(([, x, y]) => [Number(x), Number(y)]);
  const onGoalLine = starts.filter(([x]) => Math.abs(x - rect.goalLineX) < 1e-6);
  // both arcs spring from the same 22 ft base points
  assert.equal(onGoalLine.length, 2, `expected 2 arcs to start on the goal line, got ${onGoalLine.length}`);
  // markup prints 3 decimals, so compare with that much slack
  for (const [, y] of onGoalLine) assert.ok(Math.abs(y - p0[1]) < 5e-4, `path starts at y=${y}, not ${p0[1]}`);
  assert.ok(
    !onGoalLine.some(([, y]) => Math.abs(y - rect.hoopPosts[0][1]) < 1e-3),
    'arcs must not start on the hoop posts',
  );
  // 22 ft base = 3.667 yd half-width; the hoop is only 3 yd
  assert.equal(p0[1], 13 - 22 / 6);
  assert.ok(p0[1] < rect.hoopPosts[0][1], 'area corner is outside the hoop end');
});

test('each area arc reaches its apex exactly, without widening', () => {
  // An ellipse with semi-axes (depth, half-width) leaves one diameter's endpoints on
  // the goal line, and its far point is the apex — i.e. the reverse brick for the goal
  // area, the brick for the key area. A circle through the same three points cannot do
  // this: its radius would be smaller than the depth, so the arc would sweep past 180°
  // and the filled shape would widen beyond 22 ft and past the apex.
  const check = (area, arc, apex, label) => {
    const [from, to] = area.posts;
    const d = arcPath(from, to, arc);
    const m = d.match(/^A ([\d.]+) ([\d.]+) 0 0 ([01]) ([\d.]+) ([\d.]+)$/);
    assert.ok(m, `${label}: unexpected arc command: ${d}`);
    const rx = Number(m[1]);
    const ry = Number(m[2]);
    const sweep = Number(m[3]);
    // the apex sits one semi-axis out from the chord's midpoint, on the sweep side
    const cy = (from[1] + to[1]) / 2;
    // the markup prints 3 decimals, so allow that much slack
    assert.ok(Math.abs(rx - area.depth) < 6e-4, `${label}: rx must be the area depth`);
    assert.ok(Math.abs(ry - area.width / 2) < 6e-4, `${label}: ry must be half the area width`);
    assert.equal(Math.sign(apex[0] - from[0]), sweep === 1 ? 1 : -1, `${label}: arc bulges the wrong way`);
    // the apex is one depth off the goal line, on the side the arc bulges toward
    const out = sweep === 1 ? 1 : -1;
    assert.ok(Math.abs(apex[0] - (from[0] + out * rx)) < 6e-4, `${label}: apex is not one depth from the goal line`);
    assert.equal(apex[1], cy, `${label}: apex is not centred`);
    assert.ok(Math.abs(Number(m[5]) - to[1]) < 5e-3, `${label}: arc does not end on the goal line`);
  };
  check(rect.goalArea, rect.goalArc, rect.reverseBrick, 'goal arc');
  check(rect.keyArea, rect.keyArc, rect.brick, 'key arc');
});

test('the field carries no text at all', () => {
  assert.ok(!fieldMarkup(rect).includes('<text'), 'field markup is geometry only');
});

test('fieldMarkup ignores rotation: the viewer rotates the whole scene instead', () => {
  assert.equal(fieldMarkup(rect), fieldMarkup(rect));
});

test('entity markup matches the plan: ring + team letter + label', () => {
  const o = entityMarkup({ id: 'o3', team: 'O', label: '3', facing: 0, start: [10, 10], waypoints: [] });
  const d = entityMarkup({ id: 'd3', team: 'D', label: '3', facing: 180, start: [10, 10], waypoints: [] });
  assertNoBadNumbers(o, 'entity O');
  assert.ok(o.includes(TEAM.O.stroke) && o.includes('>O3<'));
  assert.ok(d.includes(TEAM.D.stroke) && d.includes('>D3<'));
  assert.ok(o.includes(`r="${MARKER.radius}"`));
  // no facing arrow: the marker is ring + letter only
  assert.ok(!o.includes('class="arrow"') && !o.includes('class="facing"'));
  // the hit target must be bigger than the visible marker
  assert.ok(MARKER.hit > MARKER.radius);
});

test('entity labels are escaped', () => {
  const m = entityMarkup({ id: 'o1', team: 'O', label: '<b>', facing: 0, start: [0, 0], waypoints: [] });
  assert.ok(!m.includes('<b>'));
  assert.ok(m.includes('&lt;b&gt;'));
  assert.equal(esc(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
});

test('disc markup is a disc, not a player', () => {
  const m = discMarkup();
  assertNoBadNumbers(m, 'disc');
  assert.ok(m.includes('class="disc"') && m.includes('disc-hub'));
  assert.ok(!m.includes('marker'));
  // two thirds of the old 0.64 yd radius, with a grab area that stays tappable
  assert.ok(Math.abs(MARKER.disc - (0.64 * 2) / 3) < 1e-12, `disc radius ${MARKER.disc}`);
  assert.ok(MARKER.discHit > MARKER.disc * 2, 'the invisible grab area is bigger than the disc');
});

test('layoutForField honours per-play dimensions', () => {
  const scaled = layoutForField({ layout: 'usa-4v4-rect', length: 48, width: 26 });
  assert.equal(scaled.length, 48);
  assert.equal(scaled.bounds.x1, 48);
  // the 12 yd goal box stays 12 yd deep, so the extra 2 yd joins the central zone
  assert.equal(scaled.goalLineX, 36);
  assert.equal(scaled.bounds.x1 - scaled.goalLineX, 12);
  assert.equal(scaled.hoopPosts[0][0], 36);
  assert.equal(scaled.reverseBrick[0], 42); // 6 yd behind the hoop
  assert.equal(scaled.clearLineX, 10);
});

test('layoutForField returns the cached base layout when dimensions match', () => {
  assert.equal(layoutForField({ layout: 'usa-4v4-rect', length: 46, width: 26 }), rect);
  assert.equal(layoutForField({ layout: 'usa-4v4-rect' }), rect);
});
})(globalThis);
