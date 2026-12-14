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

/** Slider bounds for player size, and the default: one notch up from the smallest. */
const SCALE_MIN = 0.6;
const SCALE_MAX = 2;
const SCALE_STEP = 0.1;
const SCALE_DEFAULT = SCALE_MIN + SCALE_STEP;
const zoomGoalBtn = document.getElementById('zoomGoalBtn');
const playBtn = document.getElementById('playBtn');
const scrub = document.getElementById('scrub');
const timeLabel = document.getElementById('timeLabel');
const resetBtn = document.getElementById('resetBtn');
const buildBtn = document.getElementById('buildBtn');
const railRows = document.getElementById('railRows');
const railHead = document.getElementById('railHead');
const railEnd = document.getElementById('railEnd');
const orbitGroup = document.getElementById('orbitGroup');
const orbitButtons = Array.from(orbitGroup.querySelectorAll('[data-orbit]'));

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
  /** Zoom the pitch to half the viewport width, goal edge pinned to the bottom. View-only. */
  zoomGoal: false,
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

/** @type {{id: string, dx: number, dy: number, moved: boolean, from: number[]} | null} */
let drag = null;
const lastMove = { x: NaN, y: NaN };

const layout = () => layoutForField(state.play.field);
const byId = (id) => state.play.entities.find((e) => e.id === id) || null;
const holderId = () => (state.play.disc.states.length ? state.play.disc.states[0][1] : null);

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
  g.setAttribute('transform', `translate(${r2(drawn.disc[0])} ${r2(drawn.disc[1])})`);
  g.classList.toggle('is-held', !!drawn.holder);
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
  scrub.max = String(state.play.duration);
  scrub.value = String(state.time);
  timeLabel.textContent = `${state.time.toFixed(1)} / ${state.play.duration.toFixed(1)} s`;
  // The button is an icon, so the words live in the label, not in the box: a glyph cannot be
  // read by a screen reader, and "Play" is also the tooltip the pointer gets.
  const playWord = state.playing ? 'Pause' : 'Play';
  playBtn.setAttribute('aria-label', playWord);
  playBtn.title = playWord;
  playBtn.setAttribute('aria-pressed', String(state.playing));
  // The label is the action: what the click gets you. The tooltip says what is on screen.
  zoomGoalBtn.textContent = state.zoomGoal ? 'Zoom full' : 'Zoom on goal';
  zoomGoalBtn.title = state.zoomGoal ? 'Showing the goal area' : 'Showing the whole field';
  zoomGoalBtn.dataset.mode = state.zoomGoal ? 'goal' : 'full';
  for (const btn of orbitButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.orbit === state.orbit));
  }
  // Building is a mode, so the button names the action that leaves it, not the mode itself.
  const building = state.mode === 'build';
  buildBtn.textContent = building ? 'Stop building' : 'Start building';
  buildBtn.setAttribute('aria-pressed', String(building));
  buildBtn.title = building
    ? 'Recording: right-drag a player to add keyframes'
    : 'Freeze the set, then draw moves with a right-drag';
  board.classList.toggle('is-building', building);
  orbitGroup.dataset.idle = String(!building);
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
}

function barFor(spec, scale) {
  const meta = laneMeta(spec.id);
  const bar = document.createElement(spec.provisional ? 'span' : 'button');
  bar.className = spec.provisional ? 'bar is-provisional' : 'bar';
  if (!spec.provisional) {
    bar.type = 'button';
    bar.dataset.group = String(spec.group);
    bar.dataset.id = spec.id;
    bar.title = `${meta.name} · ${spec.t0.toFixed(1)}–${spec.t1.toFixed(1)} s — click to jump here`;
    bar.setAttribute(
      'aria-label',
      `${meta.name}, animation from ${spec.t0.toFixed(1)} to ${spec.t1.toFixed(1)} seconds`,
    );
  }
  bar.dataset.t0 = String(spec.t0);
  bar.dataset.t1 = String(spec.t1);
  bar.style.left = `${(spec.t0 / scale) * 100}%`;
  bar.style.width = `${Math.max(0, (spec.t1 - spec.t0) / scale) * 100}%`;
  return bar;
}

function renderRail() {
  const ids = rowIds();
  if (railRows.dataset.rows !== ids.join(',')) buildRailRows();
  sizeRail();

  const groups = trackGroups(state.play);
  // A recording that runs past the end of the play extends the play; the scale grows with it
  // so the bar you are drawing stays on screen instead of pinning to the right edge.
  const live = drag && drag.record ? recordSpan(drag.record) : null;
  const scale = Math.max(0.1, state.play.duration, live ? live.t1 : 0);
  railEnd.textContent = `${scale.toFixed(1)} s`;

  const bars = [];
  for (const g of groups) for (const run of g.runs) bars.push({ g, run });
  const stamp =
    `${scale}|` + bars.map((b) => `${b.g.group}:${b.run.id}:${b.run.t0}:${b.run.t1}`).join('|');

  if (railRows.dataset.bars !== stamp) {
    for (const lane of railRows.querySelectorAll('.track-lane')) lane.textContent = '';
    for (const { g, run } of bars) {
      const row = railRows.querySelector(`.track-row[data-id="${run.id}"]`);
      if (!row) continue;
      row.querySelector('.track-lane').appendChild(barFor({ group: g.group, id: run.id, t0: run.t0, t1: run.t1 }, scale));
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
 */
function orbiterAt(oPos, pair) {
  const floor = 2 * MARKER.radius * state.scale; // two markers exactly touching
  const gap = Math.hypot(pair.offset[0], pair.offset[1]);
  const between = betweenPoint(oPos, orbitTarget(), gap, floor);
  const pos = between || [oPos[0] + pair.offset[0], oPos[1] + pair.offset[1]];
  return clampToField(layout(), pos, LIMITS.margin);
}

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
        ? `Right-drag a player to record a move from ${state.time.toFixed(1)} s. Hold ${PAIR_KEY} and right-drag an attacker to bring its defender along.`
        : 'Drag a player to place them, or the disc to hand it off.';
  } else if (sel === 'disc') {
    const [x, y] = drawn.disc;
    statusLine.textContent = drawn.holder
      ? `Disc held by ${label(drawn.holder)} · drag it off to place it on the ground`
      : `Loose disc at ${fmt(x)}, ${fmt(y)} · drop it on a player to hand it over`;
  } else {
    const e = byId(sel);
    const p = drawn.at.get(sel) || (e && e.start) || [0, 0];
    const keys = e && e.waypoints.length ? ` · ${e.waypoints.length} keyframes` : '';
    statusLine.textContent = e
      ? `${TEAM[e.team].name} ${e.label} · ${fmt(p[0])}, ${fmt(p[1])}${keys}`
      : '';
  }
  coordChip.textContent = '';
}

function flash(msg) {
  coordChip.textContent = msg;
  window.clearTimeout(flash.t);
  flash.t = window.setTimeout(() => {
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
      flash('Recorded throws come next — right-drag a player for now');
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
      };
    }
    lastMove.x = NaN;
    lastMove.y = NaN;
    board.classList.add('recording');
    return true;
  }

  // Place mode. The right button is inert here on purpose: the set is frozen, and
  // freezing it is the whole point of the left button still working.
  if (move) return false;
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
    e.waypoints = e.waypoints.map((k) => [k[0], r2(k[1] + dx), r2(k[2] + dy)]);
  }
  return e.start;
}

/**
 * The one movement path. Pointer events and mouse events both land here; the second copy
 * of the same coordinates is dropped, so an engine that sends both does not work twice.
 */
function moveTo(clientX, clientY) {
  if (!drag) return false;
  if (clientX === lastMove.x && clientY === lastMove.y) return false;
  lastMove.x = clientX;
  lastMove.y = clientY;
  const p = toField({ clientX, clientY });
  if (!p) return false;
  const target = clampToField(layout(), [p[0] + drag.dx, p[1] + drag.dy], LIMITS.margin);
  drag.moved = true;

  if (drag.record) {
    // Recording never touches the model: the start points stay where they start, and the
    // draw is only a buffer until the release. What you see move is the preview.
    const e = byId(drag.id);
    if (!e) return false;
    const g = entityLayer.querySelector(`[data-id="${cssId(e.id)}"]`);
    if (g) applyEntityTransform(g, { start: target, facing: e.facing });
    drag.record.samples.push(target);
    if (drag.pair) {
      const mate = byId(drag.pair.id);
      if (mate) {
        const mp = orbiterAt(target, drag.pair);
        drag.pair.samples.push(mp);
        const mg = entityLayer.querySelector(`[data-id="${cssId(mate.id)}"]`);
        if (mg) applyEntityTransform(mg, { start: mp, facing: mate.facing });
        drawPreview(drag.pair.id, drag.pair.samples);
      }
    }
    if (drag.record.t0 === 0 && holderId() === e.id) renderDisc();
    drawPreview(e.id, drag.record.samples);
    // The track grows while you draw it: same numbers as the release will commit.
    renderRail();
    coordChip.textContent = `${fmt(target[0])}, ${fmt(target[1])}`;
    return true;
  }

  if (drag.id === 'disc') {
    setDiscLoose(target);
    renderDisc();
    coordChip.textContent = `${fmt(target[0])}, ${fmt(target[1])}`;
  } else {
    const e = byId(drag.id);
    if (!e) return false;
    const pos = shiftPlayer(e, target);
    const g = entityLayer.querySelector(`[data-id="${cssId(e.id)}"]`);
    if (g) applyEntityTransform(g, e);
    if (holderId() === e.id) renderDisc();
    coordChip.textContent = `${fmt(pos[0])}, ${fmt(pos[1])}`;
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
  if (moveTo(evt.clientX, evt.clientY)) evt.preventDefault();
});

// Some engines are stingy with pointermove while a non-primary button is held: the mouse
// events still arrive, so they get a second chance. Duplicates are dropped by `lastMove`.
board.addEventListener('mousedown', (evt) => {
  if (drag) return; // the pointer event already started this drag
  if (evt.button !== 0 && !isMoveGesture(evt)) return;
  if (pressAt(evt.clientX, evt.clientY, 0, isMoveGesture(evt), evt.altKey)) evt.preventDefault();
});

window.addEventListener('mousemove', (evt) => {
  if (drag) moveTo(evt.clientX, evt.clientY);
});

window.addEventListener('mouseup', () => {
  if (drag) endDrag({ pointerId: -1 });
});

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

  const group = nextGroup(state.play);
  let added = 0;
  let replaced = 0;
  for (const track of tracks) {
    const e = byId(track.id);
    if (!e || track.samples.length < 2) continue;
    const kept = e.waypoints.filter((k) => k[0] < t0 - 1e-9 || k[0] > t1 + 1e-9);
    replaced += e.waypoints.length - kept.length;
    const room = Math.max(2, LIMITS.waypoints - kept.length);
    const keys = trackKeys(track.samples, t0, duration, room);
    if (keys.length < 2) continue;
    // The first key carries the id of the gesture, so the rail can read the play back out
    // of the keyframes instead of keeping a second list that could drift.
    keys[0] = [keys[0][0], keys[0][1], keys[0][2], group];
    e.waypoints = kept.concat(keys).sort((a, b) => a[0] - b[0]);
    added += keys.length;
  }
  if (!added) {
    flash('Nothing recorded — drag to draw a path');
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

  if (finished.record) {
    commitRecord(finished);
    updateStatus();
    return;
  }

  if (finished.id === 'disc' && finished.moved) {
    const drop = discPosition();
    // "On the player" means touching: one player radius plus one disc radius, plus a nudge.
    const near = nearestEntity(drop, MARKER.radius * state.scale + MARKER.disc + 0.3);
    if (near) {
      assignDisc(near.id, drop);
      renderDisc();
    }
  }
  updateStatus();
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

board.addEventListener('pointerup', endDrag);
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

function setDiscLoose(pos) {
  const p = [r2(pos[0]), r2(pos[1])];
  const owner = holderId();
  state.play.disc.states = [[0, null]];
  state.play.disc.flight = [[0, p[0], p[1]]];
  if (owner) flash(`Disc released from ${label(owner)}`);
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
    flash('Stop building to nudge players');
    return;
  }
  if (id === 'disc') {
    setDiscLoose([discPosition()[0] + dx, discPosition()[1] + dy]);
    renderDisc();
    updateStatus();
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

zoomGoalBtn.addEventListener('click', () => {
  state.zoomGoal = !state.zoomGoal;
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
railRows.addEventListener('click', (evt) => {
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

buildBtn.addEventListener('click', () => {
  if (state.mode === 'build') {
    state.mode = 'place';
    stopPlaying();
    setTime(0);
    flash('Placing: drag to position players at 0.0 s');
  } else {
    state.mode = 'build';
    stopPlaying();
    flash(`Building: right-drag a player to record from ${state.time.toFixed(1)} s`);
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
