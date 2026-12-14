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
 * No DOM access in this file: it is shared by the page and by node tests.
 */

export const UNITS = 'yd';

/** Dimensions are described in goalty-rules.md §3, with sources. */
const RAW_LAYOUTS = {
  'usa-4v4-rect': {
    id: 'usa-4v4-rect',
    name: 'USA Goaltimate 4v4 (rectangular)',
    shape: 'rect',
    length: 46,
    width: 26,
    clearLineX: 10,
    goalLineX: 34, // goal box is 12 yd deep, hoop sits on the goal line
    hoop: { width: 6, height: 3.66 }, // 3.66 yd = 11 ft apex
    brickOffset: 4 / 3, // 4 ft in front of the hoop
    reverseBrickOffset: 6, // 6 yd behind the hoop
    confidence: 'verified',
    sources: [
      'USA Goaltimate full rule set, IV.A–IV.J (usagoaltimate.org/full-rule-set)',
      'springsultimate.org "Rules for Mini Ultimate and Goaltimate 2025": full field 46x26, clear box 10x26, goal box 12x26, hoop 6 yd',
    ],
    notes:
      'Some leagues advertise 44-48 yd length; length is stored per-play so a league variant is a data edit.',
  },
  'traditional-circle': {
    id: 'traditional-circle',
    name: 'Traditional circular Goaltimate',
    shape: 'circle',
    length: 45, // bounding square
    width: 45,
    clearLineX: 10,
    clearWidth: 25,
    goalLineX: 35,
    hoop: { width: 6, height: 3.66 }, // 18 ft base, 32 ft frame, 11 ft apex
    brickOffset: 4 / 3,
    reverseBrickOffset: 8, // goal area is a 24 ft deep half-oval
    confidence: 'approximate',
    sources: [
      'Goaltimate (Wikipedia): 45 yd diameter field, 24x24 ft goal area, 32 ft hoop frame',
      'League rulesets describe a 25 yd wide x 10 yd deep clear/two-point line',
    ],
    notes:
      'DRAFT: the circular layout is only roughly specified in public sources. It is included to prove the renderer is data-driven; it is not the v1 default.',
  },
};

const cache = new Map();

/** Arc through two symmetric posts and an apex (used for the key and goal areas). */
function arcThrough(postA, apex, postC) {
  const half = Math.abs(postC[1] - postA[1]) / 2;
  const cy = (postA[1] + postC[1]) / 2;
  const s = apex[0] - postA[0];
  if (Math.abs(s) < 1e-9) return null;
  const r = (s * s + half * half) / (2 * Math.abs(s));
  const cx = apex[0] - Math.sign(s) * r;
  const start = Math.atan2(postA[1] - cy, postA[0] - cx);
  const endD = Math.atan2(postC[1] - cy, postC[0] - cx);
  const apexAngle = Math.atan2(apex[1] - cy, apex[0] - cx);
  return { cx, cy, r, start, end: endD, apexAngle };
}

function derive(raw) {
  const { shape, length, width } = raw;
  const cy = width / 2;
  const bounds =
    shape === 'rect'
      ? { x0: 0, y0: 0, x1: length, y1: width }
      : { x0: 0, y0: 0, x1: length, y1: width, cx: length / 2, cy: width / 2, r: length / 2 };

  const hoopHalf = raw.hoop.width / 2;
  const hoopL = [raw.goalLineX, cy - hoopHalf];
  const hoopR = [raw.goalLineX, cy + hoopHalf];
  const brick = [raw.goalLineX - raw.brickOffset, cy];
  const reverseBrick = [raw.goalLineX + raw.reverseBrickOffset, cy];

  return Object.freeze({
    ...raw,
    bounds: Object.freeze(bounds),
    center: Object.freeze([length / 2, width / 2]),
    hoopPosts: Object.freeze([Object.freeze(hoopL), Object.freeze(hoopR)]),
    brick: Object.freeze(brick),
    reverseBrick: Object.freeze(reverseBrick),
    keyArc: Object.freeze(arcThrough(hoopL, brick, hoopR)),
    goalArc: Object.freeze(arcThrough(hoopL, reverseBrick, hoopR)),
    lines: Object.freeze({
      clearLineX: raw.clearLineX,
      goalLineX: raw.goalLineX,
      backLineX: length,
      sidelinesY: Object.freeze([0, width]),
    }),
  });
}

export function getLayout(id = 'usa-4v4-rect') {
  if (!cache.has(id)) {
    const raw = RAW_LAYOUTS[id];
    if (!raw) throw new Error(`unknown field layout: ${id}`);
    cache.set(id, derive(raw));
  }
  return cache.get(id);
}

export const LAYOUT_IDS = Object.freeze(Object.keys(RAW_LAYOUTS));

/** Layout id + size as stored in a play file (see FORMAT.md). */
export function fieldRef(id = 'usa-4v4-rect', overrides = {}) {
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
export function clampToField(layout, [x, y], margin = 0) {
  const m = Number.isFinite(margin) ? Math.max(0, margin) : 0;
  if (layout.shape === 'circle') {
    const { cx, cy, r } = layout.bounds;
    const maxR = Math.max(0, r - m);
    const dx = x - cx;
    const dy = y - cy;
    const d = Math.hypot(dx, dy);
    if (d <= maxR || d === 0) return [x, y];
    return [round(cx + (dx / d) * maxR), round(cy + (dy / d) * maxR)];
  }
  const { x0, y0, x1, y1 } = layout.bounds;
  return [round(clamp(x, x0 + m, x1 - m)), round(clamp(y, y0 + m, y1 - m))];
}

export function isInsideField(layout, [x, y], margin = 0) {
  if (layout.shape === 'circle') {
    const { cx, cy, r } = layout.bounds;
    return Math.hypot(x - cx, y - cy) <= r - margin;
  }
  const { x0, y0, x1, y1 } = layout.bounds;
  return x >= x0 + margin && x <= x1 - margin && y >= y0 + margin && y <= y1 - margin;
}

/** Region id for a point, useful for labels and later for rules hints. */
export function zoneAt(layout, [x, y]) {
  if (layout.shape !== 'rect') return null;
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
