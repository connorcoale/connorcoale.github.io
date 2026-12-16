/**
 * Goalty Playmaker — .glt play file format (Milestone 0)
 *
 * Pure data: validate / normalize / serialize / parse. No DOM, no globals, so the
 * exact same code runs in the page and in the test suite.
 *
 * A play is a plain object (see FORMAT.md). Everything the renderer needs is here:
 * field reference, duration, entities with start + timed waypoints, and the disc's
 * ownership timeline plus its airborne path.
 *
 * Loaded as a CLASSIC script after field.js (no ES modules, so file:// works);
 * publishes to `window.Goalty.format`.
 */

(function (global) {
  'use strict';

  const G = (global.Goalty = global.Goalty || {});

  // field.js must be loaded first; a wrong script order fails loudly here.
  const { LAYOUT_IDS, UNITS, clampToField, fieldRef, getLayout, layoutForField } = G.field;

  const FORMAT = 'goaltimate-play';
const VERSION = 1;

const LIMITS = Object.freeze({
  entities: 20,
  waypoints: 200,
  discStates: 400,
  durationMin: 0.1,
  durationMax: 30,
  nameChars: 80,
  labelChars: 4,
  textChars: 280,
  margin: 0.5, // yards kept between an entity and the field edge
  defaultDuration: 7.5,
  defaultArc: 1.2,
});

const TEAMS = ['O', 'D'];
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/;
const KNOWN_TOP = ['format', 'version', 'name', 'meta', 'field', 'duration', 'entities', 'disc'];

class GltError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.name = 'GltError';
    this.problems = problems;
  }
}

/* ------------------------------------------------------------------ numbers */

const r2 = (v) => Math.round(v * 100) / 100;
const r1 = (v) => Math.round(v * 10) / 10;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/* --------------------------------------------------------------------- time */

/**
 * Where one object is at time `t`. `start` is the position at t = 0 (an entity always has
 * one); the disc has none, so it passes the flight keys alone and its own first key is the
 * floor. Motion is straight lines between stops, held flat before the first and after the
 * last — the same reading the file is written with, so playback never invents a path.
 */
function lerpStops(stops, t) {
  const n = stops.length;
  if (!n) return null;
  if (t <= stops[0][0]) return [stops[0][1], stops[0][2]];
  const last = stops[n - 1];
  if (t >= last[0]) return [last[1], last[2]];
  // Binary search for the last stop whose time is <= t (guaranteed to exist because
  // t < last[0]); the segment runs from it to the next stop.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (stops[mid][0] <= t) lo = mid;
    else hi = mid - 1;
  }
  const a = stops[lo];
  const b = stops[lo + 1];
  const span = b[0] - a[0];
  const u = span > 0 ? (t - a[0]) / span : 1;
  return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

function withStart(start, keys) {
  const stops = [];
  if (start) stops.push([0, start[0], start[1]]);
  for (const k of keys || []) stops.push([k[0], k[1], k[2]]);
  stops.sort((a, b) => a[0] - b[0]);
  return stops;
}

/**
 * The animations in a play, read back out of the keyframes rather than kept beside them.
 *
 * A stamp on a key says "an animation starts here", and it holds from that key until the
 * next stamp on the same object (or its last key). That is why the id only has to be
 * written once per track: everything after it is that animation.
 *
 * Each gesture comes back as its overall span plus one `run` per object it moves — the runs
 * are what the timeline draws, and they are what make concurrency visible: two attackers
 * cutting at once are two bars in the same column. `ids` lists who moves, attackers first.
 */
function trackGroups(play) {
  const teamOf = new Map();
  for (const e of (play && play.entities) || []) teamOf.set(e.id, e.team);
  const found = new Map();
  for (const e of (play && play.entities) || []) {
    const keys = [...(e.waypoints || [])].sort((a, b) => a[0] - b[0]);
    let owner = 0;
    let run = null;
    for (const k of keys) {
      const stamp = k.length > 3 ? k[3] : 0;
      if (stamp) owner = stamp;
      if (!owner) continue;
      let rec = found.get(owner);
      if (!rec) {
        rec = { group: owner, t0: k[0], t1: k[0], ids: [], runs: [] };
        found.set(owner, rec);
      }
      if (stamp || !run || run.id !== e.id) {
        run = { id: e.id, t0: k[0], t1: k[0] };
        rec.runs.push(run);
      }
      if (k[0] < rec.t0) rec.t0 = k[0];
      if (k[0] > rec.t1) rec.t1 = k[0];
      if (k[0] < run.t0) run.t0 = k[0];
      if (k[0] > run.t1) run.t1 = k[0];
      if (!rec.ids.includes(e.id)) rec.ids.push(e.id);
    }
  }
  // Throws are the disc's own animation, so they get the disc's lane: one black box per
  // throw, from the release to the catch. Their group ids are negative so they can never be
  // confused with a drawn gesture (and `nextGroup` never hands one out).
  throwsIn(play).forEach((th, i) => {
    found.set(-(i + 1), {
      group: -(i + 1),
      t0: th.t0,
      t1: th.t1,
      ids: ['disc'],
      kind: 'throw',
      runs: [{ id: 'disc', t0: th.t0, t1: th.t1, kind: 'throw', from: th.from, to: th.to }],
    });
  });
  const order = (id) => (teamOf.get(id) === 'O' ? 0 : 1);
  const out = [...found.values()].sort((a, b) => a.t0 - b.t0 || a.group - b.group);
  for (const rec of out) {
    rec.t0 = r2(rec.t0);
    rec.t1 = r2(rec.t1);
    rec.ids.sort((a, b) => order(a) - order(b) || String(a).localeCompare(String(b)));
    for (const run of rec.runs) {
      run.t0 = r2(run.t0);
      run.t1 = r2(run.t1);
    }
    // attackers first, like `ids`: the timeline reads top-down, so the runs should too
    rec.runs.sort((a, b) => a.t0 - b.t0 || order(a.id) - order(b.id) || String(a.id).localeCompare(String(b.id)));
  }
  return out;
}

/**
 * The throws in a play, read out of the disc's ownership timeline.
 *
 * Two consecutive *owned* states naming different players are a throw: the first names the
 * thrower, the second the receiver, and the gap between them is the flight. A state naming
 * nobody in between does not break it — that is a release, which is what a throw is — but a
 * disc that is simply put down and picked up again by the same player is not a throw.
 *
 * Nothing here is stored: the file keeps ownership and the airborne path, and everything the
 * editor shows about throws (the box in the timeline, the receiver standing still after the
 * catch) is derived from those two.
 */
function throwsIn(play) {
  const states = [...((play && play.disc && play.disc.states) || [])].sort((a, b) => a[0] - b[0]);
  const out = [];
  let last = null; // the last state that named somebody
  let release = null; // the most recent state that named nobody
  for (const [t, who] of states) {
    if (!who) {
      if (last) release = t;
      continue;
    }
    if (last && last.who !== who && t > last.t + 1e-9) {
      // A release is the throw: the flight starts there, not when the thrower first got the
      // disc. Without one (a disc handed straight over in the file) the gap is the throw.
      const t0 = release !== null && release >= last.t ? release : last.t;
      out.push({ from: last.who, to: who, t0: r2(t0), t1: r2(t) });
    }
    last = { t, who };
    release = null;
  }
  return out;
}

/**
 * When each player caught a throw, in seconds. A player holding the disc stands still — the
 * pivot is the whole point — so from the catch onwards their drawn motion is dead, even
 * though the keys stay in the file. This is the "gray out the rest of the animation" rule,
 * expressed once, here, so the field, the timeline and the tests all read the same map.
 *
 * The *earliest* catch wins: a player who catches twice is standing still from the first.
 */
function caughtAt(play) {
  const out = new Map();
  for (const th of throwsIn(play)) if (!out.has(th.to)) out.set(th.to, th.t1);
  return out;
}

/** A fresh group id for a new gesture: one past every group already in the play. */
function nextGroup(play) {
  let max = 0;
  for (const rec of trackGroups(play)) if (rec.group > max) max = rec.group;
  return max + 1;
}

/**
 * Precomputed pose inputs for one play. Building this once per model revision lets the
 * per-frame `poseAt` avoid re-sorting waypoints and re-deriving catches/throws every call.
 * `poseAt(play, t)` still works without one (it builds a throwaway index), so the public
 * API and the tests are unchanged.
 */
function makePoseIndex(play) {
  const caught = caughtAt(play);
  const entities = [];
  for (const e of (play && play.entities) || []) {
    entities.push({
      id: e.id,
      team: e.team,
      facing: e.facing || 0,
      start: e.start,
      stops: withStart(e.start, e.waypoints),
    });
  }
  const disc = (play && play.disc) || { states: [], flight: [] };
  return {
    duration: isNum(play && play.duration) ? play.duration : 0,
    field: play.field,
    caught,
    entities,
    states: [...(disc.states || [])],
    flight: withStart(null, disc.flight),
  };
}

/**
 * The whole field at time `t`: every player's position and the disc's owner and position.
 * This is the one place that reads the timeline, so the canvas, the file and the tests
 * cannot drift apart. View state (marker scale, zoom) is deliberately absent: the disc's
 * tangent offset from its holder's rim is a drawing concern, not a play fact.
 */
function poseAt(play, t, index) {
  const idx = index || makePoseIndex(play);
  const time = clamp(isNum(t) ? t : 0, 0, idx.duration);
  const where = new Map();
  const entities = [];
  // A receiver's clock stops at the catch: the throw ends their track, so the pose holds
  // there instead of carrying on to keyframes that are no longer part of the play.
  for (const e of idx.entities) {
    const stop = idx.caught.get(e.id);
    const local = stop === undefined ? time : Math.min(time, stop);
    const p = lerpStops(e.stops, local) || e.start;
    where.set(e.id, p);
    entities.push({ id: e.id, team: e.team, x: p[0], y: p[1], facing: e.facing });
  }

  let holder = null;
  for (const [st, who] of idx.states) {
    if (st > time) break;
    // A state that names nobody is a release; it clears the owner, it does not skip.
    holder = who && where.has(who) ? who : null;
  }
  if (holder) {
    const [x, y] = where.get(holder);
    return { time, entities, disc: { holder, x, y } };
  }
  const flight = lerpStops(idx.flight, time);
  const fallback = [idx.field.length / 2, idx.field.width / 2];
  const [x, y] = flight || fallback;
  return { time, entities, disc: { holder: null, x, y } };
}

/* ------------------------------------------------------------------- create */

/** Two markers this far apart read as touching at the default player size. */
const TOUCH = 1.4; // yards: 2 x MARKER.radius (1 yd) x the default 0.7 view scale

/**
 * Where a defender stands: between an attacker and the reverse brick, touching the
 * attacker but never overlapping them. North/south below are SCREEN directions —
 * the field is drawn goal-at-the-bottom, so north is up-field, away from the goal.
 */
function markSpot(attacker, reverseBrick) {
  const dx = reverseBrick[0] - attacker[0];
  const dy = reverseBrick[1] - attacker[1];
  const len = Math.hypot(dx, dy);
  if (!len) return [attacker[0], attacker[1]];
  return [attacker[0] + (dx / len) * TOUCH, attacker[1] + (dy / len) * TOUCH];
}

const deg = (from, to) => {
  const a = (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI;
  return (a + 360) % 360;
};

/** A ready-to-edit 4v4 play on the rect layout. */
function createPlay(name = '') {
  const layout = getLayout('usa-4v4-rect');
  const cy = layout.width / 2;
  const brick = layout.brick;
  const reverseBrick = layout.reverseBrick;
  // The hoop posts are stored low-y first, and low y is drawn on the RIGHT of the
  // screen (the scene rotates 90 degrees), so the screen-left pole is the larger y.
  const leftPole = Math.max(layout.hoopPosts[0][1], layout.hoopPosts[1][1]);
  const rightPole = Math.min(layout.hoopPosts[0][1], layout.hoopPosts[1][1]);
  const goalLine = layout.goalLineX;
  const spots = [
    [brick[0] - 5, cy], // 1: 5 yd north of the brick
    [goalLine - 1, leftPole + 2], // 2: 2 yd left of the left pole, 1 yd up
    [goalLine + 1, rightPole - 2], // 3: 2 yd right of the right pole, 1 yd down
    [reverseBrick[0] + 1, cy], // 4: 1 yd south of the reverse brick
  ];
  // What each defender is marking *against*: the two wide attackers are stood on the goal
  // side of a pole, so their defenders belong on that same line, not out on the brick line.
  const aims = [reverseBrick, [goalLine, leftPole], [goalLine, rightPole], reverseBrick];
  const at = ([x, y]) => [r2(x), r2(y)];
  const entities = spots.map((spot, i) => {
    const n = i + 1;
    // `facing` only decides which side the disc sits on. Facing the goal would park the
    // disc on top of the marking defender, so the carrier holds it out to the side.
    return { id: `o${n}`, team: 'O', label: String(n), start: at(spot), facing: n === 1 ? 90 : 0, waypoints: [] };
  });
  spots.forEach((spot, i) => {
    const n = i + 1;
    const mark = markSpot(spot, aims[i]);
    entities.push({
      id: `d${n}`,
      team: 'D',
      label: String(n),
      start: at(mark),
      facing: r1(deg(mark, spot)), // defenders face the attacker they are marking
      waypoints: [],
    });
  });
  return normalize({
    format: FORMAT,
    version: VERSION,
    name,
    field: fieldRef('usa-4v4-rect'),
    duration: LIMITS.defaultDuration,
    entities,
    disc: { states: [[0, 'o1']], flight: [], arc: LIMITS.defaultArc },
  }).play;
}

/* -------------------------------------------------------------- normalize */

/**
 * Coerce anything into a valid play.
 * Never throws on fixable problems: clamps, drops, sorts, and reports `warnings`.
 * Throws GltError only when the document is not a usable play at all.
 */
function normalize(input) {
  const warnings = [];
  const warn = (msg) => warnings.push(msg);

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new GltError('Not a play file: expected a JSON object.');
  }
  if (input.format !== FORMAT) {
    throw new GltError(
      `Not a Goalty Playmaker file (format was ${JSON.stringify(input.format ?? null)}, expected "${FORMAT}").`,
    );
  }
  const version = input.version;
  if (!Number.isInteger(version) || version < 1) {
    throw new GltError(`Missing or invalid "version" (got ${JSON.stringify(version ?? null)}).`);
  }
  if (version > VERSION) {
    throw new GltError(
      `This play was saved by a newer version (file v${version}, this build reads v${VERSION}).`,
    );
  }
  for (const key of Object.keys(input)) {
    if (!KNOWN_TOP.includes(key)) warn(`Ignored unknown top-level key "${key}".`);
  }

  // --- field -------------------------------------------------------------
  const rawField = isObject(input.field) ? input.field : {};
  let layoutId = rawField.layout;
  if (!LAYOUT_IDS.includes(layoutId)) {
    if (layoutId === undefined) {
      layoutId = LAYOUT_IDS[0];
      warn(`No field layout given; using "${layoutId}".`);
    } else {
      throw new GltError(
        `Unknown field layout ${JSON.stringify(layoutId)}. This build supports: ${LAYOUT_IDS.join(', ')}.`,
      );
    }
  }
  const base = getLayout(layoutId);
  const field = fieldRef(
    layoutId,
    {
      length: bounded(rawField.length, 10, 200, base.length, 'field.length', warn),
      width: bounded(rawField.width, 10, 200, base.width, 'field.width', warn),
    },
  );
  if (rawField.units !== undefined && rawField.units !== UNITS) {
    warn(`Field units ${JSON.stringify(rawField.units)} ignored; all coordinates are in ${UNITS}.`);
  }
  // Effective layout: base geometry, resized to the play's own dimensions.
  const layout = layoutForField(field);

  // --- scalars -----------------------------------------------------------
  const duration = bounded(
    input.duration,
    LIMITS.durationMin,
    LIMITS.durationMax,
    LIMITS.defaultDuration,
    'duration',
    warn,
  );

  let name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) name = 'Untitled play';
  if (name.length > LIMITS.nameChars) {
    name = name.slice(0, LIMITS.nameChars);
    warn(`Play name truncated to ${LIMITS.nameChars} characters.`);
  }

  const meta = {};
  if (isObject(input.meta)) {
    for (const k of ['author', 'notes', 'created']) {
      if (typeof input.meta[k] === 'string' && input.meta[k].trim()) {
        meta[k] = input.meta[k].trim().slice(0, LIMITS.textChars);
      }
    }
  }

  // --- entities ----------------------------------------------------------
  const rawEntities = Array.isArray(input.entities) ? input.entities : [];
  if (!Array.isArray(input.entities)) warn('No "entities" array; starting with an empty field.');

  const entities = [];
  const ids = new Set();
  const seenIds = new Set();
  let autoLabel = 0;

  for (const [i, raw] of rawEntities.entries()) {
    if (entities.length >= LIMITS.entities) {
      warn(`Entity limit (${LIMITS.entities}) reached; dropped the rest.`);
      break;
    }
    if (!isObject(raw)) {
      warn(`entities[${i}] is not an object; dropped.`);
      continue;
    }
    let id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!ID_RE.test(id)) {
      warn(`entities[${i}] has an invalid id (${JSON.stringify(raw.id ?? null)}); dropped.`);
      continue;
    }
    if (seenIds.has(id)) {
      warn(`Duplicate entity id "${id}" dropped.`);
      continue;
    }

    let team = raw.team;
    if (!TEAMS.includes(team)) {
      team = 'O';
      warn(`entities[${i}] ("${id}") had no valid team; defaulted to O.`);
    }
    autoLabel += 1;
    let label = typeof raw.label === 'string' ? raw.label.trim() : String(raw.label ?? '');
    if (!label) label = String(autoLabel);
    if (label.length > LIMITS.labelChars) label = label.slice(0, LIMITS.labelChars);

    const start = pointInLayout(layout, raw.start, warn, `entities[${i}] ("${id}") start`) || [
      r2(layout.center[0]),
      r2(layout.center[1]),
    ];

    const facing = isNum(raw.facing) ? r1(((raw.facing % 360) + 360) % 360) : 0;

    const waypoints = normalizeWaypoints(raw.waypoints, duration, layout, warn, id);

    seenIds.add(id);
    entities.push({ id, team, label, start, facing, waypoints });
    ids.add(id);
  }

  if (!entities.length) {
    warn('Play has no players.');
  }

  // --- disc --------------------------------------------------------------
  const rawDisc = isObject(input.disc) ? input.disc : {};
  const firstOffense = entities.find((e) => e.team === 'O');
  const disc = {
    states: normalizeStates(rawDisc.states, entities, duration, firstOffense?.id ?? null, warn),
    flight: normalizeWaypoints(rawDisc.flight, duration, layout, warn, 'disc.flight'),
    arc: bounded(rawDisc.arc, 0, 10, LIMITS.defaultArc, 'disc.arc', warn),
  };

  const play = {
    format: FORMAT,
    version: VERSION,
    name,
    ...(Object.keys(meta).length ? { meta } : {}),
    field,
    duration: r2(duration),
    entities,
    disc,
  };
  return { play, warnings };
}

function normalizeWaypoints(raw, duration, layout, warn, owner) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    warn(`${owner}: waypoints is not an array; ignored.`);
    return [];
  }
  const byTime = new Map();
  for (const [i, entry] of raw.entries()) {
    const t = Array.isArray(entry) ? entry[0] : isObject(entry) ? entry.t : undefined;
    const x = Array.isArray(entry) ? entry[1] : isObject(entry) ? entry.x : undefined;
    const y = Array.isArray(entry) ? entry[2] : isObject(entry) ? entry.y : undefined;
    if (!isNum(t) || !isNum(x) || !isNum(y)) {
      warn(`${owner}: waypoint ${i} is malformed (need [t, x, y]); dropped.`);
      continue;
    }
    // The optional fourth element is the animation this key belongs to. Absent or 0 means
    // "an unclaimed key", which is what a hand-written file and an older play both give.
    const raw4 = Array.isArray(entry) ? entry[3] : isObject(entry) ? entry.group : undefined;
    let group = 0;
    if (raw4 !== undefined && raw4 !== null) {
      if (isNum(raw4) && raw4 >= 0) group = Math.round(raw4);
      else warn(`${owner}: waypoint ${i} has a bad group (${raw4}); dropped.`);
    }
    const tt = r2(clamp(t, 0, duration));
    if (tt !== r2(t)) warn(`${owner}: waypoint at t=${r2(t)} clamped to ${tt}.`);
    const p = pointInLayout(layout, [x, y], warn, `${owner}: waypoint ${i}`);
    if (!p) continue;
    if (byTime.has(tt)) warn(`${owner}: two waypoints at t=${tt}; kept the last.`);
    byTime.set(tt, group ? [tt, p[0], p[1], group] : [tt, p[0], p[1]]);
  }
  const out = [...byTime.values()].sort((a, b) => a[0] - b[0]);
  if (out.length > LIMITS.waypoints) {
    warn(`${owner}: ${out.length} waypoints exceeds the ${LIMITS.waypoints} cap; extras dropped.`);
    out.length = LIMITS.waypoints;
  }
  return out;
}

function normalizeStates(raw, entities, duration, fallbackId, warn) {
  const ids = new Set(entities.map((e) => e.id));
  const byTime = new Map();

  if (raw === undefined || raw === null) {
    return fallbackId ? [[0, fallbackId]] : [];
  }
  if (!Array.isArray(raw)) {
    warn('disc.states is not an array; using a single holder.');
    return fallbackId ? [[0, fallbackId]] : [];
  }
  for (const [i, entry] of raw.entries()) {
    const t = Array.isArray(entry) ? entry[0] : isObject(entry) ? entry.t : undefined;
    const who = Array.isArray(entry) ? entry[1] : isObject(entry) ? entry.by : undefined;
    if (!isNum(t)) {
      warn(`disc.states[${i}] has no valid time; dropped.`);
      continue;
    }
    let owner = null;
    if (typeof who === 'string' && who) {
      if (ids.has(who)) owner = who;
      else warn(`disc.states[${i}] refers to unknown player "${who}"; treated as in flight.`);
    }
    const tt = r2(clamp(t, 0, duration));
    byTime.set(tt, [tt, owner]);
  }
  const out = [...byTime.values()].sort((a, b) => a[0] - b[0]);
  if (!out.length) return fallbackId ? [[0, fallbackId]] : [];
  if (out[0][0] > 0) out.unshift([0, out[0][1]]);
  if (out.length > LIMITS.discStates) out.length = LIMITS.discStates;
  return out;
}

/* ------------------------------------------------------------------ helpers */

function isObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function bounded(v, lo, hi, fallback, label, warn) {
  if (v === undefined || v === null) return fallback;
  if (!isNum(v)) {
    warn(`${label} is not a number; using ${fallback}.`);
    return fallback;
  }
  const c = clamp(v, lo, hi);
  if (r2(c) !== r2(v)) warn(`${label} clamped from ${r2(v)} to ${r2(c)}.`);
  return c;
}

function pointInLayout(layout, raw, warn, label) {
  if (!Array.isArray(raw) || raw.length < 2 || !isNum(raw[0]) || !isNum(raw[1])) {
    warn(`${label} has invalid coordinates; skipped.`);
    return null;
  }
  const [x, y] = clampToField(layout, [raw[0], raw[1]], LIMITS.margin);
  if (r2(x) !== r2(raw[0]) || r2(y) !== r2(raw[1])) {
    warn(`${label} moved inside the field (${r2(raw[0])}, ${r2(raw[1])}) -> (${x}, ${y}).`);
  }
  return [x, y];
}

/* --------------------------------------------------------------- serialize */

/** Deterministic, compact JSON. Same play always serializes to the same bytes. */
function serialize(play, { pretty = false } = {}) {
  const { play: p } = normalize(play);
  const out = {
    format: FORMAT,
    version: VERSION,
    name: p.name,
    ...(p.meta ? { meta: p.meta } : {}),
    field: { layout: p.field.layout, length: r2(p.field.length), width: r2(p.field.width), units: UNITS },
    duration: r2(p.duration),
    entities: p.entities.map((e) => ({
      id: e.id,
      team: e.team,
      label: e.label,
      start: [r2(e.start[0]), r2(e.start[1])],
      facing: r1(e.facing),
      waypoints: e.waypoints.map(([t, x, y, group]) =>
        group ? [r2(t), r2(x), r2(y), Math.round(group)] : [r2(t), r2(x), r2(y)],
      ),
    })),
    disc: {
      states: p.disc.states.map(([t, id]) => [r2(t), id]),
      flight: p.disc.flight.map(([t, x, y]) => [r2(t), r2(x), r2(y)]),
      arc: r2(p.disc.arc),
    },
  };
  return JSON.stringify(out, null, pretty ? 2 : 0);
}

/** Parse file text into `{ play, warnings }`. Throws GltError with a readable message. */
function parse(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new GltError('Empty file.');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new GltError(`Not valid JSON: ${err.message}`, [err.message]);
  }
  return normalize(data);
}

/** Validate without throwing. Returns `{ ok, errors, warnings, play }`. */
function validate(data) {
  try {
    const { play, warnings } = normalize(data);
    return { ok: true, errors: [], warnings, play };
  } catch (err) {
    if (err instanceof GltError) {
      return { ok: false, errors: [err.message, ...err.problems], warnings: [], play: null };
    }
    throw err;
  }
}

  G.format = Object.freeze({
    FORMAT,
    VERSION,
    LIMITS,
    GltError,
    createPlay,
    lerpStops,
    poseAt,
    makePoseIndex,
    throwsIn,
    caughtAt,
    trackGroups,
    nextGroup,
    normalize,
    serialize,
    parse,
    validate,
  });
})(globalThis);
