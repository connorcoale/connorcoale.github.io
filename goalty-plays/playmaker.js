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
  const { LIMITS, createPlay, nextGroup } = G.format;
  const { trackKeys } = G.path;
  const {
    MARKER,
    TEAM,
    discMarkup,
    entityMarkup,
    fieldMarkup,
    goalViewBox,
    clearViewBox,
    midViewBox,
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
const gifPanel = document.getElementById('gifPanel');
const gifNameInput = document.getElementById('gifNameInput');
const gifOverlayCheck = document.getElementById('gifOverlayCheck');
const gifExportBtn = document.getElementById('gifExportBtn');
const gifPrePadInput = document.getElementById('gifPrePadInput');
const gifPostPadInput = document.getElementById('gifPostPadInput');
const nameOverlay = document.getElementById('nameOverlay');
const hoverNotice = document.getElementById('hoverNotice');
const hoverNotify = document.getElementById('hoverNotify');
const mobileGuard = document.getElementById('mobileGuard');
const tinyGuard = document.getElementById('tinyGuard');

/** Slider bounds for player size, and the default. */
const SCALE_MIN = 0.3;
const SCALE_MAX = 1;
const SCALE_DEFAULT = 0.7;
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
const rail = document.getElementById('rail');
const durationInput = document.getElementById('durationInput');
const orbitGroup = document.getElementById('orbitGroup');
const orbitButtons = Array.from(orbitGroup.querySelectorAll('[data-orbit]'));
const defMenu = document.getElementById('defMenu');
const defMenuTitle = document.getElementById('defMenuTitle');
const orbitItem = document.getElementById('orbitItem');
const orbitSubmenu = document.getElementById('orbitSubmenu');
const barMenu = document.getElementById('barMenu');
const barMenuTitle = document.getElementById('barMenuTitle');
const barDelete = document.getElementById('barDelete');
const resetMenu = document.getElementById('resetMenu');
const resetYes = document.getElementById('resetYes');
const resetNo = document.getElementById('resetNo');
const helpBtn = document.getElementById('helpBtn');
const helpPop = document.getElementById('helpPop');
const helpClose = document.getElementById('helpClose');
const snapSwitch = document.getElementById('snapSwitch');
const snapSegs = Array.from(snapSwitch.querySelectorAll('[data-snap]'));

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

/** Padding around the field inside every viewBox (kept in step with scene.js). */
const FIELD_MARGIN = 0.8;

/** Setup-mode warning above a player whose start, if moved, deletes their animation. */
const HOVER_NOTICE_TEXT = 'Moving this start position deletes later animations';
const WARN_H = 0.42; // half-height of the on-field warning triangle, in field units
const WARN_W = 0.46; // half-width
const WARN_GAP = 0.24; // gap between the marker and the triangle

/** What this machine calls the modifier that pairs an attacker with its defender. */
const PAIR_KEY = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Option' : 'Alt';

const state = {
  play: createPlay(),
  selected: null,
  /** Player marker scale, a view-only control (never serialized). */
  scale: SCALE_DEFAULT,
  /**
   * Which end the pitch is zoomed to, or 'full' for the whole field. View-only.
   * `goal` pins the goal edge to the bottom and crops the clear end; `clear` does the
   * mirror image, pinning the clearing edge to the top and cropping the goal end; `mid`
   * centers the same crop on the halfway line. Goal is on by default: a set is designed
   * around the goal, so that is what you want filling the screen when the file opens.
   * A narrow window simply shows everything it can.
   */
  zoom: 'goal',
  /** Which point a defender is orbited around, for the Option-drag gesture. Not serialized. */
  orbit: ORBIT_TARGETS[0],
  /** Where the playhead lands after a recorded move: 'start' (t0) or 'end' (t1). View-only. */
  snapTo: 'end',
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

/** Default throw speed, and the yard/metre bridge the geometry is stored in. */
const THROW_SPEED_MPS = 12;
const METERS_PER_YARD = 0.9144;
/** A caught disc meets the receiver's rim this far from their centre (default view). */
const RIM_REACH = MARKER.radius * SCALE_DEFAULT + MARKER.disc;
const THROW_MIN = 0.2; // seconds; shorter than a blink and the flight is not a flight
const THROW_STEP = 0.05; // seconds per notch of a stretch drag
const STATE_GAP = 0.05; // seconds of air an edge keeps from a neighbouring disc state
/** Seconds of air a moved player gesture keeps from the neighbouring gesture on its track. */
const KEY_GAP = 0.05;
/** Smallest span a player gesture can be condensed to, before its own keys demand more. */
const SPAN_MIN = 0.1;

/** Half of the timeline bar that counts as an edge when you go to stretch it. */
const BAR_EDGE_PX = 8;

/** The editor's bounds for a play's duration, in seconds. */
const DURATION_MIN = 0.5;
const DURATION_MAX = LIMITS.durationMax;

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
/** Entity the pointer is over (for the setup-mode "deletes animations" warning). */
let hoverId = null;

const layout = () => layoutForField(state.play.field);
const byId = (id) => state.play.entities.find((e) => e.id === id) || null;
const holderId = () => (state.play.disc.states.length ? state.play.disc.states[0][1] : null);

/* ------------------------------------------------------------- model cache */
/**
 * Everything derived from `state.play` (the pose index, track groups, throws, catches) is
 * pure, so it is cached per revision. The play object is mutated in many small places;
 * every one of them must go through `edit()` (or `bump()`) so the cache is dropped the
 * moment the model changes. The per-frame `poseAt` then stays a binary search over
 * pre-sorted stops, not a re-sort of the whole timeline.
 */
let modelRev = 0;
let cachedRev = -1;
let cachedIndex = null;
let cachedGroups = null;
let cachedThrows = null;
let cachedCaught = null;

/** Invalidate everything derived from `state.play` after an in-place mutation. */
function bump() {
  modelRev += 1;
}

/** Run an in-place mutation of `state.play`, then invalidate the derived caches. */
function edit(fn) {
  const out = fn(state.play);
  bump();
  return out;
}

/** Rebuild the derived caches when the model has moved on. */
function ensureModel() {
  if (cachedRev === modelRev) return;
  cachedIndex = G.format.makePoseIndex(state.play);
  cachedGroups = G.format.trackGroups(state.play);
  cachedThrows = G.format.throwsIn(state.play);
  cachedCaught = G.format.caughtAt(state.play);
  cachedRev = modelRev;
}

/** `poseAt`, but reusing the cached pose index for `state.play` (the per-frame hot path). */
const poseAt = (play, t) =>
  play === state.play
    ? G.format.poseAt(play, t, (ensureModel(), cachedIndex))
    : G.format.poseAt(play, t);

const trackGroups = (play) =>
  play === state.play ? (ensureModel(), cachedGroups) : G.format.trackGroups(play);

const caughtAt = (play) =>
  play === state.play ? (ensureModel(), cachedCaught) : G.format.caughtAt(play);

const throwsIn = (play) =>
  play === state.play ? (ensureModel(), cachedThrows) : G.format.throwsIn(play);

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
  const zoomed = state.zoom !== 'full';
  board.classList.toggle('is-zoomed', zoomed);
  const vb =
    state.zoom === 'goal'
      ? goalViewBox(l, board.clientWidth, board.clientHeight)
      : state.zoom === 'clear'
        ? clearViewBox(l, board.clientWidth, board.clientHeight)
        : state.zoom === 'mid'
          ? midViewBox(l, board.clientWidth, board.clientHeight)
          : viewBoxFor(l, ROTATE);
  board.setAttribute(
    'preserveAspectRatio',
    state.zoom === 'goal'
      ? 'xMinYMax meet'
      : state.zoom === 'clear'
        ? 'xMinYMin meet'
        : state.zoom === 'mid'
          ? 'xMidYMid meet'
          : 'xMinYMid meet',
  );
  board.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.width} ${vb.height}`);
  pxPerYard = (board.clientWidth || board.getBoundingClientRect().width) / vb.width || 1;
  board.setAttribute('aria-label', `Goaltimate field, ${l.name}, ${r2(l.length)} by ${r2(l.width)} yards`);
  scene.setAttribute('transform', sceneTransform(l, ROTATE));
  fieldLayer.innerHTML = fieldMarkup(l, { rotate: ROTATE });
  // The viewBox changed, so the field's on-screen right edge did too: the rail/dock chrome
  // must re-measure.
  invalidateLayout();
  renderNameOverlay();
}

/**
 * Top-left of the visible field, inset by the same margin the viewBox pads the pitch
 * with, so the play name sits just inside the lines instead of straddling them. `cropTop`
 * is the crop's top edge in field units — the field's own top line when that is visible.
 */
function nameOverlayPos(cropTop) {
  const full = viewBoxFor(layout(), ROTATE); // field bounds + FIELD_MARGIN padding
  const fieldLeft = full.x + FIELD_MARGIN;
  const fieldTop = full.y + FIELD_MARGIN;
  const top = Math.max(fieldTop, cropTop);
  return { x: fieldLeft + FIELD_MARGIN, y: top + FIELD_MARGIN };
}

/**
 * Draw the play name on the field, pinned just inside the top-left of the visible field
 * (the same crop the GIF keeps). Sized in field units so it scales with the zoom; hidden
 * when the name is blank or the "Show play name" switch is off.
 */
function renderNameOverlay() {
  const name = gifNameInput.value;
  if (!gifOverlayCheck.checked || !name.trim()) {
    nameOverlay.textContent = '';
    return;
  }
  const vb = currentViewBox();
  const pos = nameOverlayPos(vb.y);
  nameOverlay.setAttribute('x', r2(pos.x));
  nameOverlay.setAttribute('y', r2(pos.y));
  nameOverlay.setAttribute('font-size', r2(FIELD_MARGIN));
  nameOverlay.setAttribute('stroke-width', r2(FIELD_MARGIN * 0.06));
  nameOverlay.textContent = name;
}

/**
 * Convert an unrotated field-space point to the board's rotated coordinate space, so an
 * upright overlay (a sibling of the rotated scene) can be pinned over the entity.
 */
function toBoardSpace(p) {
  if (!ROTATE) return p;
  const [cx, cy] = layout().center;
  return [cx - (p[1] - cy), cy + (p[0] - cx)];
}

/**
 * Setup-mode warning above a player whose start position, if moved, deletes their recorded
 * animation. The on-field part is just a small yellow exclamation clamped inside the field
 * lines; the words live in the yellow notification chip on the right (the same corner the
 * app already uses for one-off messages).
 */
function renderHoverNotice() {
  const e = state.mode === 'place' && state.time === 0 && hoverId ? byId(hoverId) : null;
  if (!e || !e.waypoints.length) {
    if (!hoverNotice.hasAttribute('hidden') || hoverNotice.textContent) {
      hoverNotice.setAttribute('hidden', '');
      hoverNotice.textContent = '';
    }
    hoverNotify.textContent = '';
    return;
  }
  const drawn = drawnPose();
  const p = drawn.at.get(e.id) || e.start;
  const [bx, by] = toBoardSpace(p);
  const r = MARKER.radius * state.scale;

  hoverNotice.removeAttribute('hidden');
  hoverNotice.textContent = '';

  const tri = document.createElementNS(NS, 'path');
  tri.setAttribute('class', 'hover-notice-tri');
  tri.setAttribute('d', `M 0 ${r2(-WARN_H)} L ${r2(WARN_W)} ${r2(WARN_H)} L ${r2(-WARN_W)} ${r2(WARN_H)} Z`);
  hoverNotice.appendChild(tri);

  const mark = document.createElementNS(NS, 'text');
  mark.setAttribute('class', 'hover-notice-mark');
  mark.setAttribute('x', '0');
  mark.setAttribute('y', r2(WARN_H * 0.22));
  mark.setAttribute('font-size', r2(WARN_H * 0.95));
  mark.textContent = '!';
  hoverNotice.appendChild(mark);

  // Keep the exclamation inside the field lines: shift it sideways near an end line, and
  // drop it below the marker when there is no room above (a player tight on the sideline).
  const full = viewBoxFor(layout(), ROTATE);
  const fieldL = full.x + FIELD_MARGIN;
  const fieldR = full.x + full.width - FIELD_MARGIN;
  const fieldT = full.y + FIELD_MARGIN;
  const fieldB = full.y + full.height - FIELD_MARGIN;
  const cx = Math.min(fieldR - WARN_W, Math.max(fieldL + WARN_W, bx));
  let cy = by - r - WARN_GAP - WARN_H;
  if (cy < fieldT + WARN_H) cy = by + r + WARN_GAP + WARN_H;
  if (cy > fieldB - WARN_H) cy = fieldB - WARN_H;
  hoverNotice.setAttribute('transform', `translate(${r2(cx)} ${r2(cy)})`);

  hoverNotify.textContent = HOVER_NOTICE_TEXT;
}

/**
 * Track what the pointer is over, on every move, so the warning survives pointer capture
 * (a drag retargets the pointer to the board, which would otherwise strand the hover).
 * Only players count: the disc's start is moved by dropping it, never by a plain drag, and
 * that path already refuses while throws exist rather than deleting them.
 */
function updateHover(clientX, clientY) {
  let next = null;
  if (!drag && state.mode === 'place' && state.time === 0) {
    const p = toField({ clientX, clientY });
    if (p) {
      const id = pickAt(p, 0);
      if (id && id !== 'disc') next = id;
    }
  }
  if (next !== hoverId) {
    hoverId = next;
    renderHoverNotice();
  }
}

/** Hover hit-testing is batched to one pass per frame; only the latest pointer wins. */
let hoverFrame = 0;
let pendingHover = null;

function queueHover(clientX, clientY) {
  pendingHover = [clientX, clientY];
  if (!hoverFrame) hoverFrame = requestAnimationFrame(flushHover);
}

function flushHover() {
  hoverFrame = 0;
  const q = pendingHover;
  pendingHover = null;
  if (q) updateHover(q[0], q[1]);
}

const entityEls = new Map(); // id -> <g class="entity">, built once and reused
let discEl = null; // the disc's <g>, built once and reused

function renderEntities() {
  const seen = new Set();
  const pose = poseAt(state.play, state.time);
  for (const p of pose.entities) {
    const e = byId(p.id);
    if (!e) continue;
    seen.add(e.id);
    let g = entityEls.get(e.id);
    if (!g) {
      g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'entity');
      g.setAttribute('data-id', e.id);
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      entityLayer.appendChild(g);
      entityEls.set(e.id, g);
    }
    if (g.dataset.team !== e.team || g.dataset.label !== e.label) {
      g.dataset.team = e.team;
      g.dataset.label = e.label;
      g.innerHTML = entityMarkup(e);
      g._tag = g.querySelector('.tag');
    }
    g.setAttribute('aria-label', `${TEAM[e.team].name} ${e.label}`);
    applyEntityTransform(g, { start: [p.x, p.y], facing: p.facing });
  }
  for (const [id, g] of entityEls) {
    if (!seen.has(id)) {
      g.remove();
      entityEls.delete(id);
    }
  }
  markSelection();
}

function applyEntityTransform(g, e) {
  g.setAttribute('transform', `translate(${r2(e.start[0])} ${r2(e.start[1])}) scale(${state.scale})`);
  // The tag transform never changes after creation (ROTATE is a constant), so cache it
  // rather than querying the subtree every move.
  let tag = g._tag;
  if (tag === undefined) {
    tag = g.querySelector('.tag');
    g._tag = tag;
  }
  if (tag) tag.setAttribute('transform', ROTATE ? 'rotate(-90)' : '');
}

function renderDisc() {
  if (!discEl) {
    discEl = document.createElementNS(NS, 'g');
    discEl.setAttribute('class', 'disc-group');
    discEl.setAttribute('data-id', 'disc');
    discEl.setAttribute('tabindex', '0');
    discEl.setAttribute('role', 'button');
    discEl.setAttribute('aria-label', 'Disc');
    discEl.innerHTML = discMarkup();
    discLayer.appendChild(discEl);
  }
  // The pose puts the disc at its holder's centre; drawing it tangent to the rim is a
  // view concern, so the offset is added in drawnPose() and nowhere else.
  const drawn = drawnPose();
  const at = ghostDisc || drawn.disc;
  discEl.setAttribute('transform', `translate(${r2(at[0])} ${r2(at[1])})`);
  discEl.classList.toggle('is-held', !!drawn.holder && !ghostDisc);
  discEl.classList.toggle('is-ghost', !!ghostDisc);
}

/**
 * Where everything is *drawn* at a given instant: the pose, plus the held disc nudged onto
 * its holder's rim. Hit-testing and orbiting work off this rather than the stored start
 * points, so at t > 0 you grab the marker you can actually see. Parameterised so GIF export
 * can pose the same drawing at any time without touching the playhead.
 */
function poseAtDrawn(t) {
  const pose = poseAt(state.play, t);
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

function drawnPose() {
  return poseAtDrawn(state.time);
}

function markSelection() {
  for (const [id, g] of entityEls) {
    g.classList.toggle('is-selected', id === state.selected);
  }
  if (discEl) discEl.classList.toggle('is-selected', state.selected === 'disc');
}

/* --------------------------------------------------------------- selection */

function setSelected(id) {
  state.selected = id;
  markSelection();
  renderRailSelection();
  updateStatus();
}

/** The clock readout and scrub position, the only control state a playhead move changes. */
function renderClock() {
  scrub.max = String(state.play.duration);
  scrub.value = String(state.time);
  timeLabel.textContent = `${state.time.toFixed(1)} / ${state.play.duration.toFixed(1)} s`;
}

/** The transport button's word and pressed state, in one place. */
function renderPlayBtn() {
  const playWord = state.playing ? 'Pause' : 'Play';
  playBtn.setAttribute('aria-label', playWord);
  playBtn.title = playWord;
  playBtn.setAttribute('aria-pressed', String(state.playing));
  // Setup is a frozen t = 0 pose: there is nothing to play, so the transport is disabled
  // and the rail reads against the still frame.
  playBtn.disabled = state.mode !== 'build';
}

function syncControls() {
  sizeRange.value = String(state.scale);
  // The slider's own number, in the slider's own units: "1.4x" answers "how big is that?"
  // without the reader having to drag it to the end and infer the range.
  sizeValue.textContent = `${state.scale.toFixed(2)}\u00d7`;
  renderClock();
  renderPlayBtn();
  // Two-position switches: both halves stay on screen and the pressed one is the state, so
  // nothing has to be decoded from a word that names the opposite of what is showing.
  for (const seg of zoomSegs) {
    seg.setAttribute('aria-pressed', String(seg.dataset.zoom === state.zoom));
    seg.title =
      seg.dataset.zoom === 'goal'
        ? 'Zoom on the goal area'
        : seg.dataset.zoom === 'clear'
          ? 'Zoom on the clear zone'
          : seg.dataset.zoom === 'mid'
            ? 'Zoom on the middle of the field'
            : 'Show the whole field';
  }
  for (const seg of snapSegs) {
    seg.setAttribute('aria-pressed', String(seg.dataset.snap === state.snapTo));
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
  closeDefMenu();
  closeBarMenu();
  renderRail();
  // The warning is a setup-time, t = 0 thing only; drop any stale hover when we leave that
  // context so it cannot reappear the moment the user returns without actually hovering.
  if (state.mode !== 'place' || state.time !== 0) hoverId = null;
  renderHoverNotice();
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
  // Lanes were just emptied, so the bars they held are gone: force a rebuild and drop the
  // now-detached element cache.
  railRows.dataset.bars = '';
  committedBars.clear();
  railLane = railRows.querySelector('.track-lane') || null;
}

/**
 * The panel takes every pixel the pitch is not using, so the lanes get as much resolution
 * as the window can give them. Measured from the rendered board rather than guessed from
 * the viewBox: the zoom crop makes the board narrower, and the timeline should widen to
 * match the moment it does.
 */
const RAIL_MIN = 190;

// The toolbar wraps to two rows exactly when a single row would overlap the field: it is
// anchored to the top-right, so it stays on one line until its left edge reaches the field's
// right sideline, then drops the orbit controls to a second row. This is measured, not a
// fixed pixel breakpoint, because the sideline moves with the zoom and the toolbar's own
// width depends on the label scale.

// The GIF panel's squeeze/stack is likewise measured from the field gap in sizeRail(),
// because its position literally depends on where the sideline falls on screen (which moves
// with zoom).

/**
 * Mobile browsers (phones and tablets) are not supported: the app's pointer-and-keyboard
 * interaction model and desktop layout both assume a fine pointer. The UA match catches
 * phones and Android tablets; iPadOS 13+ reports a desktop Mac UA, so a Mac UA with a
 * touchscreen is also treated as mobile.
 */
function isMobileBrowser() {
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|IEMobile|Opera Mini|BlackBerry|webOS|Silk/i.test(ua)) return true;
  if (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1) return true;
  // A touch-only pointer means no mouse/trackpad, even if the UA lies (desktop-site mode);
  // touchscreen laptops keep a fine pointer, so they stay allowed.
  if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
  return false;
}

/**
 * Full-screen guards, mutually exclusive:
 *   - mobile: the browser itself is a phone/tablet, so the app is blocked outright.
 *   - tiny: the bottom-right controls (dock + GIF panel) would extend left of the timeline
 *     card, i.e. they no longer fit beside the field. Measured from the laid-out rects in
 *     sizeRail() rather than guessed from screen width, so it fires right at the track's
 *     left edge instead of after the controls have already covered part of the field.
 * The mobile guard wins because a phone is never fixed by resizing the window.
 */
function syncGuards() {
  const mobile = isMobileBrowser();
  if (mobileGuard) mobileGuard.hidden = !mobile;
  return mobile;
}

/**
 * The toolbar's full single-row width, measured in the *unsqueezed* state. The question
 * "would one full-size row overlap the field?" must not depend on its own answer:
 * `body.is-narrow` shrinks the orbit buttons, so measuring with the class still set returns
 * a smaller width, which votes to drop the class, which re-widens the buttons, and the two
 * states oscillate at the boundary. Removing the class first makes the measurement a fixed
 * input. Every button is fixed/min-width and there is no web font, so the answer is constant
 * per device-pixel ratio: measure once and cache it, so `sizeRail()` never forces a toolbar
 * re-layout just to re-learn the same number on every resize frame.
 */
let toolbarRowWidth = 0;
let toolbarRowDpr = 0;
function unsqueezedToolbarWidth(toolbarEl) {
  const dpr = window.devicePixelRatio || 1;
  if (toolbarRowWidth > 0 && toolbarRowDpr === dpr) return toolbarRowWidth;
  const prevWidth = toolbarEl.style.width;
  const prevMax = toolbarEl.style.maxWidth;
  const prevDir = toolbarEl.style.flexDirection;
  const prevWrap = toolbarEl.style.flexWrap;
  document.body.classList.remove('is-narrow');
  toolbarEl.style.width = 'max-content';
  toolbarEl.style.maxWidth = 'none';
  toolbarEl.style.flexDirection = 'row';
  toolbarEl.style.flexWrap = 'nowrap';
  const width = toolbarEl.getBoundingClientRect().width;
  toolbarEl.style.width = prevWidth;
  toolbarEl.style.maxWidth = prevMax;
  toolbarEl.style.flexDirection = prevDir;
  toolbarEl.style.flexWrap = prevWrap;
  toolbarRowWidth = width;
  toolbarRowDpr = dpr;
  return width;
}

function sizeRail() {
  const mobile = syncGuards();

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
  // Decide whether the toolbar wraps BEFORE reading its bottom for the rail clearance: a
  // wrapped toolbar is taller, so the rail must sit below the final state, not the old one.
  const toolbarEl = document.querySelector('.toolbar');
  const singleRowWidth = unsqueezedToolbarWidth(toolbarEl);
  // The toolbar's right edge sits 8px (0.5rem) from the window edge; wrap as soon as the
  // single row would reach within 8px of the field's right sideline.
  const toolbarRoom = window.innerWidth - 8 - 8 - right;
  document.body.classList.toggle('is-narrow', singleRowWidth > toolbarRoom);

  const free = Math.round(window.innerWidth - right - 10 - 8);
  if (free >= RAIL_MIN) rail.style.width = `${free}px`;
  else rail.style.removeProperty('width');
  // Sit under the toolbar rather than at a guessed offset. The toolbar wraps to as many rows
  // as the buttons need, and 50% larger labels change that count, so the only stable answer
  // is to measure it: the panel may never cover a control.
  const tools = toolbarEl.getBoundingClientRect();
  const top = Math.max(52, Math.round(tools.bottom + 8));
  rail.style.top = `${top}px`;
  const dock = viewDock.getBoundingClientRect();

  // The GIF panel belongs to the same bottom-right cluster. Its first preference is always
  // the field's right sideline at a fixed ~3:1 shape. When the gap to the dock can no longer
  // hold that, it *squeezes* — it shrinks but stays against the sideline — down to its
  // natural minimum width. Only when even that minimum cannot fit do the dock and panel
  // stack into a column. The thresholds come from the measured gap, not a fixed window
  // width, because the sideline moves with zoom.
  let stacked = false;
  if (gifPanel) {
    // Force the panel to its stylesheet min-width and read how wide the widest row really
    // needs to be: anything narrower would push the Save GIF button out of the panel, which
    // is the overlap the squeeze must avoid.
    gifPanel.style.width = '200px';
    const squeezeMin = Math.max(200, Math.round(gifPanel.scrollWidth));
    // Clear the width again so the panel returns to its natural height for the 3:1 target.
    gifPanel.style.width = '';
    const target = Math.round(gifPanel.getBoundingClientRect().height * 3);

    const gap = 10;
    const fieldEdge = Math.round(right + gap);
    const available = Math.round(dock.left - gap) - fieldEdge;

    if (available >= target) {
      // Wide: the full 3:1 panel fits beside the sideline.
      viewDock.style.removeProperty('bottom');
      gifPanel.style.removeProperty('right');
      gifPanel.style.removeProperty('bottom');
      gifPanel.style.left = `${fieldEdge}px`;
      gifPanel.style.width = `${target}px`;
    } else if (available >= squeezeMin) {
      // Squeeze: keep the panel against the sideline but shrink it to the available gap.
      viewDock.style.removeProperty('bottom');
      gifPanel.style.removeProperty('right');
      gifPanel.style.removeProperty('bottom');
      gifPanel.style.left = `${fieldEdge}px`;
      gifPanel.style.width = `${available}px`;
    } else {
      // Stack: no readable width remains beside the sideline, so the dock sits directly
      // above the panel and both hug the bottom-right corner. The 8px (0.5rem) offsets are
      // fixed constants, not read back from the dock's current position, so re-layouts are
      // idempotent and the pair cannot drift up the screen.
      stacked = true;
      gifPanel.style.left = 'auto';
      gifPanel.style.right = '8px';
      gifPanel.style.bottom = '8px';
      gifPanel.style.width = `${Math.round(dock.width)}px`;
      viewDock.style.bottom = `${8 + Math.round(gifPanel.getBoundingClientRect().height) + 8}px`;
    }
  }
  document.body.classList.toggle('is-stacked', stacked);

  // The dock may have moved (stacked above the GIF panel), so re-measure before publishing
  // its clearance for the chips and capping the rail so it never covers a control.
  const dock2 = viewDock.getBoundingClientRect();
  document.documentElement.style.setProperty('--dock-h', `${Math.round(document.documentElement.clientHeight - dock2.top)}px`);
  const room = Math.round(dock2.top - top - 10);
  rail.style.maxHeight = dock2.height ? `${Math.max(140, room)}px` : '';
  rail.classList.toggle('is-tight', dock2.height > 0 && room < rail.scrollHeight);

  // The tiny guard follows the real layout boundary, not a guessed screen fraction: the
  // moment the bottom-right controls (dock / GIF panel) would extend left of the timeline
  // card, they no longer fit beside the field. A small tolerance absorbs the sub-pixel
  // rounding between the panel's `fieldEdge` and the rail's own left edge when the panel is
  // sitting beside the sideline (they are the same line, so it must not self-trigger).
  const trackLeft = rail.getBoundingClientRect().left;
  const panelLeft = gifPanel ? gifPanel.getBoundingClientRect().left : Infinity;
  const tooNarrow = Math.min(dock2.left, panelLeft) < trackLeft - 0.5;
  if (tinyGuard) tinyGuard.hidden = mobile || !tooNarrow;

  layoutDirty = false;
}

function barLabel(spec) {
  if (spec.kind === 'throw') {
    const say = `Throw ${label(spec.from)} to ${label(spec.to)}`;
    return {
      title: `${say} · ${spec.t0.toFixed(1)}–${spec.t1.toFixed(1)} s — drag the ends to stretch it, hold Option to crop`,
      aria: `${say}, from ${spec.t0.toFixed(1)} to ${spec.t1.toFixed(1)} seconds`,
    };
  }
  const meta = laneMeta(spec.id);
  return {
    title: `${meta.name} · ${spec.t0.toFixed(1)}–${spec.t1.toFixed(1)} s — drag to move, drag an end to stretch, hold Option to crop, click to jump here`,
    aria: `${meta.name}, animation from ${spec.t0.toFixed(1)} to ${spec.t1.toFixed(1)} seconds`,
  };
}

/** Put a bar's geometry and numeric bounds in place; the reusable part of a bar draw. */
function setBarBounds(bar, spec, scale) {
  bar.dataset.t0 = String(spec.t0);
  bar.dataset.t1 = String(spec.t1);
  // Numeric copies for the per-frame hot path (renderRailTime), so it never re-parses the
  // dataset strings.
  bar._t0 = spec.t0;
  bar._t1 = spec.t1;
  bar.style.left = `${(spec.t0 / scale) * 100}%`;
  bar.style.width = `${Math.max(0, (spec.t1 - spec.t0) / scale) * 100}%`;
}

function barFor(spec, scale) {
  const isThrow = spec.kind === 'throw';
  const bar = document.createElement(spec.provisional ? 'span' : 'button');
  bar.className = spec.provisional ? 'bar is-provisional' : isThrow ? 'bar is-throw' : 'bar';
  if (!spec.provisional) {
    bar.type = 'button';
    bar.dataset.group = String(spec.group);
    bar.dataset.id = spec.id;
    if (isThrow) bar.dataset.throw = String(spec.index);
    const { title, aria } = barLabel(spec);
    bar.title = title;
    bar.setAttribute('aria-label', aria);
  }
  setBarBounds(bar, spec, scale);
  return bar;
}

let railScale = 0;
/** True when the rail/chrome geometry needs re-measuring (resize, zoom, first layout). */
let layoutDirty = true;
/**
 * Committed (non-provisional) bars keyed by "group:id:kind", so the per-frame time pass
 * iterates values directly and rebuilds can reconcile bars in place instead of recreating
 * the lane markup.
 */
const committedBars = new Map();
/** The first track lane (the disc's), measured for the gridline and the playhead. */
let railLane = null;
/** Cached lane geometry, measured in renderRailData and reused per frame by renderRailTime. */
let railHeadBase = 0;
let railLaneWidth = 0;
/** The lane's left edge in viewport coordinates, cached for pointer → time mapping. */
let railLaneLeft = 0;
/** Inverse screen CTM, cached so pointer → field mapping avoids getScreenCTM per event. */
let inverseCtm = null;

/** Mark the chrome geometry as needing a re-measure on the next rail render. */
function invalidateLayout() {
  layoutDirty = true;
  inverseCtm = null; // the scene transform may change, so the pointer mapping must re-measure
}

function renderRail() {
  const ids = rowIds();
  if (railRows.dataset.rows !== ids.join(',')) buildRailRows();
  // sizeRail() forces synchronous layout; it belongs on model/layout changes only, never in
  // the per-frame path.
  if (layoutDirty) sizeRail();
  renderRailData();
  renderRailTime();
}

/**
 * Rebuild the bars and grid from the model. Runs only when the play's gestures, duration,
 * selection or chrome geometry change — never on a plain playhead move.
 */
function renderRailData() {
  const groups = trackGroups(state.play);
  // A recording that runs past the end of the play extends the play; the scale grows with it
  // so the bar you are drawing stays on screen instead of pinning to the right edge.
  const live = drag && drag.record ? recordSpan(drag.record) : null;
  const scale = Math.max(DURATION_MIN, state.play.duration, live ? live.t1 : 0);
  railScale = scale;
  if (document.activeElement !== durationInput) durationInput.value = scale.toFixed(1);

  const bars = [];
  for (const g of groups) for (const run of g.runs) bars.push({ g, run });
  const stamp =
    `${scale}|` +
    bars.map((b) => `${b.g.group}:${b.run.id}:${b.run.kind || ''}:${b.run.t0}:${b.run.t1}`).join('|');

  if (railRows.dataset.bars !== stamp) {
    // Keyed reconciliation: a bar that still exists (same gesture, same object) is moved and
    // resized in place; only what was added or removed touches the DOM. Iterating `bars` in
    // sorted order and appending each bar re-orders the lane without recreating the elements.
    const seen = new Set();
    for (const { g, run } of bars) {
      const key = `${g.group}:${run.id}:${run.kind || ''}`;
      const row = railRows.querySelector(`.track-row[data-id="${run.id}"]`);
      if (!row) continue;
      const lane = row.querySelector('.track-lane');
      const spec = { group: g.group, id: run.id, t0: run.t0, t1: run.t1, kind: run.kind, index: g.group < 0 ? -g.group - 1 : -1, from: run.from, to: run.to };
      let bar = committedBars.get(key);
      if (!bar) {
        bar = barFor(spec, scale);
        committedBars.set(key, bar);
      } else {
        setBarBounds(bar, spec, scale);
        const { title, aria } = barLabel(spec);
        bar.title = title;
        bar.setAttribute('aria-label', aria);
      }
      lane.appendChild(bar);
      seen.add(key);
    }
    for (const [key, bar] of committedBars) {
      if (!seen.has(key)) {
        bar.remove();
        committedBars.delete(key);
      }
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
  const caught = caughtAt(state.play);
  for (const bar of committedBars.values()) {
    if (bar.classList.contains('is-throw')) continue;
    const cut = caught.get(bar.dataset.id);
    bar.classList.remove('is-dead', 'is-cut');
    bar.style.removeProperty('--cut');
    if (cut === undefined) continue;
    const t0 = bar._t0;
    const t1 = bar._t1;
    if (t0 >= cut - 1e-9) {
      bar.classList.add('is-dead');
    } else if (t1 > cut + 1e-9) {
      bar.classList.add('is-cut');
      bar.style.setProperty('--cut', `${((cut - t0) / Math.max(1e-6, t1 - t0)) * 100}%`);
    }
  }

  renderRailSelection();

  const lane = railLane || railRows.querySelector('.track-lane');
  if (lane) {
    // One gridline per second, measured rather than guessed: a lane is a percentage wide,
    // so the pixel width of a second only exists after layout.
    railRows.style.setProperty('--sec', `${lane.offsetWidth / scale}px`);
    // Cache the measured lane geometry so the per-frame playhead pass performs zero layout
    // reads. Re-measured here on resize/zoom (the only times these can change).
    railHeadBase = lane.offsetLeft;
    railLaneWidth = lane.offsetWidth;
    railLaneLeft = lane.getBoundingClientRect().left;
  }
  if (hoverBar && !hoverBar.isConnected) hoverBar = null;
}

/**
 * The playhead moving: update the clock line and the is-live highlight only. No layout
 * reads, no DOM rebuilds, no model work — this is the per-frame hot path.
 */
function renderRailTime() {
  const scale = railScale || state.play.duration || DURATION_MIN;
  // The playhead is the play's, never the recording's: it stays where the track starts.
  railHead.style.left = `${railHeadBase + railLaneWidth * Math.min(1, state.time / scale)}px`;
  // Everything that is happening at the playhead is lit; the rest dims.
  for (const bar of committedBars.values()) {
    const t0 = bar._t0;
    const t1 = bar._t1;
    bar.classList.toggle('is-live', state.time >= t0 - 1e-9 && state.time <= t1 + 1e-9);
  }
}

/** Highlight the selected lane only — selection changes do not need a full bar rebuild. */
function renderRailSelection() {
  for (const row of railRows.querySelectorAll('.track-row')) {
    row.classList.toggle('is-selected', row.dataset.id === state.selected);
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
  let aim = pair.aim || orbitTarget();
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
  const hadTrack = e.waypoints.length > 0;
  edit(() => {
    shiftPlayer(e, to);
    faceToward(e, oPos);
  });
  resyncThrows(new Set([id]));
  renderEntities(); // markSelection() runs inside renderEntities()
  renderRail();
  renderHoverNotice();
  const off = Math.hypot(e.start[0] - oPos[0], e.start[1] - oPos[1]);
  flash(
    `${label(id)} orbited ${ORBIT_LABEL[key]} — ${off.toFixed(1)} yd off ${label(mate.id)}` +
      (hadTrack ? ' · animation deleted' : ''),
  );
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
  if (!defMenu.hidden && !defMenu.contains(evt.target)) closeDefMenu();
  if (!barMenu.hidden && !barMenu.contains(evt.target)) closeBarMenu();
  if (!resetMenu.hidden && !resetMenu.contains(evt.target) && !resetBtn.contains(evt.target)) {
    closeResetMenu();
  }
  if (!helpPop.hidden && !helpPop.contains(evt.target) && !helpBtn.contains(evt.target)) {
    closeHelp();
  }
});

/** Right-click menu for one timeline animation: the only edit is removing it. */
let barMenuTarget = null;

function placeBarMenu(clientX, clientY) {
  barMenu.hidden = false;
  const box = barMenu.getBoundingClientRect();
  const pad = 8;
  const left = Math.min(Math.max(pad, clientX), Math.max(pad, window.innerWidth - box.width - pad));
  const top = Math.min(Math.max(pad, clientY), Math.max(pad, window.innerHeight - box.height - pad));
  barMenu.style.left = `${Math.round(left)}px`;
  barMenu.style.top = `${Math.round(top)}px`;
}

function openBarMenu(bar, clientX, clientY) {
  closeDefMenu();
  const group = Number(bar.dataset.group);
  const isThrow = bar.classList.contains('is-throw');
  barMenuTarget = { group, throw: isThrow };
  barMenuTitle.textContent = isThrow ? 'Throw' : 'Animation';
  placeBarMenu(clientX, clientY);
}

function closeBarMenu() {
  if (barMenu.hidden) return;
  barMenu.hidden = true;
  barMenuTarget = null;
}

/** Drop every key of one drawn gesture from every object it moved. */
function deleteGroup(play, group) {
  const names = new Set();
  for (const e of play.entities) {
    let owner = 0;
    const kept = [];
    for (const k of e.waypoints) {
      if (k.length > 3 && k[3]) owner = k[3];
      if (owner === group) {
        names.add(label(e.id));
        continue;
      }
      kept.push(k);
    }
    e.waypoints = kept;
  }
  return [...names].join(' + ');
}

/** Drop a throw's release/catch states and its flight keys, leaving the disc in hand at 0. */
function deleteThrow(play, index) {
  const th = throwsIn(play)[index];
  if (!th) return null;
  const disc = play.disc;
  const limits = throwLimits(th.t0, th.t1, th.from, th.to);
  const drop = new Set([limits.i0, limits.i1].filter((i) => i >= 0));
  disc.states = disc.states.filter((s, i) => !drop.has(i));
  if (th.t0 <= 1e-9 && !disc.states.some(([t]) => t <= 1e-9)) {
    disc.states.unshift([0, th.from]);
  }
  disc.flight = disc.flight.filter(([t]) => t < th.t0 - 1e-9 || t > th.t1 + 1e-9);
  return `Throw ${label(th.from)} → ${label(th.to)}`;
}

function deleteBarTarget() {
  if (!barMenuTarget) return;
  const target = barMenuTarget;
  closeBarMenu();
  let name = null;
  if (target.throw) {
    name = edit((play) => deleteThrow(play, -target.group - 1));
  } else {
    name = edit((play) => deleteGroup(play, target.group));
    // Deleting a gesture rewrites the paths it moved; re-sync any throw they cross.
    resyncThrows();
  }
  if (!name) return;
  flash(`Deleted ${name}`);
  renderAll();
}

barDelete.addEventListener('click', deleteBarTarget);

railRows.addEventListener('contextmenu', (evt) => {
  const bar = evt.target.closest('.bar:not(.is-provisional)');
  if (!bar) return;
  evt.preventDefault();
  openBarMenu(bar, evt.clientX, evt.clientY);
});

/** Move the playhead: the field redraws at that instant (fast path — no chrome layout). */
function setTime(t) {
  state.time = Math.min(Math.max(Number(t) || 0, 0), state.play.duration);
  renderEntities();
  renderDisc();
  renderClock();
  renderRailTime();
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
  closeDefMenu();
  closeBarMenu();
  renderPlayBtn();
  frame = requestAnimationFrame(tick);
}

function stopPlaying() {
  state.playing = false;
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  renderPlayBtn();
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
  // getScreenCTM() can force layout, so cache its inverse until the scene transform changes
  // (which only happens on field redraws and resizes, both of which call invalidateLayout).
  if (!inverseCtm) {
    const ctm = scene.getScreenCTM();
    inverseCtm = ctm ? ctm.inverse() : null;
  }
  if (!inverseCtm) return null;
  const p = new DOMPoint(evt.clientX, evt.clientY).matrixTransform(inverseCtm);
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
      const aim = orbitTarget();
      drag.pair = {
        id: mate.id,
        offset: [r2(mp[0] - cur[0]), r2(mp[1] - cur[1])],
        samples: [mp.slice()],
        // Where the mark starts relative to the line it is about to hold, and how far the
        // attacker has carried it so far. The aim is captured once: it only depends on the
        // orbit mode and the disc position at the start, which a recording never moves.
        swing: { error: bearingError(cur, mp, aim) },
        aim,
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
 * Move a player's start in setup mode. A recorded animation is attached to the start
 * position, so moving it detaches the whole track: the keys are deleted rather than left
 * stranded away from the body that drew them (the hover warning said this would happen).
 * The start is clamped so the marker stays inside the field.
 */
function shiftPlayer(e, target) {
  e.start = clampToField(layout(), target, LIMITS.margin);
  if (e.waypoints.length) e.waypoints = [];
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
  const scale = Math.max(DURATION_MIN, state.play.duration, live.t1);
  if (Math.abs(scale - railScale) > 1e-9) {
    renderRail();
    return;
  }
  if (document.activeElement !== durationInput) durationInput.value = scale.toFixed(1);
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
    const g = entityEls.get(e.id);
    if (g) applyEntityTransform(g, { start: target, facing: e.facing });
    noteRecordSample(target);
    if (drag.pair) {
      const mate = byId(drag.pair.id);
      if (mate) {
        const mp = drag.pair.samples[drag.pair.samples.length - 1];
        const mg = entityEls.get(mate.id);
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
    const hadTrack = e.waypoints.length > 0;
    const pos = edit(() => shiftPlayer(e, target));
    // A moved player may be the thrower or receiver of a pass drawn earlier; the flight's
    // stored endpoints are derived from their drawing, so re-sync while the drag is live.
    resyncThrows(new Set([e.id]));
    const g = entityEls.get(e.id);
    if (g) applyEntityTransform(g, e);
    if (hadTrack) {
      drag.deletedTrack = true;
      renderRail();
      renderHoverNotice();
    }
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
  } else {
    queueHover(evt.clientX, evt.clientY);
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
  else queueHover(evt.clientX, evt.clientY);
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
  edit(() => {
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
  });
  if (!added) {
    flash('Nothing recorded — drag to draw a path');
    renderRail();
    return;
  }
  if (t1 > state.play.duration) {
    edit(() => {
      state.play.duration = Math.min(DURATION_MAX, Math.ceil(t1 * 10) / 10);
    });
  }
  // The recorded cut may cross a pass's flight window, moving the receiver at the catch; the
  // throw's stored endpoints must follow the new drawing.
  resyncThrows(new Set(tracks.map((t) => t.id)));
  const names = tracks.map((t) => label(t.id)).join(' + ');
  flash(
    `Recorded ${names} from ${t0.toFixed(1)}–${t1.toFixed(1)} s` +
      (replaced ? `, replacing ${replaced} keyframe${replaced === 1 ? '' : 's'}` : ''),
  );
  setTime(state.snapTo === 'end' ? t1 : t0);
  // The model changed (new keyframes, possibly a longer duration), so the rail must be
  // rebuilt — the light setTime() path only moves the playhead.
  renderRail();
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
  } else if (finished.deletedTrack) {
    flash(`Deleted ${label(finished.id)}'s animation`);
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
  edit(() => assignDisc(near.id, pos));
  renderDisc();
}

/**
 * A throw: the disc leaves the thrower's hands at `t0` and is caught at `t1`, so the disc is
 * in the air for the whole box and the receiver is standing still afterwards. The endpoints
 * are written out — the thrower's drawn position at the release, the receiver's at the catch
 * — because a lead pass is to where the receiver *will be*, not to where they are now.
 */
/** How long a throw takes at the default speed, from the drawn release to the receiver. */
function defaultThrowDuration(from, to, t0) {
  const speed = THROW_SPEED_MPS / METERS_PER_YARD; // yards per second
  const at = (t, id) => poseAt(state.play, t).entities.find((e) => e.id === id);
  const a = at(t0, from) || byId(from);
  if (!a) return THROW_MIN;
  let t1 = t0 + THROW_MIN;
  for (let i = 0; i < 4; i++) {
    const b = at(t1, to) || byId(to);
    if (!b) break;
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    t1 = t0 + Math.max(THROW_MIN, dist / speed);
  }
  const span = Math.round((t1 - t0) * (1 / THROW_STEP)) * THROW_STEP;
  return Math.max(THROW_MIN, span);
}

/** Degrees from `anchor` to `target`, the facing that puts a held disc closest to `target`. */
function facingToward(anchor, target) {
  const dx = target[0] - anchor[0];
  const dy = target[1] - anchor[1];
  if (Math.hypot(dx, dy) < 1e-6) return null;
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
  return Math.round(deg * 10) / 10;
}

/** The point on a receiver's rim closest to the release point — where the catch is drawn. */
function rimPoint(center, toward) {
  const dx = toward[0] - center[0];
  const dy = toward[1] - center[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [r2(center[0]), r2(center[1])];
  return [
    r2(center[0] + (dx / len) * RIM_REACH),
    r2(center[1] + (dy / len) * RIM_REACH),
  ];
}

function commitThrow(from, to, t0, drop) {
  let t1 = r2(t0 + defaultThrowDuration(from, to, t0));
  if (t1 > state.play.duration) {
    edit(() => {
      state.play.duration = Math.min(DURATION_MAX, Math.ceil(t1 * 10) / 10);
    });
    t1 = r2(Math.min(t1, state.play.duration));
    if (t1 <= t0) {
      flash('No room left in the play for a throw');
      return;
    }
  }
  const ends = throwEnds(from, to, t0, t1, drop);
  let inside = 0;
  edit(() => {
    const rec = byId(to);
    if (rec) {
      const catchPos = poseAt(state.play, t1).entities.find((e) => e.id === to);
      if (catchPos) {
        // Face the receiver at the plane of contact, so the held disc after the catch sits
        // exactly where the flight ended, tangent to the marker.
        const f = facingToward([catchPos.x, catchPos.y], [ends[1][1], ends[1][2]]);
        if (f !== null) rec.facing = f;
      }
    }
    const disc = state.play.disc;
    // The release is a state that names nobody: that is what makes the disc airborne for the
    // box instead of sitting in the thrower's hands until the catch. Anything already owned
    // inside the window is replaced — the throw you just drew wins, and the flash says so.
    inside = disc.states.filter(([t]) => t > t0 + 1e-9 && t < t1 - 1e-9).length;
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
  });
  flash(
    `Throw ${label(from)} → ${label(to)} · ${t0.toFixed(1)}–${t1.toFixed(1)} s` +
      (inside ? `, replacing ${inside} disc state${inside === 1 ? '' : 's'}` : ''),
  );
  renderAll();
}

/**
 * The two ends of a throw, read off the drawings rather than guessed.
 *
 * The flight leaves from the disc in the thrower's hand at release. It arrives at the
 * closest point on the receiver's rim to where the playmaker dropped the disc (`toward`),
 * so the disc and the receiver end up tangent — not overlapping. Without a drop spot (a
 * timeline stretch) the receiver's facing names that same contact side.
 */
function throwEnds(from, to, t0, t1, toward) {
  const pose = (t, id) => {
    const drawn = poseAt(state.play, t).entities.find((e) => e.id === id);
    const e = byId(id);
    if (drawn) return [r2(drawn.x), r2(drawn.y)];
    return e ? [r2(e.start[0]), r2(e.start[1])] : [0, 0];
  };
  const centre = pose(t0, from);
  const thrower = byId(from);
  const rad = (((thrower && thrower.facing) || 0) * Math.PI) / 180;
  const a = [
    r2(centre[0] + Math.cos(rad) * RIM_REACH),
    r2(centre[1] + Math.sin(rad) * RIM_REACH),
  ];
  const receiver = pose(t1, to);
  let aim = toward;
  if (!aim || Math.hypot(aim[0] - receiver[0], aim[1] - receiver[1]) < 1e-6) {
    // Dropped on the receiver's centre: no side is nearer, so face back at the thrower.
    aim = a;
  }
  const b = rimPoint(receiver, aim);
  return [
    [r2(t0), a[0], a[1]],
    [r2(t1), b[0], b[1]],
  ];
}

/**
 * Re-derive one throw's stored flight keys from the drawings at its release and catch.
 *
 * The flight endpoints are *derived* data — the thrower's rim at `t0` and the receiver's
 * rim at `t1` — so when a player is moved after the throw was drawn, the keys must follow
 * the player instead of staying where the throw was first aimed. The receiver's `facing`
 * records the contact side, so this only re-reads the positions; the rim side is preserved.
 */
function resyncThrow(th) {
  const disc = state.play.disc;
  const rec = byId(th.to);
  const catchPos = poseAt(state.play, th.t1).entities.find((e) => e.id === th.to);
  let toward = null;
  if (rec && catchPos) {
    const rad = ((rec.facing || 0) * Math.PI) / 180;
    toward = [catchPos.x + Math.cos(rad) * RIM_REACH, catchPos.y + Math.sin(rad) * RIM_REACH];
  }
  const ends = throwEnds(th.from, th.to, th.t0, th.t1, toward);
  disc.flight = disc.flight
    .filter((f) => f[0] < th.t0 - 1e-9 || f[0] > th.t1 + 1e-9)
    .concat(ends)
    .sort((a, b) => a[0] - b[0]);
  if (rec && catchPos) {
    const f = facingToward([catchPos.x, catchPos.y], [ends[1][1], ends[1][2]]);
    if (f !== null) rec.facing = f;
  }
}

/**
 * Re-sync the flight keys of throws touched by a player move. `ids` is the set of entity
 * ids whose drawn path just changed; a throw is re-synced when either endpoint (thrower or
 * receiver) is in it. With no `ids`, every throw is re-synced (for edits that drop a whole
 * gesture without tracking who it moved). Runs inside `edit()` so the flight rewrite drops
 * the cached pose index once, after the read.
 */
function resyncThrows(ids) {
  edit(() => {
    for (const th of throwsIn(state.play)) {
      if (ids && !ids.has(th.from) && !ids.has(th.to)) continue;
      resyncThrow(th);
    }
  });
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
  bump(); // the state times change next; drop the cached catches before reading the new pose
  states[th.i0] = [r2(t0), states[th.i0][1]];
  states[th.i1] = [r2(t1), th.to];
  const rec = byId(th.to);
  const catchPos = poseAt(state.play, r2(t1)).entities.find((e) => e.id === th.to);
  let toward = null;
  if (rec && catchPos) {
    const rad = ((rec.facing || 0) * Math.PI) / 180;
    toward = [
      catchPos.x + Math.cos(rad) * RIM_REACH,
      catchPos.y + Math.sin(rad) * RIM_REACH,
    ];
  }
  const ends = throwEnds(th.from, th.to, r2(t0), r2(t1), toward);
  edit(() => {
    disc.flight = disc.flight
      .filter((f) => f[0] < th.t0 - 1e-9 || f[0] > th.t1 + 1e-9)
      .concat(ends)
      .sort((a, b) => a[0] - b[0]);
    th.t0 = r2(t0);
    th.t1 = r2(t1);
    if (rec && catchPos) {
      const f = facingToward([catchPos.x, catchPos.y], [ends[1][1], ends[1][2]]);
      if (f !== null) rec.facing = f;
    }
  });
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
  // Geometry is measured in renderRailData; fall back to a live read only before the first
  // render. This is called on every stretch/scrub, so it must not query the lane per event.
  let left = railLaneLeft;
  let width = railLaneWidth;
  if (!width) {
    const lane = railRows.querySelector('.track-lane');
    if (!lane) return 0;
    const box = lane.getBoundingClientRect();
    left = box.left;
    width = box.width;
  }
  const scale = Math.max(0.1, state.play.duration);
  const frac = Math.min(1, Math.max(0, (clientX - left) / (width || 1)));
  return frac * scale;
}

/** Release the throw being drawn: only a player can catch it. */
/**
 * The keys belonging to one drawn gesture, per object. A gesture stamps its group id on the
 * first key of a track and every key after it inherits that owner until the next stamp, so
 * the run is read back the same way `trackGroups` reads it. Also returns the neighbouring
 * key times either side, which are the walls a move or stretch may not cross.
 */
function groupTracks(play, group) {
  const tracks = [];
  for (const e of play.entities) {
    const keys = e.waypoints;
    let owner = 0;
    const indices = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.length > 3 && k[3]) owner = k[3];
      if (owner === group) indices.push(i);
    }
    if (!indices.length) continue;
    const first = indices[0];
    const last = indices[indices.length - 1];
    tracks.push({
      e,
      indices,
      times: indices.map((i) => keys[i][0]),
      prev: first > 0 ? keys[first - 1][0] : null,
      next: last < keys.length - 1 ? keys[last + 1][0] : null,
    });
  }
  return tracks;
}

/** The gesture's bounds and the walls a timeline edit has to stay inside. */
function groupBounds(play, group) {
  const tracks = groupTracks(play, group);
  if (!tracks.length) return null;
  let lo = 0;
  let hi = play.duration;
  let t0 = Infinity;
  let t1 = -Infinity;
  let minGap = Infinity;
  for (const tr of tracks) {
    if (tr.prev !== null) lo = Math.max(lo, tr.prev + KEY_GAP);
    if (tr.next !== null) hi = Math.min(hi, tr.next - KEY_GAP);
    t0 = Math.min(t0, tr.times[0]);
    t1 = Math.max(t1, tr.times[tr.times.length - 1]);
    for (let i = 1; i < tr.times.length; i++) {
      const gap = tr.times[i] - tr.times[i - 1];
      if (gap < minGap) minGap = gap;
    }
  }
  const span = t1 - t0;
  // Times are stored to 2 decimals; condensing must never round two keys of one track onto
  // the same instant (normalize keeps the last, which would silently delete keys).
  const floor = minGap === Infinity ? 0 : (span * 0.01) / minGap;
  const minSpan = span < 1e-9 ? 0 : Math.max(SPAN_MIN, floor);
  return { tracks, lo, hi, t0, t1, minSpan };
}

/**
 * Re-time one player gesture: every key in the group is mapped from the old span to the new
 * one, which moves the bar when the span is translated and stretches/condenses it when the
 * span changes length. Positions stay put — this is the same move played faster or slower.
 */
function setGroupSpan(done, t0, t1) {
  const old = done.base1 - done.base0;
  const factor = old > 1e-9 ? (t1 - t0) / old : 1;
  edit(() => {
    for (let n = 0; n < done.tracks.length; n++) {
      const tr = done.tracks[n];
      const keys = tr.e.waypoints;
      for (let j = 0; j < tr.indices.length; j++) {
        keys[tr.indices[j]][0] = r2(t0 + (tr.times[j] - done.base0) * factor);
      }
    }
  });
}

/**
 * Repaint after a timeline drag without rebuilding the whole rail: the model changed, so the
 * field re-poses, but only the bars of the gesture being dragged are moved in place.
 */
function renderTimelineDrag(s0, t0, t1) {
  renderEntities();
  renderDisc();
  const scale = railScale || state.play.duration || DURATION_MIN;
  for (const bar of barsForGroup(s0.group)) {
    const spec = {
      id: bar.dataset.id,
      t0,
      t1,
      kind: s0.kind === 'throw' ? 'throw' : undefined,
      from: s0.from,
      to: s0.to,
    };
    setBarBounds(bar, spec, scale);
    const { title, aria } = barLabel(spec);
    bar.title = title;
    bar.setAttribute('aria-label', aria);
  }
  updateStatus();
}

/** The committed bars of one gesture, found by their group stamp. */
function barsForGroup(group) {
  const out = [];
  for (const bar of committedBars.values()) {
    if (bar.dataset.group === String(group)) out.push(bar);
  }
  return out;
}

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
  commitThrow(th.from, near.id, th.t0, drop);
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
    if (!barMenu.hidden) {
      closeBarMenu();
      return;
    }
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
  if (state.time > 0) {
    flash('Set the playhead to 0.0 s to nudge players');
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
  const hadTrack = e.waypoints.length > 0;
  edit(() => shiftPlayer(e, [e.start[0] + dx, e.start[1] + dy]));
  resyncThrows(new Set([id]));
  const g = entityEls.get(e.id);
  if (g) applyEntityTransform(g, e);
  if (hadTrack) {
    renderRail();
    renderHoverNotice();
    flash(`Deleted ${label(id)}'s animation`);
  }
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
  sizeValue.textContent = `${state.scale.toFixed(2)}\u00d7`;
  renderEntities();
  renderHoverNotice();
});
playBtn.addEventListener('click', () => {
  if (state.playing) stopPlaying();
  else startPlaying();
});

scrub.addEventListener('input', () => {
  // Read first: the transport writes the *old* time back into the slider the user is
  // holding, so the value is captured before anything re-syncs.
  const t = Number(scrub.value);
  stopPlaying();
  setTime(t);
});

snapSwitch.addEventListener('click', (evt) => {
  const seg = evt.target.closest('[data-snap]');
  if (!seg) return;
  state.snapTo = seg.dataset.snap === 'end' ? 'end' : 'start';
  syncControls();
});

zoomSwitch.addEventListener('click', (evt) => {
  const seg = evt.target.closest('[data-zoom]');
  if (!seg) return;
  const want = seg.dataset.zoom;
  if (want !== 'full' && want !== 'goal' && want !== 'clear' && want !== 'mid') return;
  if (want === state.zoom) return;
  state.zoom = want;
  // The field first: the rail measures the pitch to decide its own width, so it has to be
  // looking at the box the new crop produced, not the old one.
  renderField();
  syncControls();
  // The marker size did not change, but the pitch did — everything else is unaffected.
  coordChip.textContent = '';
});
// Zoom is the only mode whose viewBox depends on the window, so it needs a re-measure.
// Resize events can arrive faster than the browser paints (several per frame mid-drag), so
// the heavy chrome pass is batched onto one animation frame: without this, a continuous
// resize runs sizeRail() once per event and its forced reflows read like a freeze right at
// the toolbar wrap boundary, where every pass also re-wraps the controls.
let resizeFrame = 0;
function flushResize() {
  resizeFrame = 0;
  // Even in 'full' the field's on-screen right edge moves with the window aspect, so the
  // rail/dock chrome re-measures on every resize.
  invalidateLayout();
  if (state.zoom !== 'full') renderField();
  // The playhead and the second-grid are measured in pixels, so a resize invalidates them
  // even though not a single byte of the play changed.
  renderRail();
  renderNameOverlay();
}
window.addEventListener('resize', () => {
  closeDefMenu();
  closeBarMenu();
  closeResetMenu();
  if (!resizeFrame) resizeFrame = requestAnimationFrame(flushResize);
});

/** Clamp a timed track to `duration`, keeping the last key when two collapse onto one time. */
function clampTrackTimes(keys, duration) {
  const byTime = new Map();
  for (const k of keys) {
    const t = r2(Math.min(Math.max(k[0], 0), duration));
    const next = k.slice();
    next[0] = t;
    byTime.set(t, next);
  }
  return [...byTime.values()].sort((a, b) => a[0] - b[0]);
}

/**
 * Change the play's end time. The whole timeline is measured against it, so the scrub,
 * bars, playhead and any keyframes that would now sit past the end all move with it.
 */
function setDuration(raw) {
  const n = Number(raw);
  const want = Number.isFinite(n) ? n : state.play.duration;
  const duration = r2(Math.min(DURATION_MAX, Math.max(DURATION_MIN, want)));
  const play = state.play;
  edit(() => {
    play.duration = duration;
    for (const e of play.entities) e.waypoints = clampTrackTimes(e.waypoints, duration);
    play.disc.states = clampTrackTimes(play.disc.states, duration);
    play.disc.flight = clampTrackTimes(play.disc.flight, duration);
  });
  if (state.time > duration) state.time = duration;
  syncControls(); // already re-renders the rail against the new duration
  durationInput.value = duration.toFixed(1);
  renderEntities();
  renderDisc();
  updateStatus();
}

durationInput.addEventListener('change', () => setDuration(durationInput.value));
durationInput.addEventListener('keydown', (evt) => {
  if (evt.key === 'Enter') {
    evt.preventDefault();
    durationInput.blur();
  } else if (evt.key === 'Escape') {
    durationInput.value = state.play.duration.toFixed(1);
    durationInput.blur();
  }
});
/**
 * A throw's box is the throw's duration, so the box is where you change it: grab an end and
 * pull. The ends are the release and the catch, and both are clamped by the disc states
 * either side, so a throw can never be stretched through its neighbours.
 */
const snapTime = (v) => Math.round(v * (1 / THROW_STEP)) * THROW_STEP;
let stretchEnded = false;
let hoverBar = null;
let hoverX = 0;

/** Which part of a bar the pointer is over: the two edge strips are stretch grips. */
function barEdgeAt(bar, clientX) {
  const box = bar.getBoundingClientRect();
  return clientX - box.left <= BAR_EDGE_PX ? 'start' : box.right - clientX <= BAR_EDGE_PX ? 'end' : 'whole';
}

function paintHoverCursor(bar, clientX, altKey) {
  if (bar !== hoverBar) {
    if (hoverBar && hoverBar.isConnected) delete hoverBar.dataset.cursor;
    hoverBar = bar;
  }
  if (!bar) return;
  hoverX = clientX;
  bar.dataset.cursor = altKey ? 'crop' : barEdgeAt(bar, clientX) === 'whole' ? 'move' : 'stretch';
}

railRows.addEventListener('pointermove', (evt) => {
  if (stretch) return;
  const bar = evt.target.closest('.bar:not(.is-provisional)');
  paintHoverCursor(bar, evt.clientX, evt.altKey);
});

railRows.addEventListener('pointerleave', () => {
  if (!stretch) paintHoverCursor(null, 0, false);
});

window.addEventListener('keydown', (evt) => {
  if (evt.key === 'Alt' && hoverBar && hoverBar.isConnected) {
    paintHoverCursor(hoverBar, hoverX, true);
  }
});

window.addEventListener('keyup', (evt) => {
  if (evt.key === 'Alt' && hoverBar && hoverBar.isConnected) {
    paintHoverCursor(hoverBar, hoverX, false);
  }
});

window.addEventListener('blur', () => {
  if (hoverBar && hoverBar.isConnected) paintHoverCursor(hoverBar, hoverX, false);
});

/*
 * Cropping keeps the original keys so the cut can be undone by dragging back out. A cut
 * shortens the animation along its existing path: keys past the new end are dropped and a
 * key is interpolated at the cut, so the endpoint lands earlier on the path instead of the
 * whole path being squeezed into a shorter time.
 */
const cropMemory = new Map();

function sameKeys(a, b) {
  return a.length === b.length && a.every((k, i) => JSON.stringify(k) === JSON.stringify(b[i]));
}

function makeGroupCrop(group, info) {
  const tracks = info.tracks.map((tr) => {
    const keys = tr.e.waypoints;
    const first = tr.indices[0];
    const last = tr.indices[tr.indices.length - 1];
    const prefix = keys.slice(0, first).map((k) => k.slice());
    const suffix = keys.slice(last + 1).map((k) => k.slice());
    const original = keys.slice(first, last + 1).map((k) => k.slice());
    return { e: tr.e, prefix, suffix, original, current: original.map((k) => k.slice()) };
  });
  return { group, baseT1: info.t1, tracks };
}

function validGroupCrop(mem) {
  for (const tr of mem.tracks) {
    if (!state.play.entities.includes(tr.e)) return false;
    const keys = tr.e.waypoints;
    const pre = keys.slice(0, tr.prefix.length);
    const suf = tr.suffix.length ? keys.slice(keys.length - tr.suffix.length) : [];
    const mid = keys.slice(tr.prefix.length, keys.length - tr.suffix.length);
    if (!sameKeys(pre, tr.prefix) || !sameKeys(suf, tr.suffix) || !sameKeys(mid, tr.current)) return false;
  }
  return true;
}

/** Keep the keys up to `t1`, interpolating one at the cut when it falls mid-segment. */
function cropKeysAt(keys, t1) {
  const out = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k[0] <= t1 + 1e-9) {
      out.push(k.slice());
      continue;
    }
    const prev = out[out.length - 1];
    const nt = r2(t1);
    if (prev && nt > r2(prev[0])) {
      const u = (t1 - prev[0]) / (k[0] - prev[0]);
      out.push([
        nt,
        r2(prev[1] + (k[1] - prev[1]) * u),
        r2(prev[2] + (k[2] - prev[2]) * u),
      ]);
    }
    break;
  }
  return out;
}

function applyGroupCrop(mem, t1) {
  edit(() => {
    for (const tr of mem.tracks) {
      const kept = cropKeysAt(tr.original, t1);
      tr.e.waypoints = tr.prefix
        .concat(kept, tr.suffix)
        .map((k) => k.slice());
      tr.current = kept;
    }
  });
}

railRows.addEventListener('pointerdown', (evt) => {
  const bar = evt.target.closest('.bar:not(.is-provisional)');
  if (!bar || evt.button > 0) return;
  const t0 = Number(bar.dataset.t0);
  const t1 = Number(bar.dataset.t1);
  const edge = barEdgeAt(bar, evt.clientX);
  const anchor = snapTime(timeAtClientX(evt.clientX));
  document.body.dataset.dragCursor = evt.altKey ? 'crop' : edge === 'whole' ? 'move' : 'stretch';

  if (bar.classList.contains('is-throw')) {
    const th = throwsIn(state.play)[Number(bar.dataset.throw)];
    if (!th) return;
    const limits = throwLimits(t0, t1, th.from, th.to);
    if (limits.i0 < 0 || limits.i1 < 0) return;
    stretch = {
      kind: 'throw',
      group: Number(bar.dataset.group),
      i0: limits.i0,
      i1: limits.i1,
      t0,
      t1,
      start0: t0,
      start1: t1,
      current0: t0,
      current1: t1,
      from: th.from,
      to: th.to,
      edge,
      crop: evt.altKey,
      lo: limits.lo,
      hi: limits.hi,
      minSpan: THROW_MIN,
      anchor,
      span: t1 - t0,
      moved: false,
    };
    return;
  }

  const group = Number(bar.dataset.group);
  const info = groupBounds(state.play, group);
  if (!info) return;
  let cropBase = null;
  if (evt.altKey) {
    cropBase = cropMemory.get(group);
    if (!cropBase || !validGroupCrop(cropBase)) {
      cropBase = makeGroupCrop(group, info);
      cropMemory.set(group, cropBase);
    }
  }
  stretch = {
    kind: 'player',
    group,
    tracks: info.tracks,
    base0: info.t0,
    base1: info.t1,
    start0: info.t0,
    start1: info.t1,
    current0: info.t0,
    current1: info.t1,
    names: info.tracks.map((tr) => label(tr.e.id)).join(' + '),
    edge,
    crop: evt.altKey,
    cropBase,
    lo: info.lo,
    hi: info.hi,
    minSpan: info.minSpan,
    anchor,
    span: info.t1 - info.t0,
    moved: false,
  };
});

let stretchFrame = 0;
let pendingStretchX = NaN;

function queueStretch(clientX) {
  pendingStretchX = clientX;
  if (!stretchFrame) stretchFrame = requestAnimationFrame(flushStretch);
}

function flushStretch() {
  stretchFrame = 0;
  if (!stretch) return;
  const clientX = pendingStretchX;
  pendingStretchX = NaN;
  if (!Number.isFinite(clientX)) return;
  applyStretch(clientX);
}

/** Compute the new span for one pointer position and apply it to the model and the rail. */
function applyStretch(clientX) {
  const at = snapTime(timeAtClientX(clientX));
  const s0 = stretch;
  let t0 = s0.start0;
  let t1 = s0.start1;
  if (s0.crop && s0.kind === 'player') {
    // Crop: keep the start anchored and only change the end, so the gesture can be made
    // shorter or longer but never slides earlier or later. The far wall is the uncropped
    // end remembered from the first cut, so dragging right can only restore what was cut.
    const shift = at - s0.anchor;
    const loT1 = s0.start0 + s0.minSpan;
    const maxT1 = Math.min(s0.hi, s0.cropBase ? s0.cropBase.baseT1 : s0.start1);
    t1 = Math.max(Math.min(s0.start1 + shift, maxT1), loT1);
  } else if (s0.crop) {
    // A throw's ends are the release and the catch, so cropping only pulls the catch in
    // (and dragging back out can return to where this drag started).
    const shift = at - s0.anchor;
    const loT1 = s0.start0 + s0.minSpan;
    t1 = Math.max(Math.min(s0.start1 + shift, s0.start1), loT1);
  } else if (s0.edge === 'start') {
    const hiT0 = Math.max(s0.lo, s0.start1 - s0.minSpan);
    t0 = Math.min(Math.max(at, s0.lo), hiT0);
  } else if (s0.edge === 'end') {
    const loT1 = Math.min(s0.hi, s0.start0 + s0.minSpan);
    t1 = Math.max(Math.min(at, s0.hi), loT1);
  } else {
    const shift = Math.min(Math.max(at - s0.anchor, s0.lo - s0.start0), s0.hi - s0.start1);
    t0 = s0.start0 + shift;
    t1 = s0.start1 + shift;
  }
  if (Math.abs(t0 - s0.current0) < 1e-9 && Math.abs(t1 - s0.current1) < 1e-9) return;
  s0.current0 = t0;
  s0.current1 = t1;
  s0.moved = true;
  if (s0.kind === 'player') {
    if (s0.crop) applyGroupCrop(s0.cropBase, t1);
    else setGroupSpan(s0, t0, t1);
    // Re-timing a gesture moves where its players stand at each instant, so a pass whose
    // catch falls inside it must re-aim at the new catch position.
    resyncThrows(new Set(s0.tracks.map((tr) => tr.e.id)));
  } else {
    setThrowSpan(s0, t0, t1);
  }
  renderTimelineDrag(s0, t0, t1);
}

window.addEventListener('pointermove', (evt) => {
  if (!stretch) return;
  queueStretch(evt.clientX);
  evt.preventDefault();
});

window.addEventListener('pointerup', () => {
  delete document.body.dataset.dragCursor;
  if (!stretch) return;
  flushStretch(); // the last move may still be waiting on a frame
  const done = stretch;
  stretch = null;
  stretchEnded = done.moved;
  if (!done.moved) return;
  renderRail();
  if (done.kind === 'player') {
    flash(`${done.names} · ${done.current0.toFixed(1)}–${done.current1.toFixed(1)} s`);
  } else {
    flash(`Throw ${label(done.from)} → ${label(done.to)} · ${done.t0.toFixed(1)}–${done.t1.toFixed(1)} s`);
  }
});

window.addEventListener('pointercancel', () => {
  delete document.body.dataset.dragCursor;
  if (!stretch) return;
  flushStretch();
  const done = stretch;
  stretch = null;
  stretchEnded = done.moved;
  if (done.moved) renderRail();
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

function placeResetMenu() {
  resetMenu.hidden = false;
  const anchor = resetBtn.getBoundingClientRect();
  const box = resetMenu.getBoundingClientRect();
  const pad = 8;
  const left = Math.min(
    Math.max(pad, anchor.left),
    Math.max(pad, window.innerWidth - box.width - pad),
  );
  const top = Math.min(
    Math.max(pad, anchor.bottom + 4),
    Math.max(pad, window.innerHeight - box.height - pad),
  );
  resetMenu.style.left = `${Math.round(left)}px`;
  resetMenu.style.top = `${Math.round(top)}px`;
}

function openResetMenu() {
  closeDefMenu();
  closeBarMenu();
  resetBtn.setAttribute('aria-expanded', 'true');
  placeResetMenu();
}

function closeResetMenu() {
  if (resetMenu.hidden) return;
  resetMenu.hidden = true;
  resetBtn.setAttribute('aria-expanded', 'false');
}

resetBtn.addEventListener('click', () => {
  if (resetMenu.hidden) openResetMenu();
  else closeResetMenu();
});

resetNo.addEventListener('click', closeResetMenu);

resetYes.addEventListener('click', () => {
  closeResetMenu();
  stopPlaying();
  state.play = createPlay();
  bump();
  state.selected = null;
  state.time = 0;
  state.mode = 'place';
  clearPreview();
  renderAll();
});

/* ------------------------------------------------------------- help popup */

function openHelp() {
  closeDefMenu();
  closeBarMenu();
  closeResetMenu();
  helpPop.hidden = false;
  helpBtn.setAttribute('aria-expanded', 'true');
  helpClose.focus();
}

function closeHelp() {
  if (helpPop.hidden) return;
  helpPop.hidden = true;
  helpBtn.setAttribute('aria-expanded', 'false');
}

helpBtn.addEventListener('click', () => {
  if (helpPop.hidden) openHelp();
  else closeHelp();
});

helpClose.addEventListener('click', closeHelp);

document.addEventListener('keydown', (evt) => {
  if (evt.key !== 'Escape') return;
  if (!helpPop.hidden) {
    evt.preventDefault();
    closeHelp();
    helpBtn.focus();
  } else if (!resetMenu.hidden) {
    // Escape cancels the question, never confirms it.
    evt.preventDefault();
    closeResetMenu();
    resetBtn.focus();
  }
});

// Keep the whole page from rubber-banding on iOS while dragging on the field.
document.addEventListener(
  'touchmove',
  (evt) => {
    if (drag && evt.cancelable) evt.preventDefault();
  },
  { passive: false },
);

/* ------------------------------------------------------------------- GIF */

/**
 * The viewBox of the zoom the user has selected right now, clipped to the field itself.
 * The zoomed board stretches to the full window, so its viewBox can carry a wide empty
 * column (or a tall empty strip on a portrait window) beside the pitch; the GIF keeps only
 * the part of that crop the field actually occupies.
 */
function currentViewBox() {
  const l = layout();
  const w = board.clientWidth || board.getBoundingClientRect().width || 1;
  const h = board.clientHeight || board.getBoundingClientRect().height || 1;
  const vb =
    state.zoom === 'goal'
      ? goalViewBox(l, w, h)
      : state.zoom === 'clear'
        ? clearViewBox(l, w, h)
        : state.zoom === 'mid'
          ? midViewBox(l, w, h)
          : viewBoxFor(l, ROTATE);
  const full = viewBoxFor(l, ROTATE); // field bounds + the board's usual margin, rotated
  const x = Math.max(vb.x, full.x);
  const y = Math.max(vb.y, full.y);
  const right = Math.min(vb.x + vb.width, full.x + full.width);
  const bottom = Math.min(vb.y + vb.height, full.y + full.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

// The GIF encoder lives in export.js (see its header) so the editor stays focused on
// editing. It is handed the live pieces it needs and owns the GIF panel wiring.
const exporter = G.export.createExporter({
  state,
  layout,
  poseAtDrawn,
  caughtAt,
  stopPlaying,
  flash,
  renderNameOverlay,
  nameOverlayPos,
  currentViewBox,
  gifNameInput,
  gifOverlayCheck,
  gifExportBtn,
  gifPrePadInput,
  gifPostPadInput,
  scene: G.scene,
  NS,
  ROTATE,
  FIELD_MARGIN,
});
exporter.initPanel();

durationInput.addEventListener('focus', () => durationInput.select());
renderAll();

// The app is live, so retire the boot notice (see index.html).
const boot = document.getElementById('boot');
if (boot) boot.hidden = true;

function cssId(id) {
  return String(id).replace(/["\\]/g, '\\$&');
}

  G.app = Object.freeze({ state, renderAll });
})(globalThis);
