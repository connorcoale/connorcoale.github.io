/**
 * Goalty Playmaker — page behaviour (Milestone 1)
 *
 * M1 scope: draw the field from layout data, place/drag O and D players and the
 * disc, keep everything inside the field, and stay usable on a 375 px screen.
 * Time, waypoints, save/load and export arrive in later milestones.
 *
 * The only state that matters is `state.play` (the exact object that will be
 * serialized by format.js) plus view-only preferences (`selected`).
 *
 * The field is always drawn vertically, goal at the bottom: a 26 x 46 yd pitch is
 * taller than it is wide, which is how a coach reads a set play on a phone.
 *
 * Loaded as a CLASSIC script, last, after field.js / format.js / scene.js — that is
 * what lets the whole page run from file:// with no server. Publishes to
 * `window.Goalty.app`.
 */

(function (global) {
  'use strict';

  const G = (global.Goalty = global.Goalty || {});
  const { betweenPoint, clampToField, layoutForField } = G.field;
  const { LIMITS, createPlay, nextGroup, poseAt, trackGroups } = G.format;
  const { trackKeys } = G.path;
  const {
    MARKER,
    TEAM,
    discMarkup,
    entityMarkup,
    fieldMarkup,
    goalViewBox,
    sceneTransform,
    viewBoxFor,
  } = G.scene;

  const NS = 'http://www.w3.org/2000/svg';
const r2 = (v) => Math.round(v * 100) / 100;
const fmt = (v) => r2(v).toFixed(1);
const label = (id) => {
  const e = byId(id);
  return e ? `${e.team}${e.label}` : id;
};

const board = document.getElementById('board');
const scene = document.getElementById('scene');
const fieldLayer = document.getElementById('fieldLayer');
const previewLayer = document.getElementById('previewLayer');
const entityLayer = document.getElementById('entityLayer');
const discLayer = document.getElementById('discLayer');
const statusLine = document.getElementById('statusLine');
const coordChip = document.getElementById('coordChip');
const sizeRange = document.getElementById('sizeRange');
const sizeValue = document.getElementById('sizeValue');
const viewDock = document.getElementById('viewDock');

/** Slider bounds for player size, and the default: one notch up from the smallest. */
const SCALE_MIN = 0.6;
const SCALE_MAX = 2;
const SCALE_STEP = 0.1;
const SCALE_DEFAULT = SCALE_MIN + SCALE_STEP;
const modeSwitch = document.getElementById('modeSwitch');
const zoomSwitch = document.getElementById('zoomSwitch');
const modeSegs = Array.from(modeSwitch.querySelectorAll('[data-mode]'));
const zoomSegs = Array.from(zoomSwitch.querySelectorAll('[data-zoom]'));
const playBtn = document.getElementById('playBtn');
const scrub = document.getElementById('scrub');
const timeLabel = document.getElementById('timeLabel');
const resetBtn = document.getElementById('resetBtn');
const railRows = document.getElementById('railRows');
const railHead = document.getElementById('railHead');
const railEnd = document.getElementById('railEnd');
const orbitGroup = document.getElementById('orbitGroup');
const orbitButtons = Array.from(orbitGroup.querySelectorAll('[data-orbit]'));
const defMenu = document.getElementById('defMenu');
const defMenuTitle = document.getElementById('defMenuTitle');
const orbitItem = document.getElementById('orbitItem');
const orbitSubmenu = document.getElementById('orbitSubmenu');

/**
 * What a defended attacker is held *between*. `disc` keeps the defender in the passing
 * lane; the two bricks model a mark that sits on the goal-side line instead.
 */
const ORBIT_TARGETS = ['disc', 'brick', 'reverseBrick'];

/** Screen pixels per field unit, refreshed by renderField(); used for finger slop. */
let pxPerYard = 1;

/** A finger is wider than a mouse: allow this much extra reach, in pixels. */
const HIT_SLOP_PX = 6;

/** The field is always vertical: 90° clockwise, so +x (toward the goal) points down. */
const ROTATE = true;

/** What this machine calls the modifier that pairs an attacker with its defender. */
const PAIR_KEY = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Option' : 'Alt';

const state = {
  play: createPlay('Untitled play'),
  selected: null,
  /** Player marker scale, a view-only control (never serialized). */
  scale: SCALE_DEFAULT,
  /**
   * Zoom the pitch to half the viewport width, goal edge pinned to the bottom. View-only.
   * On by default: a set is designed around the goal, so the goal is what you want filling
   * the screen when the file opens. A narrow window simply shows everything it can.
   */
  zoomGoal: true,
  /** Which point a defender is orbited around, for the Option-drag gesture. Not serialized. */
  orbit: ORBIT_TARGETS[0],
  /** Where the playhead is, in seconds. The field always shows this instant, not t = 0. */
  time: 0,
  /** True while the playhead is running. */
  playing: false,
  /**
   * `place` — the playhead is pinned to 0 and a left drag puts things where they start.
   * `build` — the playhead is free; left drags only select, and a right drag makes
   *           keyframes. View-and-edit mode, never serialized.
   */
  mode: 'place',
};

/** How long a recorded gesture may be, in seconds, before it is squashed. */
const RECORD_MIN = 0.4;
const RECORD_MAX = 3;

/** A throw starts this long, and stretches from here. The box in the timeline is the choice. */
const THROW_LEN = 0.8;
const THROW_MIN = 0.2; // seconds; shorter than a blink and the flight is not a flight
const THROW_STEP = 0.05; // seconds per notch of a stretch drag
const STATE_GAP = 0.05; // seconds of air an edge keeps from a neighbouring disc state

/** Half of the timeline bar that counts as an edge when you go to stretch it. */
const BAR_EDGE_PX = 8;

/** @type {{id: string, dx: number, dy: number, moved: boolean, from: number[]} | null} */
let drag = null;
const lastMove = { x: NaN, y: NaN };
// Pointer moves are queued and drained once per animation frame: a high-rate mouse or a
// trackpad can fire several events between paints, and only the last position needs DOM
// work. Every event still contributes its sample to a recording, so paths lose nothing.
const pendingMoves = [];
const lastQueued = { x: NaN, y: NaN };
let moveFrame = 0;

/**
 * Where the disc is being held up while a gesture asks a question: "which O does it start
 * in?", "who is this thrown to?". The model is untouched until the answer is known, so a
 * gesture that reaches nobody changes nothing at all.
 */
let ghostDisc = null;
/** @type {{i0: number, i1: number, t0: number, t1: number, from: string, to: string}|null} */
let stretch = null;

const layout = () => layoutForField(state.play.field);
const byId = (id) => state.play.entities.find((e) => e.id === id) || null;
const holderId = () => (state.play.disc.states.length ? state.play.disc.states[0][1] : null);
/** Who has the disc at a given moment — the thrower, when a throw is being drawn. */
const holderAt = (t) => poseAt(state.play, t).disc.holder;

/* ------------------------------------------------------------------ render */

function renderAll() {
  renderField();
  renderEntities();
  renderDisc();
  syncControls();
  updateStatus();
}

function renderField() {
  const l = layout();
  board.classList.toggle('is-zoomed', state.zoomGoal);
  const vb = state.zoomGoal
    ? goalViewBox(l, board.clientWidth, board.clientHeight)
    : viewBoxFor(l, ROTATE);
  board.setAttribute('preserveAspectRatio', state.zoomGoal ? 'xMinYMax meet' : 'xMinYMid meet');
  board.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.width} ${vb.height}`);
  pxPerYard = (board.clientWidth || board.getBoundingClientRect().width) / vb.width || 1;
  board.setAttribute('aria-label', `Goaltimate field, ${l.name}, ${r2(l.length)} by ${r2(l.width)} yards`);
  scene.setAttribute('transform', sceneTransform(l, ROTATE));
  fieldLayer.innerHTML = fieldMarkup(l, { rotate: ROTATE });
}

function renderEntities() {
  const seen = new Set();
  const pose = poseAt(state.play, state.time);
  for (const p of pose.entities) {
    const e = byId(p.id);
    if (!e) continue;
    seen.add(e.id);
    let g = entityLayer.querySelector(`[data-id="${cssId(e.id)}"]`);
    if (!g) {
      g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'entity');
      g.setAttribute('data-id', e.id);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      entityLayer.appendChild(g);
    }
    if (g.dataset.team !== e.team || g.dataset.label !== e.label) {
      g.dataset.team = e.team;
      g.dataset.label = e.label;
      g.innerHTML = entityMarkup(e);
    }
    g.setAttribute('aria-label', `${TEAM[e.team].name} ${e.label}`);
    applyEntityTransform(g, { start: [p.x, p.y], facing: p.facing });
  }
  for (const g of [...entityLayer.children]) {
    if (!seen.has(g.dataset.id)) g.remove();
  }
  markSelection();
}

function applyEntityTransform(g, e) {
  g.setAttribute('transform', `translate(${r2(e.start[0])} ${r2(e.start[1])}) scale(${state.scale})`);
  const tag = g.querySelector('.tag');
  if (tag) tag.setAttribute('transform', ROTATE ? 'rotate(-90)' : '');
}

function renderDisc() {
  let g = discLayer.querySelector('.disc-group');
  if (!g) {
    g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'disc-group');
    g.setAttribute('data-id', 'disc');
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', 'Disc');
    g.innerHTML = discMarkup();
    discLayer.appendChild(g);
  }
  // The pose puts the disc at its holder's centre; drawing it tangent to the rim is a
  // view concern, so the offset is added in drawnPose() and nowhere else.
  const drawn = drawnPose();
  const at = ghostDisc || drawn.disc;
  g.setAttribute('transform', `translate(${r2(at[0])} ${r2(at[1])})`);
  g.classList.toggle('is-held', !!drawn.holder && !ghostDisc);
  g.classList.toggle('is-ghost', !!ghostDisc);
}

/**
 * Where the disc is drawn: on the holder's rim, or its resting point if loose.
 * `facing` points at wherever the disc was released, so a held disc sits tangent to the
 * player's circle, on the side closest to that spot.
 */
function discPosition() {
  const owner = holderId();
  const e = owner ? byId(owner) : null;
  if (e) {
    const rad = ((e.facing || 0) * Math.PI) / 180;
    // Tangent: one player radius plus one disc radius from the centre.
    const d = MARKER.radius * state.scale + MARKER.disc;
    return [e.start[0] + Math.cos(rad) * d, e.start[1] + Math.sin(rad) * d];
  }
  const fl = state.play.disc.flight;
  if (fl.length) return [fl[0][1], fl[0][2]];
  return [state.play.field.length / 2, state.play.field.width / 2];
}

/**
 * Where everything is *drawn* at the playhead: the pose, plus the held disc nudged onto
 * its holder's rim. Hit-testing and orbiting work off this rather than the stored start
 * points, so at t > 0 you grab the marker you can actually see.
 */
function drawnPose() {
  const pose = poseAt(state.play, state.time);
  const at = new Map();
  for (const p of pose.entities) at.set(p.id, [p.x, p.y]);
  let disc = [pose.disc.x, pose.disc.y];
  if (pose.disc.holder) {
    const owner = byId(pose.disc.holder);
    const rad = (((owner && owner.facing) || 0) * Math.PI) / 180;
    const d = MARKER.radius * state.scale + MARKER.disc;
    disc = [disc[0] + Math.cos(rad) * d, disc[1] + Math.sin(rad) * d];
  }
  return { at, disc, holder: pose.disc.holder };
}

function markSelection() {
  for (const g of entityLayer.children) {
    g.classList.toggle('is-selected', g.dataset.id === state.selected);
  }
  const d = discLayer.querySelector('.disc-group');
  if (d) d.classList.toggle('is-selected', state.selected === 'disc');
}

/* --------------------------------------------------------------- selection */

function setSelected(id) {
  state.selected = id;
  markSelection();
  updateStatus();
}

function syncControls() {
  sizeRange.value = String(state.scale);
  // The slider's own number, in the slider's own units: "1.4x" answers "how big is that?"
  // without the reader having to drag it to the end and infer the range.
  sizeValue.textContent = `${state.scale.toFixed(1)}\u00d7`;
  scrub.max = String(state.play.duration);
  scrub.value = String(state.time);
  timeLabel.textContent = `${state.time.toFixed(1)} / ${state.play.duration.toFixed(1)} s`;
  // The button is an icon, so the words live in the label, not in the box: a glyph cannot be
  // read by a screen reader, and "Play" is also the tooltip the pointer gets.
  const playWord = state.playing ? 'Pause' : 'Play';
  playBtn.setAttribute('aria-label', playWord);
  playBtn.title = playWord;
  playBtn.setAttribute('aria-pressed', String(state.playing));
  // Two-position switches: both halves stay on screen and the pressed one is the state, so
  // nothing has to be decoded from a word that names the opposite of what is showing.
  for (const seg of zoomSegs) {
    const on = (seg.dataset.zoom === 'goal') === state.zoomGoal;
    seg.setAttribute('aria-pressed', String(on));
    seg.title = seg.dataset.zoom === 'goal'
      ? 'Zoom on the goal area'
      : 'Show the whole field';
  }
  for (const btn of orbitButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.orbit === state.orbit));
  }
  // Two modes, one switch. Setup is the resting half: the set is frozen and drags position
  // players at 0.0 s. Build is the other half: drags record tracks instead.
  const building = state.mode === 'build';
  for (const seg of modeSegs) {
    const on = (seg.dataset.mode === 'build') === building;
    seg.setAttribute('aria-pressed', String(on));
    seg.title = seg.dataset.mode === 'build'
      ? 'Freeze the set, then draw moves with a right-drag'
      : 'Choose where everyone starts';
  }
  board.classList.toggle('is-building', building);
  orbitGroup.dataset.idle = String(!building);
  closeDefMenu();
  renderRail();
}

/* ---------------------------------------------------------------- timeline */

/**
 * One lane per object, always in the same order: the disc on top, then the four attackers,
 * then the four defenders. A gesture draws a bar in the lane of every object it moves, laid
 * out against the play's duration — so two players cutting at once are two bars in the same
 * column, and overlap is something you see rather than something you work out.
 *
 * Bars are read back out of the keyframes (`trackGroups`), never stored, so the timeline
 * cannot show an animation the file does not contain. The lane rows are built once (the
 * roster is fixed at 4v4); only the bars are rebuilt, and only when the set of gestures or
 * the duration changes.
 */
function laneMeta(id) {
  if (id === 'disc') return { id, team: 'disc', name: 'Disc' };
  const e = byId(id);
  return { id, team: e ? e.team : 'O', name: label(id) };
}

function rowIds() {
  return ['disc'].concat(state.play.entities.map((e) => e.id));
}

function buildRailRows() {
  railRows.textContent = '';
  for (const id of rowIds()) {
    const meta = laneMeta(id);
    const row = document.createElement('li');
    row.className = 'track-row';
    row.dataset.id = id;
    const name = document.createElement('span');
    name.className = 'track-name';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.dataset.team = meta.team;
    name.appendChild(dot);
    name.appendChild(document.createTextNode(meta.name));
    const lane = document.createElement('span');
    lane.className = 'track-lane';
    row.appendChild(name);
    row.appendChild(lane);
    railRows.appendChild(row);
  }
  railRows.dataset.rows = rowIds().join(',');
}

/**
 * The panel takes every pixel the pitch is not using, so the lanes get as much resolution
 * as the window can give them. Measured from the rendered board rather than guessed from
 * the viewBox: the zoom crop makes the board narrower, and the timeline should widen to
 * match the moment it does.
 */
const RAIL_MIN = 190;

function sizeRail() {
  // The board's own box is not the field: it is whatever the viewBox aspect makes it, and it
  // is full-width when zoomed. What the rail must clear is the drawn pitch, so take the four
  // corners of the field through the scene's transform — correct under the crop, the margin
  // and the rotation alike.
  const l = layout();
  const ctm = scene.getScreenCTM();
  let right = board.getBoundingClientRect().right;
  if (ctm) {
    right = -Infinity;
    for (const [x, y] of [
      [0, 0],
      [l.length, 0],
      [l.length, l.width],
      [0, l.width],
    ]) {
      right = Math.max(right, ctm.a * x + ctm.c * y + ctm.e);
    }
  }
  const free = Math.round(window.innerWidth - right - 10 - 8);
  if (free >= RAIL_MIN) rail.style.width = `${free}px`;
  else rail.style.removeProperty('width');
  // Sit under the toolbar rather than at a guessed offset. The toolbar wraps to as many rows
  // as the buttons need, and 50% larger labels change that count, so the only stable answer
  // is to measure it: the panel may never cover a control.
  const tools = document.querySelector('.toolbar').getBoundingClientRect();
  const top = Math.max(52, Math.round(tools.bottom + 8));
  rail.style.top = `${top}px`;
  // The dock is at the bottom right, and the rail hangs from the top of the same column, so
  // publish its height for anything that has to clear it (the flash chip) and cap the rail so
  // a short window scrolls the lanes instead of stacking them on top of the size slider.
  const dock = viewDock.getBoundingClientRect();
  document.documentElement.style.setProperty('--dock-h', `${Math.round(dock.height + 8)}px`);
  const room = Math.round(dock.top - top - 10);
  rail.style.maxHeight = dock.height ? `${Math.max(140, room)}px` : '';
  rail.classList.toggle('is-tight', dock.height > 0 && room < rail.scrollHeight);
}

function barFor(spec, scale) {
  const meta = laneMeta(spec.id);
  const isThrow = spec.kind === 'throw';
  const bar = document.createElement(spec.provisional ? 'span' : 'button');
  bar.className = spec.provisional ? 'bar is-provisional' : isThrow ? 'bar is-throw' : 'bar';
  if (!spec.provisional) {
    bar.type = 'button';
    bar.dataset.group = String(spec.group);
    bar.dataset.id = spec.id;
    if (isThrow) {
      bar.dataset.throw = String(spec.index);
      const say = `Throw ${label(spec.from)} to ${label(spec.to)}`;
      bar.title = `${say} · ${spec.t0.toFixed(1)}–${spec.t1.toFixed(1)} s — drag the ends to stretch it`;
      bar.setAttribute('aria-label', `${say}, from ${spec.t0.toFixed(1)} to ${spec.t1.toFixed(1)} seconds`);
    } else {
      bar.title = `${meta.name} · ${spec.t0.toFixed(1)}–${spec.t1.toFixed(1)} s — click to jump here`;
      bar.setAttribute(
        'aria-label',
        `${meta.name}, animation from ${spec.t0.toFixed(1)} to ${spec.t1.toFixed(1)} seconds`,
      );
    }
  }
  bar.dataset.t0 = String(spec.t0);
  bar.dataset.t1 = String(spec.t1);
  bar.style.left = `${(spec.t0 / scale) * 100}%`;
  bar.style.width = `${Math.max(0, (spec.t1 - spec.t0) / scale) * 100}%`;
  return bar;
}

let railScale = 0;

function renderRail() {
  const ids = rowIds();
  if (railRows.dataset.rows !== ids.join(',')) buildRailRows();
  sizeRail();

  const groups = trackGroups(state.play);
  // A recording that runs past the end of the play extends the play; the scale grows with it
  // so the bar you are drawing stays on screen instead of pinning to the right edge.
  const live = drag && drag.record ? recordSpan(drag.record) : null;
  const scale = Math.max(0.1, state.play.duration, live ? live.t1 : 0);
  railScale = scale;
  railEnd.textContent = `${scale.toFixed(1)} s`;

  const bars = [];
  for (const g of groups) for (const run of g.runs) bars.push({ g, run });
  const stamp =
    `${scale}|` +
    bars.map((b) => `${b.g.group}:${b.run.id}:${b.run.kind || ''}:${b.run.t0}:${b.run.t1}`).join('|');

  if (railRows.dataset.bars !== stamp) {
    for (const lane of railRows.querySelectorAll('.track-lane')) lane.textContent = '';
    for (const { g, run } of bars) {
      const row = railRows.querySelector(`.track-row[data-id="${run.id}"]`);
      if (!row) continue;
      row
        .querySelector('.track-lane')
        .appendChild(
          barFor(
            { group: g.group, id: run.id, t0: run.t0, t1: run.t1, kind: run.kind, index: g.group < 0 ? -g.group - 1 : -1, from: run.from, to: run.to },
            scale,
          ),
        );
    }
    railRows.dataset.bars = stamp;
  }

  // The gesture under your finger, drawn as a growing hatched bar on the lane of every
  // object it will move. Nothing is committed yet: this is the shape of the track to come.
  for (const bar of railRows.querySelectorAll('.bar.is-provisional')) bar.remove();
  if (live) {
    for (const id of [drag.id].concat(drag.pair ? [drag.pair.id] : [])) {
      const row = railRows.querySelector(`.track-row[data-id="${id}"]`);
      if (row) row.querySelector('.track-lane').appendChild(barFor({ id, ...live, provisional: true }, scale));
    }
  }

  // The catch ends the track: a receiver stands still from then on, so whatever was drawn
  // after the catch is dead. It stays in the file (nothing is destroyed) but it is drawn as
  // dead — grey, and hatched from the catch mark where a bar straddles it.
  const caught = G.format.caughtAt(state.play);
  for (const bar of railRows.querySelectorAll('.bar:not(.is-provisional):not(.is-throw)')) {
    const cut = caught.get(bar.dataset.id);
    bar.classList.remove('is-dead', 'is-cut');
    bar.style.removeProperty('--cut');
    if (cut === undefined) continue;
    const t0 = Number(bar.dataset.t0);
    const t1 = Number(bar.dataset.t1);
    if (t0 >= cut - 1e-9) {
      bar.classList.add('is-dead');
    } else if (t1 > cut + 1e-9) {
      bar.classList.add('is-cut');
      bar.style.setProperty('--cut', `${((cut - t0) / Math.max(1e-6, t1 - t0)) * 100}%`);
    }
  }

  // Everything that is happening at the playhead is lit; the rest dims.
  for (const bar of railRows.querySelectorAll('.bar:not(.is-provisional)')) {
    const t0 = Number(bar.dataset.t0);
    const t1 = Number(bar.dataset.t1);
    bar.classList.toggle('is-live', state.time >= t0 - 1e-9 && state.time <= t1 + 1e-9);
  }
  for (const row of railRows.querySelectorAll('.track-row')) {
    row.classList.toggle('is-selected', row.dataset.id === state.selected);
  }

  const lane = railRows.querySelector('.track-lane');
  if (lane) {
    // The playhead is the play's, never the recording's: it stays where the track starts.
    railHead.style.left = `${lane.offsetLeft + lane.offsetWidth * Math.min(1, state.time / scale)}px`;
    // One gridline per second, measured rather than guessed: a lane is a percentage wide,
    // so the pixel width of a second only exists after layout.
    railRows.style.setProperty('--sec', `${lane.offsetWidth / scale}px`);
  }
}

/**
 * Jumping to a bar puts the field back at the start of that animation and selects the player
 * whose lane you clicked — for a paired gesture, the one you pointed at, not just the first.
 */
function jumpTo(group, id) {
  const rec = trackGroups(state.play).find((g) => g.group === group);
  if (!rec) return;
  const run = rec.runs.find((r) => r.id === id);
  stopPlaying();
  setTime(run ? run.t0 : rec.t0);
  setSelected(id && id !== 'disc' ? id : rec.ids[0] || null);
}

/** The point defenders are placed between their attacker and. */
function orbitTarget() {
  const l = layout();
  if (state.orbit === 'brick') return l.brick;
  if (state.orbit === 'reverseBrick') return l.reverseBrick;
  return drawnPose().disc;
}

/** The defender marking `e`, judged at the moment the gesture starts. */
function nearestDefender(e, at) {
  const op = (at && at.get(e.id)) || e.start;
  let best = null;
  let bestD = Infinity;
  for (const d of state.play.entities) {
    if (d.team !== 'D') continue;
    const dp = (at && at.get(d.id)) || d.start;
    const dist = Math.hypot(dp[0] - op[0], dp[1] - op[1]);
    if (dist < bestD) {
      bestD = dist;
      best = d;
    }
  }
  return best;
}

/**
 * Keep the marked defender between its attacker and the orbit point, at the spacing the
 * pair already had. Because the direction is recomputed from a continuous function of the
 * drag, the defender sweeps round on a curve instead of translating stiffly.
 *
 * If the orbit point is too close to stand between the two markers, the pair moves rigidly
 * instead — better a stiff mark than two players drawn on top of each other.
 *
 * The floor is the *design's* marking distance, not the live marker size: `scale` is a
 * view-only slider, and a bigger circle on screen must not rewrite a recorded track. At the
 * default 0.7 it is exactly one marker diameter — the same 1.4 yd the default set is built on.
 */
const MARK_GAP = 2 * MARKER.radius * SCALE_DEFAULT; // 1.4 yd

/**
 * How far the attacker travels while a mark that starts on the wrong side swings onto the
 * line, in yards. Measured against the drawing rather than the clock, so the same drag always
 * records the same play however fast it was made.
 */
const SWING_YARDS = 2.5;

/** Shortest signed angle from one bearing to another, in radians. */
function bearingError(from, at, to) {
  const want = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const have = Math.atan2(at[1] - from[1], at[0] - from[0]);
  let d = have - want;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

/**
 * The orbit point as seen from `from`, turned by `by` radians about it.
 *
 * The default set marks goal-side, so a defender told to orbit the *disc* starts on the far
 * side of its attacker and would otherwise be teleported 2.8 yd straight through him on the
 * first sample. Turning the aim instead keeps the spacing exact while the mark swings round
 * onto the line — and when the mark already starts on the line the angle is zero, so the
 * ordinary case is untouched.
 */
function aimTurned(from, target, by) {
  if (!by) return target;
  const dx = target[0] - from[0];
  const dy = target[1] - from[1];
  const c = Math.cos(by);
  const s = Math.sin(by);
  return [from[0] + dx * c - dy * s, from[1] + dx * s + dy * c];
}

function orbiterAt(oPos, pair) {
  const floor = MARK_GAP;
  const gap = Math.hypot(pair.offset[0], pair.offset[1]);
  let aim = orbitTarget();
  if (pair.swing) {
    const u = Math.min(1, Math.max(0, (pair.travel || 0) / SWING_YARDS));
    aim = aimTurned(oPos, aim, pair.swing.error * (1 - u));
  }
  const between = betweenPoint(oPos, aim, gap, floor);
  const pos = between || [oPos[0] + pair.offset[0], oPos[1] + pair.offset[1]];
  return clampToField(layout(), pos, LIMITS.margin);
}

/* -------------------------------------------------- setup-mode orbit menu */

/**
 * A right click on a defender in setup mode, and what it is for.
 *
 * The set is a pose, so the only placement a drag cannot express is a *relationship*: "stand
 * the same distance off your attacker, but on the line to the brick". Dragging can move a
 * marker anywhere; it cannot preserve the spacing it had while swinging it round a point.
 * That is the whole menu — one question, one answer, and the marker snaps.
 */

/** A press that travels further than this is a drag, not a click: no menu. */
const MENU_SLOP_PX = 4;

/** The defender and the screen point a pending right click was made at. */
let pressMenu = null;

/** The defender the open menu is about. */
let menuDefender = null;

const ORBIT_LABEL = { disc: 'to the disc', brick: 'to the brick', reverseBrick: 'to the reverse brick' };

/** The attacker a defender is nearest to, which is the one it is marking. */
function nearestAttacker(pos, at) {
  let best = null;
  let bestD = Infinity;
  for (const a of state.play.entities) {
    if (a.team !== 'O') continue;
    const ap = (at && at.get(a.id)) || a.start;
    const d = Math.hypot(ap[0] - pos[0], ap[1] - pos[1]);
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  return best;
}

/**
 * Where the orbit menu puts a defender: the same distance off its attacker, on the line.
 * The disc is the point it is *drawn* at (tangent to the holder's rim), which is the same
 * point the drag orbit aims at — so the two gestures agree.
 */
function orbitAim(key, drawn) {
  const l = layout();
  if (key === 'brick') return l.brick;
  if (key === 'reverseBrick') return l.reverseBrick;
  return drawn.disc;
}

/**
 * Swing a defender onto the line from its nearest attacker to a chosen point, keeping the
 * distance it already stood at. This is the setup-time twin of the Option-drag orbit: same
 * geometry, applied once, to a pose rather than a path.
 */
function orbitSnap(id, key) {
  const e = byId(id);
  if (!e || e.team !== 'D') return false;
  const drawn = drawnPose();
  const pos = drawn.at.get(id) || e.start;
  const mate = nearestAttacker(pos, drawn.at);
  if (!mate) {
    flash('No attacker to orbit around yet');
    return false;
  }
  const oPos = drawn.at.get(mate.id) || mate.start;
  const aim = orbitAim(key, drawn);
  const gap = Math.hypot(pos[0] - oPos[0], pos[1] - oPos[1]);
  // Between the two, never past the midpoint, and never inside the marking distance — the
  // same rule the drag orbit uses. A point that is too close to stand between (a disc in its
  // own attacker's hands is the common case) is refused rather than answered by drawing two
  // markers on top of each other.
  const landing = betweenPoint(oPos, aim, gap, MARK_GAP);
  if (!landing) {
    flash(
      key === 'disc' && drawn.holder === mate.id
        ? `The disc is in ${label(mate.id)}'s hands — no room to stand between them`
        : `${label(mate.id)} is too close to the ${ORBIT_LABEL[key].replace('to the ', '')} to stand between`,
    );
    return false;
  }
  const to = clampToField(layout(), landing, LIMITS.margin);
  shiftPlayer(e, to);
  faceToward(e, oPos);
  renderEntities();
  markSelection();
  renderRail();
  const off = Math.hypot(e.start[0] - oPos[0], e.start[1] - oPos[1]);
  flash(`${label(id)} orbited ${ORBIT_LABEL[key]} — ${off.toFixed(1)} yd off ${label(mate.id)}`);
  return true;
}

/** Roughly how tall the second level is: three items, their padding and the border. */
const SUBMENU_H = 136;

/** Put the menu at the click, inside the viewport, with both levels facing inward. */
function placeMenu(clientX, clientY) {
  defMenu.hidden = false;
  defMenu.classList.remove('is-flipped', 'is-low');
  const box = defMenu.getBoundingClientRect();
  const pad = 8;
  const left = Math.min(Math.max(pad, clientX), Math.max(pad, window.innerWidth - box.width - pad));
  const top = Math.min(Math.max(pad, clientY), Math.max(pad, window.innerHeight - box.height - pad));
  defMenu.style.left = `${Math.round(left)}px`;
  defMenu.style.top = `${Math.round(top)}px`;
  // The list opens to the right and downward, so each level flips near the edge it would
  // otherwise fall off: sideways first, then upward.
  if (left + box.width + 160 > window.innerWidth) defMenu.classList.add('is-flipped');
  if (top + 40 + SUBMENU_H > window.innerHeight) defMenu.classList.add('is-low');
}

function openDefMenu() {
  if (!pressMenu) return;
  const { id, x, y } = pressMenu;
  pressMenu = null;
  const e = byId(id);
  if (!e || e.team !== 'D') return;
  menuDefender = id;
  const mate = nearestAttacker(e.start, null);
  defMenuTitle.textContent = mate ? `${label(id)} marking ${label(mate.id)}` : label(id);
  orbitItem.setAttribute('aria-expanded', 'false');
  placeMenu(x, y);
  // The menu is opened by a click, so it may point at its subject.
  setSelected(id);
}

function closeDefMenu() {
  if (defMenu.hidden) return;
  defMenu.hidden = true;
  orbitItem.setAttribute('aria-expanded', 'false');
}

orbitItem.addEventListener('click', () => {
  const open = orbitItem.getAttribute('aria-expanded') === 'true';
  orbitItem.setAttribute('aria-expanded', String(!open));
});

orbitSubmenu.addEventListener('click', (evt) => {
  const btn = evt.target.closest('[data-orbit-dir]');
  if (!btn) return;
  const id = menuDefender;
  closeDefMenu();
  if (id) orbitSnap(id, btn.dataset.orbitDir);
});

// Anywhere else: the menu was a question, and the answer was no.
document.addEventListener('pointerdown', (evt) => {
  if (defMenu.hidden) return;
  if (defMenu.contains(evt.target)) return;
  closeDefMenu();
});

window.addEventListener('resize', closeDefMenu);

/** Move the playhead: the field redraws at that instant. */
function setTime(t) {
  state.time = Math.min(Math.max(Number(t) || 0, 0), state.play.duration);
  renderEntities();
  renderDisc();
  syncControls();
}

let frame = 0;
let lastFrame = 0;

function tick(now) {
  if (!state.playing) return;
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const next = state.time + dt;
  if (next >= state.play.duration) {
    setTime(state.play.duration);
    stopPlaying();
    return;
  }
  setTime(next);
  frame = requestAnimationFrame(tick);
}

function startPlaying() {
  if (state.playing) return;
  // Play from the end means "play it again", which is what the button is for.
  if (state.time >= state.play.duration) setTime(0);
  state.playing = true;
  lastFrame = performance.now();
  syncControls();
  frame = requestAnimationFrame(tick);
}

function stopPlaying() {
  state.playing = false;
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  syncControls();
}

function updateStatus() {
  const sel = state.selected;
  const drawn = drawnPose();
  if (!sel) {
    statusLine.textContent =
      state.mode === 'build'
        ? `Right-drag a player to record a move from ${state.time.toFixed(1)} s, or the disc to throw it to a player. Hold ${PAIR_KEY} and right-drag an attacker to bring its defender along.`
        : 'Drag a player to place them, or the disc onto an attacker to say who starts with it.';
  } else if (sel === 'disc') {
    const [x, y] = drawn.disc;
    statusLine.textContent = drawn.holder
      ? `Disc held by ${label(drawn.holder)} · drag it onto another attacker to say who starts with it`
      : state.mode === 'build'
        ? `Disc in the air at ${fmt(x)}, ${fmt(y)} · right-drag it to throw again`
        : `Disc loose at ${fmt(x)}, ${fmt(y)}`;
  } else {
    const e = byId(sel);
    const p = drawn.at.get(sel) || (e && e.start) || [0, 0];
    const keys = e && e.waypoints.length ? ` · ${e.waypoints.length} keyframes` : '';
    statusLine.textContent = e
      ? `${TEAM[e.team].name} ${e.label} · ${fmt(p[0])}, ${fmt(p[1])}${keys}`
      : '';
  }
  // The chip is the coordinate readout, so a status refresh normally clears it — but a
  // message just flashed *by* the gesture that caused the refresh is the whole point of it,
  // so a live flash outranks the standing readout.
  if (Date.now() >= (flash.until || 0)) coordChip.textContent = '';
}

/** Where the pointer is, in yards — the standing readout, which a message outranks. */
function chip(text) {
  window.clearTimeout(flash.t);
  flash.until = 0;
  coordChip.textContent = text;
}

/** A one-shot message in the chip: how a refused gesture explains itself. */
function flash(msg) {
  coordChip.textContent = msg;
  flash.until = Date.now() + 2400;
  window.clearTimeout(flash.t);
  flash.t = window.setTimeout(() => {
    flash.until = 0;
    coordChip.textContent = '';
  }, 2400);
}

/* ----------------------------------------------------------------- pointer */

function toField(evt) {
  const ctm = scene.getScreenCTM();
  if (!ctm) return null;
  const p = new DOMPoint(evt.clientX, evt.clientY).matrixTransform(ctm.inverse());
  return [p.x, p.y];
}

/**
 * What is under the pointer. Sizes are the drawn ones, plus a little slop for fingers;
 * the nearest centre wins, so two touching markers never hand the drag to the wrong one
 * (which is what happens when you just take whatever element happens to be on top).
 */
function pickAt(p, slopYd) {
  const radius = MARKER.radius * state.scale;
  const drawn = drawnPose();
  let best = null;
  let bestD = Infinity;
  for (const e of state.play.entities) {
    const q = drawn.at.get(e.id) || e.start;
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d <= radius + slopYd && d < bestD) {
      bestD = d;
      best = e.id;
    }
  }
  const [dx, dy] = drawn.disc;
  const dd = Math.hypot(p[0] - dx, p[1] - dy);
  if (dd <= MARKER.disc + slopYd && dd <= bestD) best = 'disc'; // the disc is drawn on top
  return best;
}

/**
 * Move gestures. A right-drag and a control-click-drag are the same input spelled two
 * ways: macOS turns control + left click into a right click, Windows and Linux give you a
 * real button 2, and trackpads sometimes only offer one of the two. Middle click and the
 * browser's back/forward buttons are not moves.
 */
function isMoveGesture(evt) {
  if (evt.button === 2) return true;
  return evt.button === 0 && !!evt.ctrlKey;
}

/**
 * The same point conversion, from raw client coordinates, for either event family.
 *
 * `move` says the press came from a move gesture (right button / control-click). What that
 * means depends on the mode, and this is the only place that decides:
 *
 *   place  a plain left press puts something where it starts; a move gesture does nothing
 *   build  a plain left press only selects; a move gesture records a path
 */
function pressAt(clientX, clientY, slopYd, move, pairUp) {
  pressMenu = null;
  const p = toField({ clientX, clientY });
  if (!p) return false;
  const id = pickAt(p, slopYd);
  if (!id) {
    setSelected(null);
    return false;
  }
  const drawn = drawnPose();
  const cur = id === 'disc' ? drawn.disc.slice() : (drawn.at.get(id) || byId(id).start).slice();

  if (state.mode === 'build') {
    setSelected(id);
    if (!move) return true; // left drag in build mode: point at things, move nothing
    // The thrower stays put: a player with the disc in hand is the origin of everything
    // that follows, and sliding them would move the disc without saying so. Hand it off in
    // placing mode instead.
    if (drawn.holder === id) {
      flash(`The disc is in ${label(id)}'s hands — hand it off in placing mode to move them`);
      return true;
    }
    if (id === 'disc') {
      // A throw is a right-drag of the disc: from the hands that hold it, at the playhead you
      // are standing on, to a player. Nothing about the play changes until the disc is let go
      // over somebody.
      const thrower = drawn.holder;
      if (!thrower) {
        flash('The disc is loose — no one can throw it from here');
        return true;
      }
      drag = {
        id: 'disc',
        dx: 0,
        dy: 0,
        moved: false,
        from: cur,
        throw: { from: thrower, fromPos: cur.slice(), t0: r2(state.time) },
      };
      lastMove.x = NaN;
      lastMove.y = NaN;
      lastQueued.x = NaN;
      lastQueued.y = NaN;
      board.classList.add('recording');
      return true;
    }
    drag = {
      id,
      dx: cur[0] - p[0],
      dy: cur[1] - p[1],
      moved: false,
      from: cur,
      record: { t0: r2(state.time), startedAt: performance.now(), samples: [cur] },
    };
    // The same pairing gesture, now writing a second track on the same clock.
    const e = byId(id);
    const mate = pairUp && e && e.team === 'O' ? nearestDefender(e, drawn.at) : null;
    if (mate) {
      const mp = drawn.at.get(mate.id) || mate.start;
      drag.pair = {
        id: mate.id,
        offset: [r2(mp[0] - cur[0]), r2(mp[1] - cur[1])],
        samples: [mp.slice()],
        // Where the mark starts relative to the line it is about to hold, and how far the
        // attacker has carried it so far.
        swing: { error: bearingError(cur, mp, orbitTarget()) },
        travel: 0,
      };
    }
    lastMove.x = NaN;
    lastMove.y = NaN;
    lastQueued.x = NaN;
    lastQueued.y = NaN;
    board.classList.add('recording');
    return true;
  }

  // Place mode. The right button moves nothing here on purpose: the set is frozen, and
  // freezing it is the whole point of the left button still working. A right *click* on a
  // defender is not a drag though — it is the orbit menu, so the press is remembered and
  // the release opens the menu only if the pointer never travelled.
  if (move) {
    const e = byId(id);
    if (e && e.team === 'D' && !pairUp && state.time === 0) {
      pressMenu = { id, x: clientX, y: clientY };
    }
    return false;
  }
  // Placing players is a t = 0 act. With the playhead anywhere else, a press selects
  // (so the timeline can show its keyframes) but does not move anything.
  if (state.time > 0) {
    setSelected(id);
    flash(`Set the playhead to 0.0 s to move players`);
    return true;
  }
  drag = { id, dx: cur[0] - p[0], dy: cur[1] - p[1], moved: false, from: cur };
  lastMove.x = NaN;
  lastMove.y = NaN;
  lastQueued.x = NaN;
  lastQueued.y = NaN;
  setSelected(id);
  board.classList.add('dragging');
  return true;
}

/**
 * Move a player *and* their track. A recorded animation belongs to the play that placed
 * them, so dragging their start slides the whole thing instead of detaching a path from a
 * body that is no longer under it. The slide is limited so that no keyframe leaves the
 * field, which can leave the marker short of the pointer when the track already reaches an
 * edge — better a marker that stops than a path that clips.
 */
function shiftPlayer(e, target) {
  const { x0, y0, x1, y1 } = layout().bounds;
  const m = LIMITS.margin;
  const pts = e.waypoints.length ? [e.start, ...e.waypoints.map((k) => [k[1], k[2]])] : [e.start];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const fit = (want, lo, hi) => (lo > hi ? 0 : Math.min(hi, Math.max(lo, want)));
  const dx = fit(target[0] - e.start[0], x0 + m - minX, x1 - m - maxX);
  const dy = fit(target[1] - e.start[1], y0 + m - minY, y1 - m - maxY);
  e.start = [r2(e.start[0] + dx), r2(e.start[1] + dy)];
  if (dx || dy) {
    // Slide every key, and keep each key's columns: the fourth element is the gesture that
    // owns the key, so rebuilding the tuple would detach the track from its bar in the
    // timeline — a moving player would quietly lose their animation identity.
    e.waypoints = e.waypoints.map((k) => {
      const next = k.slice();
      next[1] = r2(k[1] + dx);
      next[2] = r2(k[2] + dy);
      return next;
    });
  }
  return e.start;
}

/**
 * The one movement path. Pointer events and mouse events both land here; the second copy
 * of the same coordinates is dropped, so an engine that sends both does not work twice.
 */
/** The field point a pointer position drags to, clamped inside the playable margin. */
function dragTarget(clientX, clientY) {
  if (!drag) return null;
  const p = toField({ clientX, clientY });
  if (!p) return null;
  return clampToField(layout(), [p[0] + drag.dx, p[1] + drag.dy], LIMITS.margin);
}

/** Add one sample to the gesture's buffer without touching the DOM. */
function noteRecordSample(target) {
  if (!drag || !drag.record) return;
  drag.record.samples.push(target);
  if (drag.pair) {
    const prev = drag.record.samples[drag.record.samples.length - 2];
    if (prev) {
      drag.pair.travel = (drag.pair.travel || 0) + Math.hypot(target[0] - prev[0], target[1] - prev[1]);
    }
    drag.pair.samples.push(orbiterAt(target, drag.pair));
  }
}

/** Queue a pointer move; the frame tick paints once with the latest position. */
function queueMove(clientX, clientY) {
  if (!drag) return;
  if (clientX === lastQueued.x && clientY === lastQueued.y) return;
  lastQueued.x = clientX;
  lastQueued.y = clientY;
  pendingMoves.push([clientX, clientY]);
  if (!moveFrame) moveFrame = requestAnimationFrame(flushMoves);
}

/** Drain the queue: recording keeps every sample, the DOM is only updated at the last one. */
function flushMoves() {
  if (moveFrame) {
    cancelAnimationFrame(moveFrame);
    moveFrame = 0;
  }
  if (!pendingMoves.length) return;
  const queued = pendingMoves.splice(0, pendingMoves.length);
  if (!drag) return;
  const last = queued[queued.length - 1];
  let sampled = false;
  if (drag.record) {
    for (let i = 0; i < queued.length - 1; i++) {
      const target = dragTarget(queued[i][0], queued[i][1]);
      if (!target) continue;
      drag.moved = true;
      noteRecordSample(target);
      sampled = true;
    }
  }
  // If intermediate samples arrived, the DOM is behind them even when the last point is
  // where it already was — so bypass moveTo's duplicate guard.
  if (sampled) {
    lastMove.x = NaN;
    lastMove.y = NaN;
  }
  moveTo(last[0], last[1]);
}

/**
 * The middle of a recording gesture, drawn cheaply: the provisional bar grows in place,
 * and the full rail pass (which measures layout and re-reads every lane) is left for the
 * release. Only a scale change — the gesture pushing past the end of the play — needs a
 * real re-render, because committed bars are positioned as percentages of the scale.
 */
function renderProvisional() {
  const live = drag && drag.record ? recordSpan(drag.record) : null;
  if (!live) return;
  const scale = Math.max(0.1, state.play.duration, live.t1);
  if (Math.abs(scale - railScale) > 1e-9) {
    renderRail();
    return;
  }
  railEnd.textContent = `${scale.toFixed(1)} s`;
  for (const id of [drag.id].concat(drag.pair ? [drag.pair.id] : [])) {
    const row = railRows.querySelector(`.track-row[data-id="${cssId(id)}"]`);
    if (!row) continue;
    const lane = row.querySelector('.track-lane');
    let bar = lane.querySelector('.bar.is-provisional');
    if (!bar) {
      bar = barFor({ id, ...live, provisional: true }, scale);
      lane.appendChild(bar);
    }
    bar.dataset.t0 = String(live.t0);
    bar.dataset.t1 = String(live.t1);
    bar.style.left = `${(live.t0 / scale) * 100}%`;
    bar.style.width = `${Math.max(0, (live.t1 - live.t0) / scale) * 100}%`;
  }
}

function moveTo(clientX, clientY) {
  if (!drag) return false;
  if (clientX === lastMove.x && clientY === lastMove.y) return false;
  lastMove.x = clientX;
  lastMove.y = clientY;
  const target = dragTarget(clientX, clientY);
  if (!target) return false;
  drag.moved = true;

  if (drag.throw) {
    // The disc follows the pointer and a dotted line says who it is coming from, so the
    // gesture reads as a throw in flight rather than as a thing being dragged around.
    ghostDisc = target;
    renderDisc();
    drawThrowLine(drag.throw.fromPos, target);
    const over = receiverUnder(target);
    markThrowTarget(over ? over.id : null);
    chip(`${fmt(target[0])}, ${fmt(target[1])}`);
    return true;
  }

  if (drag.record) {
    // Recording never touches the model: the start points stay where they start, and the
    // draw is only a buffer until the release. What you see move is the preview.
    const e = byId(drag.id);
    if (!e) return false;
    const g = entityLayer.querySelector(`[data-id="${cssId(e.id)}"]`);
    if (g) applyEntityTransform(g, { start: target, facing: e.facing });
    noteRecordSample(target);
    if (drag.pair) {
      const mate = byId(drag.pair.id);
      if (mate) {
        const mp = drag.pair.samples[drag.pair.samples.length - 1];
        const mg = entityLayer.querySelector(`[data-id="${cssId(mate.id)}"]`);
        if (mg) applyEntityTransform(mg, { start: mp, facing: mate.facing });
        drawPreview(drag.pair.id, drag.pair.samples);
      }
    }
    if (drag.record.t0 === 0 && holderId() === e.id) renderDisc();
    drawPreview(e.id, drag.record.samples);
    // The track grows while you draw it: same numbers as the release will commit.
    renderProvisional();
    chip(`${fmt(target[0])}, ${fmt(target[1])}`);
    return true;
  }

  if (drag.id === 'disc') {
    // Setup mode: the disc may be carried anywhere, but it has to be put *down* in an
    // attacker's hands, so the drag shows where it would land and the release decides.
    ghostDisc = target;
    renderDisc();
    const over = discStartUnder(target);
    markThrowTarget(over ? over.id : null);
    chip(`${fmt(target[0])}, ${fmt(target[1])}`);
  } else {
    const e = byId(drag.id);
    if (!e) return false;
    const pos = shiftPlayer(e, target);
    const g = entityLayer.querySelector(`[data-id="${cssId(e.id)}"]`);
    if (g) applyEntityTransform(g, e);
    if (holderId() === e.id) renderDisc();
    chip(`${fmt(pos[0])}, ${fmt(pos[1])}`);
  }
  return true;
}

board.addEventListener('pointerdown', (evt) => {
  // A mouse is always "primary"; only extra fingers are filtered out here.
  if (evt.pointerType !== 'mouse' && !evt.isPrimary) return;
  if (evt.button !== 0 && !isMoveGesture(evt)) return;
  const slop = evt.pointerType === 'mouse' ? 0 : HIT_SLOP_PX / pxPerYard;
  if (!pressAt(evt.clientX, evt.clientY, slop, isMoveGesture(evt), evt.altKey)) return;
  try {
    board.setPointerCapture(evt.pointerId);
  } catch {
    /* pointer capture is a nicety, not a requirement */
  }
  evt.preventDefault();
});

board.addEventListener('pointermove', (evt) => {
  if (drag) {
    queueMove(evt.clientX, evt.clientY);
    evt.preventDefault();
  }
  noteMenuTravel(evt.clientX, evt.clientY);
});

// Some engines are stingy with pointermove while a non-primary button is held: the mouse
// events still arrive, so they get a second chance. Duplicates are dropped by `lastMove`.
board.addEventListener('mousedown', (evt) => {
  if (drag) return; // the pointer event already started this drag
  if (evt.button !== 0 && !isMoveGesture(evt)) return;
  if (pressAt(evt.clientX, evt.clientY, 0, isMoveGesture(evt), evt.altKey)) evt.preventDefault();
});

window.addEventListener('mousemove', (evt) => {
  if (drag) queueMove(evt.clientX, evt.clientY);
  noteMenuTravel(evt.clientX, evt.clientY);
});

window.addEventListener('mouseup', () => {
  if (drag) endDrag({ pointerId: -1 });
  else openDefMenu();
});

/**
 * A press that travels is a drag, and in setup mode a right-drag does nothing at all — so
 * the pending menu is dropped rather than opened under the pointer.
 */
function noteMenuTravel(clientX, clientY) {
  if (!pressMenu) return;
  if (Math.hypot(clientX - pressMenu.x, clientY - pressMenu.y) > MENU_SLOP_PX) pressMenu = null;
}

// Dragging an <svg> child can start the browser's own image drag and steal the gesture.
['dragstart', 'selectstart'].forEach((type) => {
  board.addEventListener(type, (evt) => evt.preventDefault());
});

/**
 * How long the gesture being drawn will be, in seconds: the time you have spent drawing,
 * clamped so a flick still plays and a slow, careful drag does not eat the play.
 *
 * The provisional bar in the timeline and the committed keyframes both come from here, so
 * the bar you watch grow while drawing is exactly the track you get on release.
 */
function recordSpan(rec) {
  const elapsed = (performance.now() - rec.startedAt) / 1000;
  const duration = Math.min(RECORD_MAX, Math.max(RECORD_MIN, Math.round(elapsed * 10) / 10));
  return { duration, t0: rec.t0, t1: r2(rec.t0 + duration) };
}

/** The dashed trail of the gesture being recorded, one polyline per object. */
function drawPreview(id, points) {
  let path = previewLayer.querySelector(`[data-track="${cssId(id)}"]`);
  if (!path) {
    path = document.createElementNS(NS, 'path');
    path.setAttribute('class', 'preview-path');
    path.setAttribute('data-track', id);
    previewLayer.appendChild(path);
  }
  path.setAttribute(
    'd',
    points.map((q, i) => `${i ? 'L' : 'M'}${r2(q[0])} ${r2(q[1])}`).join(''),
  );
}

/** The dotted line of a throw in flight: from the hands that hold it to the disc itself. */
function drawThrowLine(a, b) {
  let line = previewLayer.querySelector('[data-track="throw"]');
  if (!line) {
    line = document.createElementNS(NS, 'line');
    line.setAttribute('class', 'preview-line');
    line.setAttribute('data-track', 'throw');
    previewLayer.appendChild(line);
  }
  line.setAttribute('x1', r2(a[0]));
  line.setAttribute('y1', r2(a[1]));
  line.setAttribute('x2', r2(b[0]));
  line.setAttribute('y2', r2(b[1]));
}

function clearPreview() {
  previewLayer.textContent = '';
  for (const bar of railRows.querySelectorAll('.bar.is-provisional')) bar.remove();
}

/**
 * A finished gesture becomes keyframes.
 *
 * The duration is the time you spent drawing, clamped: a flick should still play, and a
 * slow, careful drag should not take three seconds of screen time when the point is the
 * shape. Times come from arc length (see path.js), so pauses in the drag do not become
 * pauses in the play.
 *
 * Anything already keyed inside the window is replaced — the new draw wins, and the count
 * is reported rather than quietly swallowed.
 */
function commitRecord(finished) {
  const rec = finished.record;
  const { duration, t0, t1 } = recordSpan(rec);
  const tracks = [{ id: finished.id, samples: rec.samples }];
  if (finished.pair) tracks.push({ id: finished.pair.id, samples: finished.pair.samples });

  // One gesture, one clock: the pair's defender must be timed by how far the *attacker* has
  // travelled, not by its own shorter arc, or the two tracks drift apart as they play.
  const clock = G.path.progress(rec.samples);
  const group = nextGroup(state.play);
  let added = 0;
  let replaced = 0;
  for (const track of tracks) {
    const e = byId(track.id);
    if (!e || track.samples.length < 2) continue;
    const kept = e.waypoints.filter((k) => k[0] < t0 - 1e-9 || k[0] > t1 + 1e-9);
    replaced += e.waypoints.length - kept.length;
    const room = Math.max(2, LIMITS.waypoints - kept.length);
    const share = track.samples.length === clock.length ? clock : null;
    const keys = trackKeys(track.samples, t0, duration, room, share);
    if (keys.length < 2) continue;
    // The first key carries the id of the gesture, so the rail can read the play back out
    // of the keyframes instead of keeping a second list that could drift.
    keys[0] = [keys[0][0], keys[0][1], keys[0][2], group];
    e.waypoints = kept.concat(keys).sort((a, b) => a[0] - b[0]);
    added += keys.length;
  }
  if (!added) {
    flash('Nothing recorded — drag to draw a path');
    renderRail();
    return;
  }
  if (t1 > state.play.duration) state.play.duration = Math.ceil(t1 * 10) / 10;
  const names = tracks.map((t) => label(t.id)).join(' + ');
  flash(
    `Recorded ${names} from ${t0.toFixed(1)}–${t1.toFixed(1)} s` +
      (replaced ? `, replacing ${replaced} keyframe${replaced === 1 ? '' : 's'}` : ''),
  );
  setTime(t0);
}

function endDrag(evt) {
  if (!drag) return;
  // The release can arrive before the frame that would have painted the last move, so take
  // its position and drain the queue before the gesture is judged.
  if (evt && typeof evt.clientX === 'number') pendingMoves.push([evt.clientX, evt.clientY]);
  flushMoves();
  const finished = drag;
  drag = null;
  board.classList.remove('dragging');
  board.classList.remove('recording');
  try {
    board.releasePointerCapture(evt.pointerId);
  } catch {
    /* already released, or a mouse-event fallback with no capture */
  }
  clearPreview();

  if (finished.throw) {
    const drop = ghostDisc;
    ghostDisc = null;
    markThrowTarget(null);
    renderDisc();
    if (finished.moved && drop) endThrow(finished.throw, drop);
    updateStatus();
    return;
  }

  if (finished.record) {
    commitRecord(finished);
    updateStatus();
    return;
  }

  if (finished.id === 'disc') {
    const drop = ghostDisc;
    ghostDisc = null;
    markThrowTarget(null);
    if (finished.moved && drop) placeDiscStart(drop);
    renderDisc();
  }
  updateStatus();
}

/**
 * "On the player" means touching: one player radius plus one disc radius, plus a nudge.
 * `at` is where things are *drawn* at the playhead, because at t > 0 a marker is not where
 * its start point says.
 */
const TOUCH_SLOP = 0.3;

/** Who a drop at `p` would land on, judging positions at the playhead. */
function playerUnder(p, extra = 0) {
  const reach = MARKER.radius * state.scale + MARKER.disc + TOUCH_SLOP + extra;
  const at = drawnPose().at;
  let best = null;
  let bestD = Infinity;
  for (const e of state.play.entities) {
    const pos = at.get(e.id) || e.start;
    const d = Math.hypot(pos[0] - p[0], pos[1] - p[1]);
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  return best && bestD <= reach ? { id: best.id, team: best.team } : null;
}

/** The attacker a loose disc would be placed in the hands of. */
function discStartUnder(p) {
  const near = playerUnder(p);
  return near && near.team === 'O' ? near : null;
}

/** The player a throw let go at `p` would reach — anyone but the thrower. */
function receiverUnder(p) {
  const near = playerUnder(p);
  if (!near) return null;
  return drag && drag.throw && near.id === drag.throw.from ? null : near;
}

/** Ring the player a drop would land on, so the gesture says who it is aimed at. */
function markThrowTarget(id) {
  for (const g of entityLayer.children) {
    g.classList.toggle('is-target', !!id && g.dataset.id === id);
  }
}

/**
 * The browser's own menu would land on top of the field after a right-drag, so it is
 * swallowed over the pitch — in the capture phase, because some engines raise
 * `contextmenu` before the pointer events for the same press.
 */
window.addEventListener(
  'contextmenu',
  (evt) => {
    const t = evt.target;
    if (drag || t === board || (t && t.nodeType === 1 && board.contains(t))) evt.preventDefault();
  },
  true,
);

board.addEventListener('pointerup', (evt) => {
  if (!drag) openDefMenu();
  else endDrag(evt);
});
board.addEventListener('pointercancel', endDrag);
board.addEventListener('lostpointercapture', () => {
  if (drag) endDrag({ pointerId: -1 });
});

function nearestEntity(p, maxDist) {
  let best = null;
  let bestD = Infinity;
  for (const e of state.play.entities) {
    const d = Math.hypot(p[0] - e.start[0], p[1] - e.start[1]);
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  return best && bestD <= maxDist ? best : null;
}

/* -------------------------------------------------------------------- disc */

/**
 * Where the disc starts. A play opens with the disc in somebody's hands, so placing it is
 * choosing who; the list of ownership states begins there and every throw follows from it.
 */
function placeDiscStart(pos) {
  const near = discStartUnder(pos);
  if (!near) {
    flash('The disc has to start in an offensive player\'s hands');
    return;
  }
  const threw = state.play.disc.states.length > 1;
  if (threw) {
    flash(`${label(state.play.disc.states[0][1])} throws first — clear the throws to move the disc`);
    return;
  }
  assignDisc(near.id, pos);
  renderDisc();
}

/**
 * A throw: the disc leaves the thrower's hands at `t0` and is caught at `t1`, so the disc is
 * in the air for the whole box and the receiver is standing still afterwards. The endpoints
 * are written out — the thrower's drawn position at the release, the receiver's at the catch
 * — because a lead pass is to where the receiver *will be*, not to where they are now.
 */
function commitThrow(from, to, t0) {
  let t1 = r2(t0 + THROW_LEN);
  if (t1 > state.play.duration) {
    state.play.duration = Math.min(LIMITS.durationMax, Math.ceil(t1 * 10) / 10);
    t1 = r2(Math.min(t1, state.play.duration));
    if (t1 <= t0) {
      flash('No room left in the play for a throw');
      return;
    }
  }
  const ends = throwEnds(from, to, t0, t1);
  const disc = state.play.disc;
  // The release is a state that names nobody: that is what makes the disc airborne for the
  // box instead of sitting in the thrower's hands until the catch. Anything already owned
  // inside the window is replaced — the throw you just drew wins, and the flash says so.
  const inside = disc.states.filter(([t]) => t > t0 + 1e-9 && t < t1 - 1e-9).length;
  disc.states = disc.states
    .filter(
      ([t, who]) =>
        t <= t0 - 1e-9 ||
        t >= t1 + 1e-9 ||
        // A throw from the very first frame keeps the hands it leaves from, so the play
        // still opens with an owner — released at 0.0 rather than picked up at 0.0.
        (Math.abs(t - t0) < 1e-9 && who === from),
    )
    .concat([[t0, null], [t1, to]])
    .sort((a, b) => a[0] - b[0]);
  disc.flight = disc.flight
    .filter((f) => f[0] < t0 - 1e-9 || f[0] > t1 + 1e-9)
    .concat(ends)
    .sort((a, b) => a[0] - b[0]);
  flash(
    `Throw ${label(from)} → ${label(to)} · ${t0.toFixed(1)}–${t1.toFixed(1)} s` +
      (inside ? `, replacing ${inside} disc state${inside === 1 ? '' : 's'}` : ''),
  );
  renderAll();
  renderRail();
}

/** The two ends of a throw, read off the drawings rather than guessed. */
function throwEnds(from, to, t0, t1) {
  const pose = (t, id) => {
    const drawn = poseAt(state.play, t).entities.find((e) => e.id === id);
    const e = byId(id);
    if (drawn) return [r2(drawn.x), r2(drawn.y)];
    return e ? [r2(e.start[0]), r2(e.start[1])] : [0, 0];
  };
  const a = pose(t0, from);
  const b = pose(t1, to);
  return [
    [r2(t0), a[0], a[1]],
    [r2(t1), b[0], b[1]],
  ];
}

/**
 * Move one end of a throw (or slide the whole box) and write the new span.
 *
 * The times are the animation, so the endpoints are re-derived from the drawings at the new
 * release and catch: pull the far end out and the throw is a longer lead pass to where the
 * receiver will now be, not the same throw slowing down.
 */
function setThrowSpan(th, t0, t1) {
  const disc = state.play.disc;
  const states = disc.states;
  if (!states[th.i0] || !states[th.i1]) return;
  // The release state keeps naming nobody — that is what makes the disc airborne.
  states[th.i0] = [r2(t0), states[th.i0][1]];
  states[th.i1] = [r2(t1), th.to];
  disc.flight = disc.flight
    .filter((f) => f[0] < th.t0 - 1e-9 || f[0] > th.t1 + 1e-9)
    .concat(throwEnds(th.from, th.to, r2(t0), r2(t1)))
    .sort((a, b) => a[0] - b[0]);
  th.t0 = r2(t0);
  th.t1 = r2(t1);
  renderAll();
  renderRail();
}

/** The two ownership states that make up the throw starting at `t0`, and the ones either side. */
function throwLimits(t0, t1, from, to) {
  const states = state.play.disc.states;
  const i0 = states.findIndex(([t, who]) => Math.abs(t - t0) < 1e-6 && (!who || who === from));
  let i1 = -1;
  for (let i = i0 + 1; i0 >= 0 && i < states.length; i += 1) {
    if (Math.abs(states[i][0] - t1) < 1e-6 && states[i][1] === to) {
      i1 = i;
      break;
    }
  }
  // A state's time is its identity, and the file dedupes equal times — so an edge may not
  // land *on* a neighbouring state, or the catch and the next release would collapse into
  // one and a throw would disappear on save. Keep a notch of air between them.
  const lo = i0 > 0 ? states[i0 - 1][0] + STATE_GAP : 0;
  const hi = i1 >= 0 && i1 < states.length - 1 ? states[i1 + 1][0] - STATE_GAP : state.play.duration;
  return { i0, i1, lo, hi };
}

/** Where a pointer sits on the timeline, in seconds. */
function timeAtClientX(clientX) {
  const lane = railRows.querySelector('.track-lane');
  if (!lane) return 0;
  const box = lane.getBoundingClientRect();
  const scale = Math.max(0.1, state.play.duration);
  const frac = Math.min(1, Math.max(0, (clientX - box.left) / (box.width || 1)));
  return frac * scale;
}

/** Release the throw being drawn: only a player can catch it. */
function endThrow(th, drop) {
  const near = playerUnder(drop);
  if (!near) {
    flash('A throw has to reach another player');
    return;
  }
  if (near.id === th.from) {
    flash(`${label(th.from)} cannot throw to themself`);
    return;
  }
  commitThrow(th.from, near.id, th.t0);
}

/** Turn a player so `from` is away from their rim, so the disc snaps to that side. */
function faceToward(e, from) {
  const dx = from[0] - e.start[0];
  const dy = from[1] - e.start[1];
  if (Math.hypot(dx, dy) < 1e-6) return; // dropped on the centre: keep the facing
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
  e.facing = Math.round(deg * 10) / 10;
}

function assignDisc(id, from) {
  const e = byId(id);
  if (e && from) faceToward(e, from);
  state.play.disc.states = [[0, id]];
  state.play.disc.flight = [];
  flash(`Disc → ${label(id)}`);
}

/* ------------------------------------------------------------------ edits */



/* ------------------------------------------------------------- keyboard */

function arrowDelta(key, rotated) {
  const up = rotated ? [-1, 0] : [0, -1];
  const down = rotated ? [1, 0] : [0, 1];
  const left = rotated ? [0, 1] : [-1, 0];
  const right = rotated ? [0, -1] : [1, 0];
  return { ArrowUp: up, ArrowDown: down, ArrowLeft: left, ArrowRight: right }[key] || null;
}

document.addEventListener('keydown', (evt) => {
  const t = evt.target;
  if (t instanceof HTMLElement && /^(input|select|textarea|button)$/i.test(t.tagName)) return;
  if (evt.key === 'Escape') {
    // The menu is the innermost thing on screen, so it gets the key first: one Escape
    // closes the menu, the next drops the selection.
    if (!defMenu.hidden) {
      closeDefMenu();
      return;
    }
    if (document.activeElement instanceof SVGElement) document.activeElement.blur();
    setSelected(null);
    return;
  }
  if (!state.selected) return;
  const d = arrowDelta(evt.key, ROTATE);
  if (!d) return;
  evt.preventDefault();
  const step = evt.shiftKey ? 1 : 0.25;
  nudge(state.selected, d[0] * step, d[1] * step);
});

function nudge(id, dx, dy) {
  if (state.mode === 'build') {
    flash('Switch to Setup play to nudge players');
    return;
  }
  if (id === 'disc') {
    // A nudge is a placement with no drop, so there is nothing to say who the disc starts
    // with. Point at the answer instead of guessing it.
    flash('Drag the disc onto an offensive player to move it');
    return;
  }
  const e = byId(id);
  if (!e) return;
  shiftPlayer(e, [e.start[0] + dx, e.start[1] + dy]);
  const g = entityLayer.querySelector(`[data-id="${cssId(e.id)}"]`);
  if (g) applyEntityTransform(g, e);
  if (holderId() === e.id) renderDisc();
  updateStatus();
}

/* ------------------------------------------------------------------ wiring */

entityLayer.addEventListener('focusin', (evt) => {
  const g = evt.target.closest('[data-id]');
  if (g) setSelected(g.getAttribute('data-id'));
});
entityLayer.addEventListener('keydown', (evt) => {
  if (evt.key === 'Enter' || evt.key === ' ') {
    const g = evt.target.closest('[data-id]');
    if (g) setSelected(g.getAttribute('data-id'));
  }
});

sizeRange.addEventListener('input', () => {
  const v = Number(sizeRange.value);
  state.scale = Number.isFinite(v) ? Math.min(SCALE_MAX, Math.max(SCALE_MIN, v)) : SCALE_DEFAULT;
  sizeValue.textContent = `${state.scale.toFixed(1)}\u00d7`;
  renderEntities();
});
playBtn.addEventListener('click', () => {
  if (state.playing) stopPlaying();
  else startPlaying();
});

scrub.addEventListener('input', () => {
  // Read first: stopping re-syncs the controls, which writes the *old* time back into
  // the slider the user is holding.
  const t = Number(scrub.value);
  stopPlaying();
  setTime(t);
});

zoomSwitch.addEventListener('click', (evt) => {
  const seg = evt.target.closest('[data-zoom]');
  if (!seg) return;
  const want = seg.dataset.zoom === 'goal';
  if (want === state.zoomGoal) return;
  state.zoomGoal = want;
  // The field first: the rail measures the pitch to decide its own width, so it has to be
  // looking at the box the new crop produced, not the old one.
  renderField();
  syncControls();
  // The marker size did not change, but the pitch did — everything else is unaffected.
  coordChip.textContent = '';
});
// Zoom is the only mode whose viewBox depends on the window, so it needs a re-measure.
window.addEventListener('resize', () => {
  if (state.zoomGoal) renderField();
  // The playhead and the second-grid are measured in pixels, so a resize invalidates them
  // even though not a single byte of the play changed.
  renderRail();
});
/**
 * A throw's box is the throw's duration, so the box is where you change it: grab an end and
 * pull. The ends are the release and the catch, and both are clamped by the disc states
 * either side, so a throw can never be stretched through its neighbours.
 */
const snapTime = (v) => Math.round(v * (1 / THROW_STEP)) * THROW_STEP;
let stretchEnded = false;

railRows.addEventListener('pointerdown', (evt) => {
  const bar = evt.target.closest('.bar.is-throw');
  if (!bar || evt.button > 0) return;
  const t0 = Number(bar.dataset.t0);
  const t1 = Number(bar.dataset.t1);
  const th = G.format.throwsIn(state.play)[Number(bar.dataset.throw)];
  const limits = throwLimits(t0, t1, th.from, th.to);
  if (!th || limits.i0 < 0 || limits.i1 < 0) return;
  const box = bar.getBoundingClientRect();
  const edge =
    evt.clientX - box.left <= BAR_EDGE_PX ? 'start' : box.right - evt.clientX <= BAR_EDGE_PX ? 'end' : 'whole';
  stretch = {
    i0: limits.i0,
    i1: limits.i1,
    t0,
    t1,
    from: th.from,
    to: th.to,
    edge,
    lo: limits.lo,
    hi: limits.hi,
    anchor: snapTime(timeAtClientX(evt.clientX)),
    span: t1 - t0,
    moved: false,
  };
});

window.addEventListener('pointermove', (evt) => {
  if (!stretch) return;
  const at = snapTime(timeAtClientX(evt.clientX));
  const s0 = stretch;
  let t0 = s0.t0;
  let t1 = s0.t1;
  if (s0.edge === 'start') {
    t0 = Math.min(Math.max(at, s0.lo), s0.t1 - THROW_MIN);
  } else if (s0.edge === 'end') {
    t1 = Math.max(Math.min(at, s0.hi), s0.t0 + THROW_MIN);
  } else {
    const shift = Math.min(Math.max(at - s0.anchor, s0.lo - s0.t0), s0.hi - s0.t1);
    t0 = s0.t0 + shift;
    t1 = t0 + s0.span;
  }
  if (Math.abs(t0 - s0.t0) < 1e-9 && Math.abs(t1 - s0.t1) < 1e-9) return;
  stretch.moved = true;
  setThrowSpan(stretch, t0, t1);
  evt.preventDefault();
});

window.addEventListener('pointerup', () => {
  if (!stretch) return;
  const done = stretch;
  stretch = null;
  stretchEnded = done.moved;
  if (!done.moved) return;
  renderRail();
  flash(`Throw ${label(done.from)} → ${label(done.to)} · ${done.t0.toFixed(1)}–${done.t1.toFixed(1)} s`);
});

railRows.addEventListener('click', (evt) => {
  if (stretchEnded) {
    stretchEnded = false;
    return;
  }
  const bar = evt.target.closest('.bar');
  if (bar) {
    jumpTo(Number(bar.dataset.group), bar.dataset.id);
    return;
  }
  // Clicking anywhere else on a lane is a scrub: a timeline that looks like a timeline
  // should be one. The row you clicked also becomes the selection, so the field follows.
  const lane = evt.target.closest('.track-lane');
  if (!lane) return;
  const row = lane.closest('.track-row');
  const box = lane.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (evt.clientX - box.left) / (box.width || 1)));
  stopPlaying();
  setTime(r2(frac * state.play.duration));
  if (row) setSelected(row.dataset.id === 'disc' ? null : row.dataset.id);
});

modeSwitch.addEventListener('click', (evt) => {
  const seg = evt.target.closest('[data-mode]');
  if (!seg) return;
  const want = seg.dataset.mode === 'build' ? 'build' : 'place';
  if (want === state.mode) return;
  state.mode = want;
  stopPlaying();
  if (want === 'build') {
    flash(`Building: right-drag a player to record from ${state.time.toFixed(1)} s`);
  } else {
    // Leaving build mode rewinds: setup is a t = 0 act, so the pose you are about to drag is
    // the pose the play starts from.
    setTime(0);
    flash('Placing: drag to position players at 0.0 s');
  }
  syncControls();
  updateStatus();
});

orbitGroup.addEventListener('click', (evt) => {
  const btn = evt.target.closest('[data-orbit]');
  if (!btn) return;
  state.orbit = btn.dataset.orbit;
  syncControls();
});

resetBtn.addEventListener('click', () => {
  stopPlaying();
  state.play = createPlay('Untitled play');
  state.selected = null;
  state.time = 0;
  state.mode = 'place';
  clearPreview();
  renderAll();
});

// Keep the whole page from rubber-banding on iOS while dragging on the field.
document.addEventListener(
  'touchmove',
  (evt) => {
    if (drag && evt.cancelable) evt.preventDefault();
  },
  { passive: false },
);

renderAll();

// The app is live, so retire the boot notice (see index.html).
const boot = document.getElementById('boot');
if (boot) boot.hidden = true;

function cssId(id) {
  return String(id).replace(/["\\]/g, '\\$&');
}

  G.app = Object.freeze({ state, renderAll });
})(globalThis);
