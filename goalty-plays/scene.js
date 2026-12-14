/**
 * Goalty Playmaker — scene markup (Milestone 1)
 *
 * Pure string builders for the SVG field. No DOM here, so the geometry can be
 * unit-tested without a browser. The page sets this markup once per
 * layout/rotation change and then only mutates player transforms during interaction.
 *
 * Everything is drawn in FIELD UNITS (yards); the SVG viewBox does the scaling.
 *
 * Loaded as a CLASSIC script (no ES modules) so file:// works; publishes to
 * `window.Goalty.scene`.
 */

(function (global) {
  'use strict';

  const G = (global.Goalty = global.Goalty || {});

  const TEAM = Object.freeze({
  O: { fill: '#dbeafe', stroke: '#1d4ed8', text: '#1e3a8a', name: 'Offense' },
  D: { fill: '#fee2e2', stroke: '#b91c1c', text: '#7f1d1d', name: 'Defense' },
});

/**
 * Marker geometry, shared by the renderer and the hit-testing code.
 * The grab area is the drawn circle exactly — `hit`/`discHit` are not inflated, because an
 * oversized target makes a click land on the wrong player. Extra room for fingers is
 * added at pointer time (see `pickAt` in playmaker.js), never baked into the drawing.
 */
// 0.5 m across, converted to yards: radius = diameter / 2 / 0.9144.
const DISC_RADIUS = 0.5 / 2 / 0.9144;
const MARKER = Object.freeze({ radius: 1, disc: DISC_RADIUS });

const f = (n) => String(Math.round(n * 1000) / 1000);
const pt = (p) => `${f(p[0])} ${f(p[1])}`;
const norm = (a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

/**
 * viewBox for a zoomed end of the pitch: the pitch plus its padding fills half the
 * viewport width, and one part of the field is glued to the screen: `anchor` is `'bottom'`
 * for the goal end (field +x, rotated to the bottom), `'top'` for the clearing end, or
 * `'middle'` to center the crop on the halfway line. Counting the padding inside the half is deliberate — the
 * near touchline keeps the same margin on its left as the far touchline has on its right,
 * instead of one of them landing on the middle of the window.
 * It never zooms out — on a window too narrow for half a pitch (a phone) it falls back to
 * the normal fit, which is already wider than half the viewport.
 */
function endViewBox(layout, widthPx, heightPx, anchor, margin = 0.8) {
  const full = viewBoxFor(layout, true, margin); // left edge + full size, rotated
  const fit = Math.min(widthPx / full.width, heightPx / full.height);
  const zoom = Math.max(widthPx / 2 / full.width, fit); // full.width includes the padding
  const width = widthPx / zoom;
  const height = heightPx / zoom;
  // Same left edge, same shape as the viewport, anchored to the requested part of the field.
  const y =
    anchor === 'top'
      ? full.y
      : anchor === 'middle'
        ? full.y + (full.height - height) / 2
        : full.y + full.height - height;
  return { x: full.x, y, width, height };
}

/** Zoom on the goal end: the clear end is cropped above the screen. */
function goalViewBox(layout, widthPx, heightPx, margin = 0.8) {
  return endViewBox(layout, widthPx, heightPx, 'bottom', margin);
}

/** Zoom on the clearing end: the goal end is cropped below the screen. */
function clearViewBox(layout, widthPx, heightPx, margin = 0.8) {
  return endViewBox(layout, widthPx, heightPx, 'top', margin);
}

/** Zoom on the middle of the field: both ends are cropped evenly. */
function midViewBox(layout, widthPx, heightPx, margin = 0.8) {
  return endViewBox(layout, widthPx, heightPx, 'middle', margin);
}

/** viewBox that contains the field, rotated if asked, plus a small margin. */
function viewBoxFor(layout, rotate = false, margin = 0.8) {
  const { x0, y0, x1, y1 } = layout.bounds;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const corners = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ].map(([x, y]) => (rotate ? [cx - (y - cy), cy + (x - cx)] : [x, y]));
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  const minX = Math.min(...xs) - margin;
  const minY = Math.min(...ys) - margin;
  return {
    x: minX,
    y: minY,
    width: Math.max(...xs) - Math.min(...xs) + margin * 2,
    height: Math.max(...ys) - Math.min(...ys) + margin * 2,
  };
}

/** `rotate(90)` transform for a field, or '' when upright. */
function sceneTransform(layout, rotate = false) {
  if (!rotate) return '';
  const [cx, cy] = layout.center;
  return `rotate(90 ${f(cx)} ${f(cy)})`;
}

/**
 * Whole field drawing, in field coordinates, un-rotated.
 *
 * The field is white and unlabelled: black outline, a dotted clear line, the key and
 * goal arcs, the hoop and the two bricks. Nothing on the pitch is tinted or written on,
 * so the only colour on screen comes from the players.
 */
function fieldMarkup(layout) {
  const out = [];
  const { x0, y0, x1, y1 } = layout.bounds;

  out.push(
    `<rect class="pitch" x="${f(x0)}" y="${f(y0)}" width="${f(x1 - x0)}" height="${f(y1 - y0)}"/>`,
  );
  out.push(
    `<line class="clear-line" x1="${f(layout.clearLineX)}" y1="${f(y0)}" x2="${f(layout.clearLineX)}" y2="${f(y1)}"/>`,
  );

  // Key area and goal area are half-ovals standing on the same 22 ft base on the goal
  // line: the key bulges 4 ft into the central zone, the goal 6 yd into the goal box.
  const arcD = (area, arc) => `M ${pt(area.posts[0])} ${arcPath(area.posts[0], area.posts[1], arc)}`;
  out.push(`<path class="arc key-arc" d="${arcD(layout.keyArea, layout.keyArc)}"/>`);
  out.push(`<path class="arc goal-arc" d="${arcD(layout.goalArea, layout.goalArc)}"/>`);

  // hoop: bar on the goal line plus hooks at both ends
  out.push(
    `<line class="hoop" x1="${f(layout.hoopPosts[0][0])}" y1="${f(layout.hoopPosts[0][1])}" x2="${f(layout.hoopPosts[1][0])}" y2="${f(layout.hoopPosts[1][1])}"/>`,
  );
  for (const post of layout.hoopPosts) {
    out.push(
      `<line class="hoop-post" x1="${f(post[0])}" y1="${f(post[1] - 0.5)}" x2="${f(post[0])}" y2="${f(post[1] + 0.5)}"/>`,
    );
  }

  // bricks: the two restart spots, front (4 ft behind the goal line) and reverse.
  for (const p of [layout.brick, layout.reverseBrick]) {
    out.push(`<circle class="brick" cx="${f(p[0])}" cy="${f(p[1])}" r="0.26"/>`);
  }

  return out.join('');
}

/**
 * `A …` command from `from` to `to` along an area's half-ellipse (`rx`, `ry`, `sweep`).
 * The endpoints are the ends of one diameter, so the sweep flag alone picks the half:
 * it bulges into the goal box or the central zone, and its far point is the apex.
 */
function arcPath(from, to, arc) {
  if (!arc) return `L ${pt(to)}`;
  return `A ${f(arc.rx)} ${f(arc.ry)} 0 0 ${arc.sweep} ${pt(to)}`;
}

/** Escape text content for safe innerHTML use. */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Disc glyph markup, positioned by the caller. */
function discMarkup() {
  const r = MARKER.disc;
  return (
    `<circle class="disc-hit" r="${f(r)}"/>` +
    `<circle class="disc" r="${f(r)}"/>` +
    `<circle class="disc-hub" r="${f(r * 0.32)}"/>`
  );
}

/** Team marker markup: ring + team letter + label, origin at the player's position. */
function entityMarkup(entity) {
  const team = TEAM[entity.team];
  const r = MARKER.radius;
  return (
    `<circle class="hit" r="${f(r)}"/>` +
    `<circle class="halo" r="${f(r + 0.42)}"/>` +
    `<circle class="marker" r="${f(r)}" fill="${team.fill}" stroke="${team.stroke}"/>` +
    `<text class="tag" y="0.3">${esc(entity.team)}${esc(entity.label)}</text>`
  );
}

  G.scene = Object.freeze({
    TEAM,
    MARKER,
    viewBoxFor,
    goalViewBox,
    clearViewBox,
    midViewBox,
    sceneTransform,
    fieldMarkup,
    arcPath,
    esc,
    discMarkup,
    entityMarkup,
  });
})(globalThis);
