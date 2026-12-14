# `.glt` play file format + field geometry

Milestone 0 spec. Implemented by [`format.js`](format.js) and [`field.js`](field.js);
machine-readable schema in [`schema.json`](schema.json).

Everything here is in **yards**. Nothing in this format knows about pixels.

---

## 1. Coordinate system

```
        y
        ^
        |        goal box (12 yd)      hoop
   26 --+----------------------+---------|--
        |                      |  key arc |
        |     central zone     |  goal arc|
        |      (24 yd)         |          |
    0 --+----------------------+---------|--> x
        0         10          34         46
        <-clear box->
        (10 yd)
```

- **Units:** yards (feet only where a source quotes feet: 4 ft brick, 11 ft hoop).
- **Origin `(0,0)`** at the corner of the playing field at the **clearing end**.
- **`+x` points toward the goal**; **`+y` across the field**.
- The hoop sits **on the goal line**, so the goal box extends *behind* it in `+x`.
- Entities store field units only. Conversion to screen space is the renderer's job
  (`getScreenCTM().inverse()`), never baked into a file.

Why this origin: plays are authored from the clearing end toward the goal, so
increasing `x` is increasing progress, and `x < 10` is the clear box — which makes
"is this a two-point shot?" a coordinate comparison for later rules hints.

---

## 2. Field layouts

The field is data in [`field.js`](field.js) — a layout object the renderer consumes,
never hardcoded SVG paths. There is **one** layout: `usa-4v4-rect`. A league variant
is a data edit (or a new layout object), not a new file format and not a fork.

### `usa-4v4-rect` (the only layout, source-verified)

| Element | Value |
|---|---|
| Field | 46 × 26 yd, origin at clearing-end corner |
| Clear line | `x = 10`, box 10 × 26 |
| Central zone | `x = 10 … 34` |
| Goal line | `x = 34` (goal box is the last 12 yd) |
| Hoop | 6 yd wide, centred on `y = 13`, on the goal line; 3.66 yd (11 ft) apex |
| Hoop posts | `(34, 10)` and `(34, 16)` |
| Front brick | 4 ft (1.333 yd) in front of the hoop → `(32.667, 13)` |
| Reverse brick | 6 yd behind the hoop → `(40, 13)` |
| Key arc | half-ellipse on the 22 ft base, apex on the front brick (bulges into the central zone) |
| Goal arc | half-ellipse on the 22 ft base, apex on the reverse brick (bulges into the goal box) |

The play file stores `length`/`width`, so a 44- or 48-yd league variant is a data
edit. Any resize scales the lines, bricks and posts proportionally.

Derived, not hand-written: `keyArc` / `goalArc` are computed by `halfOval()` from the
base half-width and the apex depth, so each arc lands exactly on its brick. The areas
are 22 ft (7.33 yd) wide on the goal line — 2 ft past each end of the 18 ft hoop — and
share the same two base points; only the apex differs.

### How the field is drawn

The pitch is **white and unlabelled**: black outline, dotted black clear line, the two
arcs, the hoop with end hooks and the two brick dots. No zone tints, no goal line, no
scoring arrow, no text — every colour and every label on screen belongs to a player.
The goal line between the posts is drawn at normal line weight like everything else.
`scene.js` emits geometry only, so `fieldMarkup()` contains no `<text>` at all.

### How recorded keyframes are produced

The editor never stores the pointer stream. A right-drag in build mode is captured into a
buffer (coalesced events, grab offset removed, clamped to the field), and on release
`path.js` turns it into `waypoints`:

- **simplify** — Ramer–Douglas–Peucker at 0.15 yd. A straight drag of 200 samples becomes
  two keys; a corner survives.
- **respace** — only if the simplified path exceeds the remaining key budget
  (`LIMITS.waypoints`), and always by arc length so the shape is kept.
- **time** — each segment gets a share of the duration equal to its share of the length, at
  2 decimals. Times are therefore *not* the wall clock of the drag: a pause while drawing
  does not become a pause in the play. A gesture that moves two objects (an attacker and
  its marking defender) times *both* tracks from the attacker's clock — one sample index,
  one instant — so the pair keeps the relationship it was drawn with; timed independently
  from their own lengths, the two tracks drift apart as they play.
- **duration** — the time spent drawing, clamped to 0.4–3 s, extendable later from the rail.

Keys already inside the new window are replaced, and a track that ends past `duration`
extends the play. Because the buffer starts at the object's pose at the playhead, consecutive
tracks join without a jump.

## Animation groups: which keys are one gesture

A keyframe is optionally a 4-tuple: `[t, x, y, group]`. The group is a small positive
integer that stamps the key as **the start of an animation**. It holds on that entity from
that key until the next stamped key (or its last key), so it is written once per track.

- A solo right-drag writes one stamp; `Option` + right-drag writes the *same* group on the
  attacker and on its defender, which is what makes them one card.
- `trackGroups(play)` is the only reader. Each gesture comes back as
  `{ group, t0, t1, ids, runs }`, where `ids` is ordered attackers-first and `runs` is one
  `{ id, t0, t1 }` per object the gesture moves. The timeline draws a bar per run — that is
  how a paired draw becomes two bars in one column — and the "jump to this animation" click
  is an expression of the same function, so the panel cannot show a track that is not in
  the file.
- Hand-written files and older plays simply omit the fourth element: ungrouped keys are a
  path with no animation, which is exactly what they are.
- The timeline's width, its provisional (hatched) bar while a gesture is being drawn, and
  the playhead are all editor state. None of them is written, and none of them can disagree
  with the file on load: the bars are re-derived from the keys every time.
- The right-click orbit menu writes nothing of its own: choosing *Disc* / *Brick* /
  *Reverse brick* produces one `start` (and, for a keyframed player, a shifted set of keys)
  and a `facing`, exactly as dragging would. The menu is a way to place, not a property of
  the play, so there is no "orbit target" field in the file.

## How markers are drawn and grabbed

`MARKER` holds the only sizes: a player marker is a **1 yd** radius circle and the disc
is **0.5 m** across (radius `0.5 / 2 / 0.9144` ≈ **0.273 yd**) — both multiplied by the
view-only size slider (0.3–1×, 0.05 step, default 0.7). Nothing else is hard-coded.

The **grab area is the drawn shape**, not an inflated blob: the invisible `<circle
class="hit">` / `class="disc-hit">` elements use exactly the drawn radius, and
`pickAt()` in `playmaker.js` resolves a press to the **nearest centre** within that
radius, disc first on a tie because it is drawn on top. Two consequences worth keeping:

- A press just outside a marker selects nothing, so "I clicked near O1" can never nudge O1.
- Paired markers stand 1.4 yd apart and their grab areas touch exactly, so a press on the
  seam goes to the nearer of the two rather than to whichever element happens to be
  later in the DOM.

Fingers get **6 px** of extra reach, converted to yards with the current pixels-per-yard
and applied only for `pointerType !== 'mouse'`, so the target behaves like the drawing on
a mouse and like a finger on a phone. The disc is handed off when a dropped disc is
within one player radius + one disc radius + 0.3 yd of a player's centre — i.e. when it
is touching them.

---

## 3. Play object

```json
{
  "format": "goaltimate-play",
  "version": 1,
  "name": "Clear-side pick and roll",
  "meta": { "author": "…", "notes": "…", "created": "…" },
  "field": { "layout": "usa-4v4-rect", "length": 46, "width": 26, "units": "yd" },
  "duration": 10,
  "entities": [
    {
      "id": "o1",
      "team": "O",
      "label": "1",
      "start": [6, 7],
      "facing": 0,
      "waypoints": [[1.6, 6.5, 7.5], [3.0, 8, 8]]
    }
  ],
  "disc": {
    "states": [[0, "o1"], [1.5, null], [2.2, "o2"]],
    "flight": [[1.5, 6.5, 7.5], [2.2, 16, 13.5]],
    "arc": 1.2
  }
}
```

| Field | Meaning |
|---|---|
| `format` | Magic string, `"goaltimate-play"`. Content sniffing uses this, not the file extension. |
| `version` | Integer. Readers **reject** versions newer than they understand rather than guessing. |
| `duration` | Playback seconds, clamped to `0.1 … 30`. Default `10`. |
| `entities[].start` | Position when no waypoint governs `t`. |
| `entities[].facing` | Degrees clockwise from `+x`, normalized to `[0, 360)`. Sets which side of the player the disc sits on; no arrow is drawn. When a dropped disc snaps to a player, `facing` is rewritten to point at the drop spot, so the disc ends up tangent to the player's circle at the point closest to where it was released. |
| `entities[].waypoints` | `[t, x, y]`, sorted, unique `t`, `t ∈ [0, duration]`. |
| `disc.states` | `[t, entityId \| null]`. `null` = in flight. |
| `disc.flight` | `[t, x, y]` airborne path keyframes. |
| `disc.arc` | Peak loft in yards (`0` = flat line drive). |

### Interpolation contract (implemented in M3, specified here)

- Position at time `t` = interpolation of `start` followed by `waypoints`, in time
  order. **Before the first and after the last keyframe the entity holds still.**
- No waypoints ⇒ the entity is static at `start`.
- **Each segment keeps its own duration.** A player who waits 2 s then cuts for 0.5 s
  moves at correspondingly different speeds; segments are never normalized.
- Between two stops the motion is a **straight line** (`lerpStops`), held flat outside the
  first and last. A curved interpolation (centripetal Catmull-Rom) was in the plan and is
  deliberately *not* implemented: the drawn path is simplified to 0.15 yd before it becomes
  keys, so a curve already reads as a curve from its stops, and bending between them would
  make the drawn line disagree with the stops the file stores.
- If `disc.states` says an entity holds the disc, the disc is drawn at that entity's
  interpolated position. Otherwise interpolate `disc.flight` in a straight line — `disc.arc`
  round-trips but is not drawn yet (a lofted flight is unimplemented).
- **A receiver stands still from the catch on.** Their own keyframes are untouched — the file
  keeps every frame it was given — but the drawn pose caps their local time at the earliest
  time `disc.states` gives them the disc. A player's animation describes the work that got
  them open; carrying on with it after the catch would be a picture of a run nobody made.

### Throws are derived, never stored

There is no `throw` object in the file, and adding one would be a second source of truth.
`disc.states` already says everything:

- Two consecutive **owned** states naming **different** players are a throw from the first to
  the second. A `null` between them is the release, and the throw starts there, not when the
  thrower picked the disc up. A disc put down and picked up again by the same player is not a
  throw.
- `disc.flight` is the airborne path. The editor writes it from the disc's position at
  release (on the thrower's rim, in their facing direction) to the closest tangent point on
  the receiver's rim to where the playmaker dropped the disc (or, if dropped on the centre,
  back toward the thrower), and sets the receiver's `facing` to that contact side. A new throw's
  default duration is the release-to-catch distance at 12 m/s (1 yd = 0.9144 m), snapped to
  0.05 s. A file may carry any path it likes and the loader will keep it.
- So the editor's only write for a throw is `[[t0, null], [t1, to]]` into `disc.states`
  (keeping an existing state at `t0` when it already names the thrower, so a throw from
  frame 0 still opens with an owner). Everything the picture shows about that throw — the
  black box on the disc lane, the dotted line while aiming, the freeze on the receiver — is
  read back out with `throwsIn(play)` and `caughtAt(play)`.

---

## 4. Loader behavior (`normalize`)

The loader treats every file as hostile input. It never throws on a fixable problem —
it fixes, and reports what it fixed.

| Situation | Behavior |
|---|---|
| Not an object / not JSON / wrong `format` | `GltError`, no play |
| `version` > known | `GltError` ("saved by a newer version") |
| Unknown `field.layout` | `GltError` (cannot draw it) |
| `duration` out of range | clamp + warning |
| Unknown top-level key | dropped + warning |
| Entity id malformed or duplicated | entity dropped + warning |
| Missing/absent `team` | `"O"` + warning |
| `start` / waypoint off-field | moved inside by 0.5 yd + warning |
| Non-finite coordinate | waypoint dropped + warning |
| Duplicate waypoint `t` | last one wins + warning |
| Unsorted waypoints | sorted |
| `disc.states` references a missing player | treated as in flight + warning |
| First `disc.states` entry after `t = 0` | extended backwards to `t = 0` |
| No `disc` at all | disc starts with the first O player |

Hard caps: 20 entities, 200 waypoints per entity, 400 disc states, 80-char name,
4-char label, 280-char text fields, field 10–200 yd per side.

### Output

`serialize(play, { pretty })` emits keys in a fixed order with numbers rounded to 2
decimals, so **the same play always produces byte-identical output** — the example
play is ~1.1 KB compact. That determinism is what makes the share-link hash and the
"same play ⇒ same GIF" guarantee possible.

---

## 5. API

The page loads four **classic** scripts in dependency order — no ES modules, so
`index.html` works when opened straight from disk (`file://`) with no server:

```html
<script defer src="field.js"></script>     <!-- window.Goalty.field -->
<script defer src="format.js"></script>    <!-- window.Goalty.format -->
<script defer src="scene.js"></script>     <!-- window.Goalty.scene -->
<script defer src="playmaker.js"></script> <!-- window.Goalty.app -->
```

```js
const { FORMAT, VERSION, LIMITS, GltError,
        createPlay, normalize, serialize, parse, validate,
        poseAt, throwsIn, caughtAt, trackGroups, nextGroup } = Goalty.format;
const { getLayout, layoutForField, fieldRef, clampToField,
        isInsideField, zoneAt, LAYOUT_IDS } = Goalty.field;
const { fieldMarkup, discMarkup, entityMarkup, viewBoxFor, sceneTransform } = Goalty.scene;
```

- `parse(text) → { play, warnings }` — throws `GltError` on unusable files.
- `normalize(obj) → { play, warnings }` — same, from an object.
- `serialize(play, { pretty }) → string` — deterministic JSON.
- `poseAt(play, t) → { entities, disc }` — everything drawn at time `t`, with receivers
  frozen at their catch. This is the one function the renderer poses with.
- `validate(any) → { ok, errors, warnings, play }` — never throws.
- `createPlay(name) → play` — the 4v4 lineup on the rect layout: exactly four offense
  (`o1`–`o4`) and four defense (`d1`–`d4`). The app never adds or removes players, so the
  roster is always 4 v 4; the format itself still allows up to `LIMITS.entities`.
  The starting set hugs the goal rather than the clear line, in screen terms (the goal is at
  the bottom, so north is up-field): `o1` 5 yd north of the front brick; `o2` 1 yd north of
  the goal line and 2 yd outside the left pole; `o3` 1 yd past the goal line and 2 yd outside
  the right pole; `o4` 1 yd south of the reverse brick. `o1`, `d1` and `d4` sit on the centre
  line. Each `dN` stands exactly one marker diameter (1.4 yd) from its attacker, on the line
  back to whatever is behind them — the reverse brick for `d1`, the nearer pole for `d2` and
  `d3`, straight back along the centre line for `d4` (which leaves it 0.4 yd past the reverse
  brick). The pair touches without overlapping, and the defender is on the side the goal is
  nearest. `o1` faces 90° so the disc it carries does not land on the marking defender.

- `layoutForField(field) → layout` — geometry for a play's own `length`/`width`
  (the clear box and goal box keep fixed depths; extra yards join the central zone).

`format.js`, `field.js` and `scene.js` are DOM-free, so the same code runs in the page
and in the test suite. `scene.js` only ever returns markup strings — the page assigns
them to `innerHTML` once per field change and then mutates marker transforms during
drags.

**The no-server rules** (enforced by `file://`, worth not forgetting):

- No `import` / `export`, no `<script type="module">` — browsers fetch modules with a
  CORS check, and a `file://` document's origin is opaque. Classic `<script src>` is not
  CORS-checked and works fine.
- Never `fetch()` or XHR a local file — load plays through `<input type="file">` +
  `FileReader` (M5). This is also why the browser test page skips the eight tests that
  read the example `.glt`.
- `localStorage` is a Firefox-only luxury on `file://` (Chrome denies it) — plays are
  saved as files, never as browser storage.
- Workers must be created from a `Blob` URL, not a `file://` path (M6's GIF encoder).

---

## 6. Testing

```bash
cd goalty-plays && ./test/run.sh          # 70/70, no installs, no server
```

`test/run.sh` uses the JavaScriptCore shell built into macOS
(`/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc`) and falls
back to `node` (via a shim that supplies `load`, `print`, `readFile`, `quit`). Force one
with `ENGINE=node ./test/run.sh`; `npm test` runs the same script.

The suite is classic scripts, like the app, so it also runs **in a browser with no
server**: open `test/index.html` straight from disk. There the eight tests that read
`examples/clear-side-pick-and-roll.glt` report themselves as skipped (a browser can't
read local files); `./test/run.sh` runs all 70.

`test/harness.js` is ~210 lines with zero dependencies: `test`, `assert.ok/equal/
deepEqual/throws/match`, and the runner. `test/env.js` is the only engine-aware file
(logging, UTF-8 byte length, fixture reading, exit codes).

`test/path.js` is a pure module of its own — simplify, resample, arc length — because
"how far has this gesture gone" is the clock every recording uses, and a clock is easier to
argue with than to test around. `test/throws.test.js` covers the derived-throw contract:
hand-off, release in between, pickup-is-not-a-throw, three in a row, the earliest catch, the
draw-time freeze, the negated group ids that keep throw boxes out of the gesture namespace,
and a round trip through `serialize`/`parse`.

Milestone 1 adds `test/scene.test.js`, which renders the field and asserts: no
`NaN`/`undefined` in any attribute, both arcs reach their brick exactly without
widening, the field markup carries no text and no zone tints, only the goal line is a
hoop (no full-width goal line), and entity labels are escaped.

Milestone 0 acceptance: [`examples/clear-side-pick-and-roll.glt`](examples/clear-side-pick-and-roll.glt)
is hand-written, loads with **zero** warnings, round-trips through
`serialize → parse` with `deepEqual` equality, and repeated re-serialization is
byte-stable.
