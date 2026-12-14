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
  const { LIMITS, createPlay } = G.format;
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

const board = document.getElementById('board');
const scene = document.getElementById('scene');
const fieldLayer = document.getElementById('fieldLayer');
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
const resetBtn = document.getElementById('resetBtn');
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
};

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
  for (const e of state.play.entities) {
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
    applyEntityTransform(g, e);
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
  const [x, y] = discPosition();
  g.setAttribute('transform', `translate(${r2(x)} ${r2(y)})`);
  g.classList.toggle('is-held', !!holderId());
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
  // The label is the action: what the click gets you. The tooltip says what is on screen.
  zoomGoalBtn.textContent = state.zoomGoal ? 'Zoom full' : 'Zoom on goal';
  zoomGoalBtn.title = state.zoomGoal ? 'Showing the goal area' : 'Showing the whole field';
  zoomGoalBtn.dataset.mode = state.zoomGoal ? 'goal' : 'full';
  for (const btn of orbitButtons) {
    btn.setAttribute('aria-pressed', String(btn.dataset.orbit === state.orbit));
  }
}

/** The point defenders are placed between their attacker and. */
function orbitTarget() {
  const l = layout();
  if (state.orbit === 'brick') return l.brick;
  if (state.orbit === 'reverseBrick') return l.reverseBrick;
  return discPosition();
}

/** The defender marking `e`, judged at the moment the gesture starts. */
function nearestDefender(e) {
  let best = null;
  let bestD = Infinity;
  for (const d of state.play.entities) {
    if (d.team !== 'D') continue;
    const dist = Math.hypot(d.start[0] - e.start[0], d.start[1] - e.start[1]);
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
function placeOrbiter(o, pair) {
  const d = byId(pair.id);
  if (!d) return;
  const floor = 2 * MARKER.radius * state.scale; // two markers exactly touching
  const gap = Math.hypot(pair.offset[0], pair.offset[1]);
  const between = betweenPoint(o.start, orbitTarget(), gap, floor);
  const pos = between || [o.start[0] + pair.offset[0], o.start[1] + pair.offset[1]];
  const [x, y] = clampToField(layout(), pos, LIMITS.margin);
  d.start = [r2(x), r2(y)];
  faceToward(d, o.start);
  const g = entityLayer.querySelector(`[data-id="${cssId(d.id)}"]`);
  if (g) applyEntityTransform(g, d);
  if (holderId() === d.id) renderDisc();
}

function updateStatus() {
  const sel = state.selected;
  if (!sel) {
    statusLine.textContent =
      `Drag a player to move them. Hold ${PAIR_KEY} and drag an attacker to bring its defender along.`;
  } else if (sel === 'disc') {
    const [x, y] = discPosition();
    statusLine.textContent = holderId()
      ? `Disc held by ${label(holderId())} · drag it off to place it on the ground`
      : `Loose disc at ${fmt(x)}, ${fmt(y)} · drop it on a player to hand it over`;
  } else {
    const e = byId(sel);
    statusLine.textContent = e ? `${TEAM[e.team].name} ${e.label} · ${fmt(e.start[0])}, ${fmt(e.start[1])}` : '';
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

const label = (id) => {
  const e = byId(id);
  return e ? `${e.team}${e.label}` : id;
};
const fmt = (v) => r2(v).toFixed(1);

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
  let best = null;
  let bestD = Infinity;
  for (const e of state.play.entities) {
    const d = Math.hypot(p[0] - e.start[0], p[1] - e.start[1]);
    if (d <= radius + slopYd && d < bestD) {
      bestD = d;
      best = e.id;
    }
  }
  const [dx, dy] = discPosition();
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

/** The same point conversion, from raw client coordinates, for either event family. */
function pressAt(clientX, clientY, slopYd, pairUp) {
  const p = toField({ clientX, clientY });
  if (!p) return false;
  const id = pickAt(p, slopYd);
  if (!id) {
    setSelected(null);
    return false;
  }
  const cur = id === 'disc' ? discPosition() : byId(id).start;
  drag = { id, dx: cur[0] - p[0], dy: cur[1] - p[1], moved: false, from: [...cur] };
  // Option carries the defender that marks this attacker along for the ride.
  if (pairUp && id !== 'disc') {
    const e = byId(id);
    const mate = e && e.team === 'O' ? nearestDefender(e) : null;
    if (mate) {
      drag.pair = {
        id: mate.id,
        offset: [r2(mate.start[0] - e.start[0]), r2(mate.start[1] - e.start[1])],
      };
    }
  }
  lastMove.x = NaN;
  lastMove.y = NaN;
  setSelected(id);
  board.classList.add('dragging');
  return true;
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

  if (drag.id === 'disc') {
    setDiscLoose(target);
    renderDisc();
    coordChip.textContent = `${fmt(target[0])}, ${fmt(target[1])}`;
  } else {
    const e = byId(drag.id);
    if (!e) return false;
    e.start = [r2(target[0]), r2(target[1])];
    const g = entityLayer.querySelector(`[data-id="${cssId(e.id)}"]`);
    if (g) applyEntityTransform(g, e);
    if (drag.pair) placeOrbiter(e, drag.pair);
    if (holderId() === e.id) renderDisc();
    coordChip.textContent = `${fmt(e.start[0])}, ${fmt(e.start[1])}`;
  }
  return true;
}

board.addEventListener('pointerdown', (evt) => {
  // A mouse is always "primary"; only extra fingers are filtered out here.
  if (evt.pointerType !== 'mouse' && !evt.isPrimary) return;
  if (evt.button !== 0 && !isMoveGesture(evt)) return;
  const slop = evt.pointerType === 'mouse' ? 0 : HIT_SLOP_PX / pxPerYard;
  if (!pressAt(evt.clientX, evt.clientY, slop, evt.altKey)) return;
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
  if (pressAt(evt.clientX, evt.clientY, 0, evt.altKey)) evt.preventDefault();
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

function endDrag(evt) {
  if (!drag) return;
  const finished = drag;
  drag = null;
  board.classList.remove('dragging');
  try {
    board.releasePointerCapture(evt.pointerId);
  } catch {
    /* already released, or a mouse-event fallback with no capture */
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
  if (id === 'disc') {
    setDiscLoose([discPosition()[0] + dx, discPosition()[1] + dy]);
    renderDisc();
    updateStatus();
    return;
  }
  const e = byId(id);
  if (!e) return;
  const p = clampToField(layout(), [e.start[0] + dx, e.start[1] + dy], LIMITS.margin);
  e.start = [r2(p[0]), r2(p[1])];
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
zoomGoalBtn.addEventListener('click', () => {
  state.zoomGoal = !state.zoomGoal;
  syncControls();
  renderField();
  // The marker size did not change, but the pitch did — everything else is unaffected.
  coordChip.textContent = '';
});
// Zoom is the only mode whose viewBox depends on the window, so it needs a re-measure.
window.addEventListener('resize', () => {
  if (state.zoomGoal) renderField();
});
orbitGroup.addEventListener('click', (evt) => {
  const btn = evt.target.closest('[data-orbit]');
  if (!btn) return;
  state.orbit = btn.dataset.orbit;
  syncControls();
});

resetBtn.addEventListener('click', () => {
  state.play = createPlay('Untitled play');
  state.selected = null;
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
