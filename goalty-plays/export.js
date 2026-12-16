/**
 * GIF exporter for Goalty Playmaker.
 *
 * Lives in its own file (loaded after gif.js, before playmaker.js) so the editor stays
 * focused on editing while the frame sampling, rasterization and encoding stay separate.
 * playmaker.js hands this module the live pieces it needs via `createExporter(env)`; the
 * module owns nothing about the editor except the GIF panel's wiring.
 *
 * Performance notes (Phase 4):
 *  - The static part of a frame (white ground, field lines, optional name overlay) is
 *    rasterized ONCE to a background canvas, then reused for every frame. Only the moving
 *    sprites (players + disc) are re-rasterized and composited per frame.
 *  - The palette map and the LZW dictionary in gif.js use typed arrays instead of Maps.
 *  - Each frame yields to the event loop (`setTimeout 0`), so the UI stays responsive and
 *    the export can be cancelled by pressing the button again while it runs.
 */
(function (global) {
  'use strict';
  const G = (global.Goalty = global.Goalty || {});

  const r2 = (v) => Math.round(v * 100) / 100;

  /**
   * The same CSS the live board gets, inlined into each exported SVG. A data-URL image does
   * not read the page's stylesheet, so the frame carries its own copy. This list is the field
   * drawing only — no selection, target or preview rules, because a GIF is the play, not the
   * editor chrome around it.
   */
  const GIF_CSS = `<style>
  .pitch{fill:#fff;stroke:#0f172a;stroke-width:0.1px}
  .clear-line{stroke:#0f172a;stroke-width:0.09px;stroke-dasharray:0.22px 0.2px;stroke-linecap:round}
  .arc{fill:none;stroke:#0f172a;stroke-width:0.07px}
  .hoop{stroke:#0f172a;stroke-width:0.1px;stroke-linecap:round}
  .hoop-post{stroke:#0f172a;stroke-width:0.1px;stroke-linecap:round}
  .brick{fill:#0f172a;stroke:#fff;stroke-width:0.08px}
  text{font-family:'PT Sans',system-ui,-apple-system,'Segoe UI',sans-serif;text-anchor:middle}
  .name-overlay{text-anchor:start;dominant-baseline:hanging}
  .entity .hit,.disc-group .disc-hit{fill:#fff;fill-opacity:0}
  .entity .marker{stroke-width:0.12px}
  .entity[data-team='D'] .marker{stroke-dasharray:0.28px 0.16px}
  .entity[data-team='D'] .tag{fill:#7f1d1d}
  .entity[data-team='O'] .tag{fill:#1e3a8a}
  .tag{font-size:0.88px;font-weight:700;fill:#1e3a8a;paint-order:stroke;stroke:#fff;stroke-width:0.14px;stroke-linejoin:round;pointer-events:none}
  .halo{fill:none;stroke:#0284c7;stroke-width:0.12px;stroke-dasharray:0.28px 0.2px;opacity:0;pointer-events:none}
  .disc{fill:#fff;stroke:#0f172a;stroke-width:0.1px}
  .disc-group.is-held .disc{fill:#fff}
  .disc-hub{fill:#0f172a;pointer-events:none}
</style>`;

  /**
   * The only eight colours the drawing uses. A fixed global palette (rather than a
   * median-cut of the rendered pixels) keeps the GIF exact and makes the edge posterization
   * predictable: black, white, blue/light-blue/dark-blue, red/light-red/dark-red.
   */
  const GIF_PALETTE = [
    [15, 23, 42],     // black      #0f172a
    [255, 255, 255],  // white      #ffffff
    [29, 78, 216],    // blue       #1d4ed8 (offense stroke)
    [219, 234, 254],  // light blue #dbeafe (offense fill)
    [30, 58, 138],    // dark blue  #1e3a8a (offense tag)
    [185, 28, 28],    // red        #b91c1c (defense stroke)
    [254, 226, 226],  // light red  #fee2e2 (defense fill)
    [127, 29, 29],    // dark red   #7f1d1d (defense tag)
  ];

  // Lead-in / lead-out added to the GIF around the animated span, in seconds. The amounts
  // come from the pre/post pad boxes in the GIF panel; these bounds and the default apply
  // when the boxes are empty or out of range.
  const GIF_PAD_MIN = 0;
  const GIF_PAD_MAX = 5;
  const GIF_PAD_DEFAULT = 0.3; // closest tenth to the old hard-coded 0.25

  /** Yields a turn of the event loop so the page can repaint between frames. */
  const yieldToUI = () => new Promise((resolve) => setTimeout(resolve, 0));

  function createExporter(env) {
    const {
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
      scene,
      NS,
      ROTATE,
      FIELD_MARGIN,
    } = env;
    const { sceneTransform, fieldMarkup, entityMarkup, discMarkup, esc } = scene;
    const GIF = G.gif;

    let exporting = false;
    let cancelRequested = false;
    let exportStartedAt = 0;

    /** One player, as the board draws it: the scene markup plus the upright tag rotation. */
    function entityFrameMarkup(e, x, y) {
      let inner = entityMarkup(e);
      if (ROTATE) inner = inner.replace('<text class="tag"', '<text class="tag" transform="rotate(-90)"');
      return `<g class="entity" data-team="${e.team}" transform="translate(${r2(x)} ${r2(y)}) scale(${state.scale})">${inner}</g>`;
    }

    /** The disc at a frame instant, held or in flight. */
    function discFrameMarkup(x, y, held) {
      return `<g class="disc-group${held ? ' is-held' : ''}" transform="translate(${r2(x)} ${r2(y)})">${discMarkup()}</g>`;
    }

    /**
     * The static ground of every frame: the white page and the field lines. Rasterized once
     * and reused across all frames.
     */
    function backgroundSvg(vb, width, height) {
      const l = layout();
      const body = `<rect x="${r2(vb.x)}" y="${r2(vb.y)}" width="${r2(vb.width)}" height="${r2(vb.height)}" fill="#fff"/><g transform="${sceneTransform(l, ROTATE)}">${fieldMarkup(l)}</g>`;
      return `<svg xmlns="${NS}" width="${width}" height="${height}" viewBox="${r2(vb.x)} ${r2(vb.y)} ${r2(vb.width)} ${r2(vb.height)}">${GIF_CSS}${body}</svg>`;
    }

    /**
     * The optional play-name overlay, on its own transparent layer. In the original frame it
     * was painted after the scene group, i.e. above the sprites; keeping it a separate static
     * layer lets us composite it last so the z-order matches exactly.
     */
    function overlaySvg(vb, width, height, overlayName) {
      // Same anchor as the live overlay: just inside the field's top-left corner, inset by
      // the viewBox padding and sized in field units, so it never crosses a sideline and
      // scales with the zoom.
      const pos = nameOverlayPos(vb.y);
      const fs = FIELD_MARGIN;
      const text = `<text class="name-overlay" x="${r2(pos.x)}" y="${r2(pos.y)}" font-size="${r2(fs)}" fill="#0f172a" stroke="#fff" stroke-width="${r2(fs * 0.06)}" stroke-linejoin="round" paint-order="stroke" font-weight="700">${esc(overlayName)}</text>`;
      return `<svg xmlns="${NS}" width="${width}" height="${height}" viewBox="${r2(vb.x)} ${r2(vb.y)} ${r2(vb.width)} ${r2(vb.height)}">${GIF_CSS}${text}</svg>`;
    }

    /** The moving part of one frame: players and disc over a transparent ground. */
    function spritesSvg(t, vb, width, height) {
      const l = layout();
      const drawn = poseAtDrawn(t);
      let body = `<g transform="${sceneTransform(l, ROTATE)}">`;
      for (const e of state.play.entities) {
        const p = drawn.at.get(e.id) || e.start;
        body += entityFrameMarkup(e, p[0], p[1]);
      }
      body += discFrameMarkup(drawn.disc[0], drawn.disc[1], !!drawn.holder);
      body += `</g>`;
      return `<svg xmlns="${NS}" width="${width}" height="${height}" viewBox="${r2(vb.x)} ${r2(vb.y)} ${r2(vb.width)} ${r2(vb.height)}">${GIF_CSS}${body}</svg>`;
    }

    /** Rasterize one SVG string onto a canvas at the frame's pixel size. */
    function drawSvgToCanvas(svg, ctx, width, height) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          ctx.drawImage(img, 0, 0, width, height);
          resolve();
        };
        img.onerror = () => reject(new Error('could not render a GIF frame'));
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      });
    }

    /**
     * The pad boxes hold free text while typing; read them as a clamped, tenths-of-a-second
     * number. Anything empty or unparsable falls back to the default, then the value is pinned
     * to [0, 5] and rounded to one decimal.
     */
    function padSeconds(input) {
      const n = Number.parseFloat(input && input.value);
      const base = Number.isFinite(n) ? n : GIF_PAD_DEFAULT;
      return Math.min(GIF_PAD_MAX, Math.max(GIF_PAD_MIN, Math.round(base * 10) / 10));
    }

    /** Format a pad value the way the box should read after it loses focus: one decimal. */
    function formatPad(n) {
      return padSeconds({ value: String(n) }).toFixed(1);
    }

    /** Keep only digits and a single decimal point while the user types. */
    function sanitizePadInput(input) {
      let v = input.value.replace(/[^0-9.]/g, '');
      const dot = v.indexOf('.');
      if (dot !== -1) v = v.slice(0, dot + 1) + v.slice(dot + 1).replace(/\./g, '');
      if (v !== input.value) input.value = v;
    }

    /**
     * The time span the GIF should cover: the animated part of the play, padded by the pre and
     * post pad boxes on each side. Players' motion lives in their waypoint times and the
     * disc's in its flight keys. A receiver's keys after a catch are dead (poseAt holds them
     * at the catch), so their span is cut at that catch. When nothing is animated yet, fall
     * back to the whole play.
     */
    function gifSpan() {
      const caught = caughtAt(state.play);
      const pre = padSeconds(gifPrePadInput);
      const post = padSeconds(gifPostPadInput);
      let first = Infinity;
      let last = -Infinity;
      for (const e of state.play.entities) {
        const keys = (e.waypoints || []).slice().sort((a, b) => a[0] - b[0]);
        if (!keys.length) continue;
        const t0 = keys[0][0];
        let t1 = keys[keys.length - 1][0];
        const stop = caught.get(e.id);
        if (stop !== undefined) {
          if (stop <= t0) continue; // frozen at the catch before any drawn motion plays
          t1 = Math.min(t1, stop);
        }
        first = Math.min(first, t0);
        last = Math.max(last, t1);
      }
      for (const w of (state.play.disc && state.play.disc.flight) || []) {
        first = Math.min(first, w[0]);
        last = Math.max(last, w[0]);
      }
      if (!Number.isFinite(first)) return { start: 0, end: state.play.duration };
      return {
        start: Math.max(0, first - pre),
        end: Math.min(state.play.duration, last + post),
      };
    }

    /**
     * Build the GIF bytes. Sampled with `poseAt` at 30 fps and rasterized to a canvas at a
     * sharp size (the longest side of the selected crop is 1440 px), then a fixed 8-colour
     * palette and full frames written by gif.js. Frames span the animated portion of the play
     * plus a short lead-in/lead-out, and delays are distributed across the centisecond GIF
     * clock so the loop length matches that span exactly.
     *
     * `onProgress(done, total)` fires once per frame so the caller can show a counter;
     * returning null means the export was cancelled part-way.
     */
    async function buildGif(rawName, overlayName, onProgress) {
      const vb = currentViewBox();
      const fps = 30;
      const maxSide = 1440; // high resolution: 1440 px on the longest side of the crop
      const scale = maxSide / Math.max(vb.width, vb.height);
      const width = Math.max(2, Math.round(vb.width * scale));
      const height = Math.max(2, Math.round(vb.height * scale));
      const span = gifSpan();
      const start = span.start;
      const length = Math.max(0, span.end - span.start);
      const frameCount = Math.max(1, Math.round(length * fps));
      const totalCs = Math.max(1, Math.round(length * 100));
      const baseDelay = Math.floor(totalCs / frameCount);
      const extra = totalCs - baseDelay * frameCount;

      // Rasterize the static layers once; every frame composites only the moving sprites
      // (and the static overlay) over them, so the field is never re-decoded or re-rasterized
      // per frame.
      const bgCanvas = document.createElement('canvas');
      bgCanvas.width = width;
      bgCanvas.height = height;
      const bgCtx = bgCanvas.getContext('2d');
      await drawSvgToCanvas(backgroundSvg(vb, width, height), bgCtx, width, height);

      let overlayCanvas = null;
      if (overlayName) {
        overlayCanvas = document.createElement('canvas');
        overlayCanvas.width = width;
        overlayCanvas.height = height;
        await drawSvgToCanvas(overlaySvg(vb, width, height, overlayName), overlayCanvas.getContext('2d'), width, height);
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const spriteCanvas = document.createElement('canvas');
      spriteCanvas.width = width;
      spriteCanvas.height = height;
      const spriteCtx = spriteCanvas.getContext('2d');

      // The drawing uses only the eight GIF_PALETTE colours, so a fixed global table
      // reproduces it exactly; no per-frame quantization is needed. A 15-bit LUT (typed
      // array) makes the nearest-colour search run once per cell, shared across frames.
      const writer = GIF.createWriter(width, height, GIF_PALETTE);
      const cache = new Int16Array(32768).fill(-1);

      for (let i = 0; i < frameCount; i += 1) {
        if (cancelRequested) break;
        const t = Math.min(span.end, start + i / fps);
        spriteCtx.clearRect(0, 0, width, height);
        await drawSvgToCanvas(spritesSvg(t, vb, width, height), spriteCtx, width, height);
        ctx.drawImage(bgCanvas, 0, 0);
        ctx.drawImage(spriteCanvas, 0, 0);
        if (overlayCanvas) ctx.drawImage(overlayCanvas, 0, 0);
        const data = ctx.getImageData(0, 0, width, height).data;
        writer.addFrame(GIF.mapFrame(data, width, height, GIF_PALETTE, cache), baseDelay + (i < extra ? 1 : 0));
        if (onProgress) onProgress(i + 1, frameCount);
        await yieldToUI();
      }
      if (cancelRequested) return null;
      return writer.finish();
    }

    function downloadBlob(blob, name) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    async function exportGif() {
      // A second click while exporting is the cancel gesture. Ignore a near-simultaneous
      // double-click on "Save GIF" so a fast click can't immediately abort the export.
      if (exporting) {
        if (Date.now() - exportStartedAt > 250) cancelRequested = true;
        return;
      }
      exporting = true;
      cancelRequested = false;
      exportStartedAt = Date.now();
      // Freeze the drawing at the current instant before we rasterize: otherwise the playhead
      // would keep advancing under the export and the frames would not line up with what was
      // on screen when the button was pressed.
      if (state.playing) stopPlaying();
      const rawName = gifNameInput.value;
      const overlay = gifOverlayCheck.checked;
      const originalText = gifExportBtn.textContent;
      gifExportBtn.textContent = 'Cancel';
      try {
        const bytes = await buildGif(rawName, overlay, (done, total) => {
          gifExportBtn.textContent = `${done}/${total}`;
        });
        if (cancelRequested) {
          flash('GIF export cancelled');
          return;
        }
        const name = GIF.fileName(rawName);
        const span = gifSpan();
        downloadBlob(new Blob([bytes], { type: 'image/gif' }), name);
        flash(`Saved ${name} · ${(span.end - span.start).toFixed(1)} s at 30 fps`);
      } catch (err) {
        if (!cancelRequested) flash(`GIF export failed: ${(err && err.message) || err}`);
      } finally {
        exporting = false;
        gifExportBtn.textContent = originalText;
      }
    }

    /** Wire the GIF panel controls and reassert their startup defaults. */
    function initPanel() {
      gifNameInput.addEventListener('input', renderNameOverlay);
      gifNameInput.addEventListener('focus', () => gifNameInput.select());
      gifOverlayCheck.addEventListener('change', renderNameOverlay);
      gifExportBtn.addEventListener('click', exportGif);
      gifPrePadInput.addEventListener('input', () => sanitizePadInput(gifPrePadInput));
      gifPrePadInput.addEventListener('change', () => {
        gifPrePadInput.value = formatPad(gifPrePadInput.value);
      });
      gifPrePadInput.addEventListener('focus', () => gifPrePadInput.select());
      gifPostPadInput.addEventListener('input', () => sanitizePadInput(gifPostPadInput));
      gifPostPadInput.addEventListener('change', () => {
        gifPostPadInput.value = formatPad(gifPostPadInput.value);
      });
      gifPostPadInput.addEventListener('focus', () => gifPostPadInput.select());

      // Reassert the startup defaults even if the browser restored form state from a previous
      // visit (these are plain form controls, not part of `state`).
      gifNameInput.value = '';
      gifOverlayCheck.checked = false;
      gifPrePadInput.value = formatPad(GIF_PAD_DEFAULT);
      gifPostPadInput.value = formatPad(GIF_PAD_DEFAULT);
    }

    return Object.freeze({ initPanel, buildGif, gifSpan });
  }

  G.export = Object.freeze({ createExporter });
})(globalThis);
