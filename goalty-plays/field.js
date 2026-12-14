/**
 * Goalty Playmaker — field geometry (Milestone 0)
 *
 * The field is DATA, not hardcoded SVG. Two standard layouts exist and leagues
 * tweak sizes by "captain's clause", so a new variant is a data edit here.
 *
 * Coordinate system (the one rule everything obeys):
 *   - units: yards, floating point
 *   - origin (0,0) at the corner of the field rectangle at the CLEARING end
 *   - +x points toward the goal (the hoop end), +y across the field
 *   - entities store field units only, never pixels
 *
 * No DOM access in this file: it is shared by the page and by the tests.
 *
 * Loaded as a CLASSIC script (no ES modules), so the page also works when opened
 * straight from disk with file:// — module fetches are blocked there. Everything
 * this file publishes lands on `window.Goalty.field`.
 */

(function (global) {
  'use strict';

  const G = (global.Goalty = global.Goalty || {});

  const UNITS = 'yd';

/**
 * Dimensions are described in goalty-rules.md §3, with sources.
 *
 * There is exactly one layout: 4v4 rectangular. The circular/cone game is documented
 * in goalty-rules.md §3.2 but is not offered here — one field means the play geometry,
 * the renderer and the tests all have a single shape to reason about.
 */
const RAW_LAYOUTS = {
  'usa-4v4-rect': {
    id: 'usa-4v4-rect',
    name: 'USA Goaltimate 4v4 (rectangular)',
    length: 46,
    width: 26,
    clearLineX: 10,
    goalLineX: 34, // goal box is 12 yd deep, hoop sits on the goal line
    hoop: { width: 6, height: 3.66 }, // 3.66 yd = 11 ft apex; 6 yd = 18 ft base
    // Goal area and key area are both 22 ft wide where they meet the goal line:
    // 2 ft past each end of the 18 ft hoop.
    goalAreaWidth: 22 / 3,
    brickOffset: 4 / 3, // 4 ft in front of the hoop: key area depth
    reverseBrickOffset: 6, // 6 yd behind the hoop: goal area depth
    confidence: 'verified',
    sources: [
      'USA Goaltimate full rule set, IV.A–IV.J (usagoaltimate.org/full-rule-set)',
      'springsultimate.org "Rules for Mini Ultimate and Goaltimate 2025": full field 46x26, clear box 10x26, goal box 12x26, hoop 6 yd',
      'Goal area / key area: 22 ft (7.33 yd) wide at the goal line, 2 ft past each hoop end; goal area 6 yd deep (apex = reverse brick, 6 yd from the back line), key area 4 ft deep (apex = brick)',
    ],
    notes:
      'Some leagues advertise 44-48 yd length; length is stored per-play so a league variant is a data edit.',
  },
};

const cache = new Map();

/**
 * A key/goal area boundary: the half-ellipse standing on two goal-line points.
 *
 * It is an ellipse, not a circle through the three points, and that is deliberate.
 * A circle through (goal-line corner, apex, goal-line corner) needs a radius smaller
 * than the apex depth, which makes the arc sweep >180°: drawn as a filled path it
 * encloses the *outside* of the shape and bulges past the apex and past both corners.
 * The ellipse has semi-axis `rx` = depth (apex distance) and `ry` = half the width,
 * so it touches the goal line at exactly the two corners, reaches exactly the apex,
 * and never widens: 22 ft wide at the goal line, 6 yd deep, back point on the brick.
 */
function halfOval(halfWidth, depth, apexBehind) {
  // rx/ry are the raw rule dimensions (22 ft across, 6 yd deep), not a subtraction of
  // coordinates, so the apex lands exactly on the brick marker.
  return Object.freeze({ rx: depth, ry: halfWidth, sweep: apexBehind ? 1 : 0 });
}

function derive(raw) {
  const { length, width } = raw;
  const cy = width / 2;
  const bounds = { x0: 0, y0: 0, x1: length, y1: width };

  const hoopHalf = raw.hoop.width / 2;
  const hoopL = [raw.goalLineX, cy - hoopHalf];
  const hoopR = [raw.goalLineX, cy + hoopHalf];
  const brick = [raw.goalLineX - raw.brickOffset, cy];
  const reverseBrick = [raw.goalLineX + raw.reverseBrickOffset, cy];

  // The goal area and the key area are wider than the hoop: 22 ft, i.e. 2 ft past
  // each end of the hoop, measured on the goal line. Both arcs spring from these
  // same two goal-line points, so the areas line up with each other.
  const areaHalf = raw.goalAreaWidth / 2;
  if (areaHalf < hoopHalf) throw new Error(`${raw.id}: goal area narrower than the hoop`);
  const areaL = [raw.goalLineX, cy - areaHalf];
  const areaR = [raw.goalLineX, cy + areaHalf];

  const keyArc = halfOval(areaHalf, raw.brickOffset, false); // bulges into the central zone
  const goalArc = halfOval(areaHalf, raw.reverseBrickOffset, true); // bulges into the goal box

  return Object.freeze({
    ...raw,
    bounds: Object.freeze(bounds),
    center: Object.freeze([length / 2, width / 2]),
    hoopPosts: Object.freeze([Object.freeze(hoopL), Object.freeze(hoopR)]),
    brick: Object.freeze(brick),
    reverseBrick: Object.freeze(reverseBrick),
    goalArea: Object.freeze({
      width: raw.goalAreaWidth,
      depth: raw.reverseBrickOffset,
      apex: Object.freeze(reverseBrick),
      arc: goalArc,
      posts: Object.freeze([Object.freeze(areaL), Object.freeze(areaR)]),
    }),
    keyArea: Object.freeze({
      width: raw.goalAreaWidth,
      depth: raw.brickOffset,
      apex: Object.freeze(brick),
      arc: keyArc,
      posts: Object.freeze([Object.freeze(areaL), Object.freeze(areaR)]),
    }),
    keyArc,
    goalArc,
    lines: Object.freeze({
      clearLineX: raw.clearLineX,
      goalLineX: raw.goalLineX,
      backLineX: length,
      sidelinesY: Object.freeze([0, width]),
    }),
  });
}

function getLayout(id = 'usa-4v4-rect') {
  if (!cache.has(id)) {
    const raw = RAW_LAYOUTS[id];
    if (!raw) throw new Error(`unknown field layout: ${id}`);
    cache.set(id, derive(raw));
  }
  return cache.get(id);
}

/** Layout geometry for a play's `field` block (honours per-play length/width). */
function layoutForField(field = {}) {
  const base = getLayout(field.layout);
  const length = Number.isFinite(field.length) && field.length > 0 ? field.length : base.length;
  const width = Number.isFinite(field.width) && field.width > 0 ? field.width : base.width;
  if (length === base.length && width === base.width) return base;

  // Clear box and goal box have fixed depths; extra length belongs to the central
  // zone, so a 48 yd league field moves the goal line instead of stretching the box.
  const clearLineX = Math.min(base.clearLineX, length * 0.5);
  const goalBoxDepth = base.length - base.goalLineX;
  const goalLineX = Math.max(clearLineX + 1, length - goalBoxDepth);
  const ky = width / base.width;

  return derive({
    ...base,
    length,
    width,
    clearLineX,
    goalLineX,
    clearWidth: Number.isFinite(base.clearWidth) ? base.clearWidth * ky : undefined,
  });
}

const LAYOUT_IDS = Object.freeze(Object.keys(RAW_LAYOUTS));

/** Layout id + size as stored in a play file (see FORMAT.md). */
function fieldRef(id = 'usa-4v4-rect', overrides = {}) {
  const l = getLayout(id);
  return {
    layout: l.id,
    length: num(overrides.length, l.length),
    width: num(overrides.width, l.width),
    units: UNITS,
  };
}

function num(v, fallback) {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/**
 * Clamp a point into the playing surface, inset by `margin` yards.
 * Used by the loader so an untrusted file can never place a player off-field.
 */
/**
 * A point `gap` from `from`, on the straight line to `to` — the "between" placement used
 * when a defender is held between an attacker and the point it marks.
 *
 * Never lands past the midpoint of the two, so the defender stays strictly between them
 * however far the attacker is dragged, and returns `null` when the two are so close that
 * there is no room to stand at a decent distance (the caller keeps the pair rigid instead
 * of stacking the markers).
 *
 * The `minGap` comparison carries a 0.02 yd slack because every distance here is measured
 * between coordinates stored at 2 decimal places: a pair the file says stands 1.4 yd apart
 * measures 1.3932, and a strict floor of 1.4 would reject it. That is not a detail — the
 * default set stands its defenders at exactly 1.4, so a strict floor refused every pair in
 * every play and the orbit gesture quietly degenerated into a rigid translate.
 */
const ROUND_SLACK = 0.02;

function betweenPoint(from, to, gap, minGap = 0) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dist = Math.hypot(dx, dy);
  if (!(dist > 0)) return null;
  const room = dist / 2;
  const k = Math.min(Number.isFinite(gap) ? Math.abs(gap) : room, room);
  if (k < Math.max(0, minGap) - ROUND_SLACK) return null;
  return [round(from[0] + (dx / dist) * k), round(from[1] + (dy / dist) * k)];
}

function clampToField(layout, [x, y], margin = 0) {
  const m = Number.isFinite(margin) ? Math.max(0, margin) : 0;
  const { x0, y0, x1, y1 } = layout.bounds;
  return [round(clamp(x, x0 + m, x1 - m)), round(clamp(y, y0 + m, y1 - m))];
}

function isInsideField(layout, [x, y], margin = 0) {
  const { x0, y0, x1, y1 } = layout.bounds;
  return x >= x0 + margin && x <= x1 - margin && y >= y0 + margin && y <= y1 - margin;
}

/** Region id for a point, useful for labels and later for rules hints. */
function zoneAt(layout, [x, y]) {
  if (x < layout.clearLineX) return 'clear-box';
  if (x > layout.goalLineX) return 'goal-box';
  return 'central-zone';
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function round(v) {
  return Math.round(v * 100) / 100;
}

  G.field = Object.freeze({
    UNITS,
    LAYOUT_IDS,
    getLayout,
    layoutForField,
    fieldRef,
    ROUND_SLACK,
    betweenPoint,
    clampToField,
    isInsideField,
    zoneAt,
  });
})(globalThis);
