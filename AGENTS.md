# MissionViz — AGENTS.md (compressed project context)

## Agent & Git Workflow
- Work by creating subagents based on tasks given.
- Use git to commit, create branches, and manage changes.
- Recompile the Docker image after UI or static changes so the website can be checked (see Run/test/package: `docker build` + `docker run` here, rootless podman on machines without a docker daemon).
- Check the running app in a real browser via the **browse** CLI / opencode MCP (Firefox WebDriver BiDi) — see the Browser checking section below.
- Keep responses concise with no extra text.

Open-source post-processing workbench for Earth-vehicle recordings:
**one data file → FastAPI server → webapp** (3D globe via CesiumJS + linked 2D/3D
plots via Chart.js/custom canvas + parts/topics timeline + events), packaged in a
container. Post-processing only — no simulation, no live streams, no control.

## Repo layout

```
├── Dockerfile / docker-compose.yml   # python:3.14-slim + vendored Cesium 1.148.1 / Chart.js 4.6.3 / Leaflet 1.9.4 (npm at build time)
├── requirements.txt                  # pinned: fastapi 0.165.2, uvicorn[standard] 0.55.0, numpy 2.5.5, rosbags 0.11.11, lz4 4.4.5, httpx2 2.18.0, pytest 9.2.0
├── AGENTS.md                         # this file
├── .opencode/skills/missionviz/SKILL.md  # data-processing structure + UI style guide (see screenshot-derived rules)
├── .github/workflows/ci.yml         # pytest matrix + JS syntax check + image build
├── .github/workflows/doc-images.yml # recompute docs/images on push + auto-commit [skip ci]
├── backend/                         # the FastAPI server (1st level)
│   ├── main.py                      #   routes + static mounting; loads the bag into a BagReader
│   │                                #   instance (missionviz/reader.py) and serves the frontend from it
│   ├── encode.py                    #   binary wire envelope (uint32 header len + JSON header + raw f8 columns)
│   ├── cache.py                     #   LRU for parsed windows
│   └── watcher.py                   #   .bag file watcher: reload + diff + SSE broadcast
├── frontend/                        # the webapp (1st level; served at / and /static/*)
│   ├── index.html                   #   shell: topbar(menus+transport+rate/mode), sidebar(right), viewports, timeline, 28px bottom status
│   ├── style.css                    #   themes via CSS vars on <html data-theme="light|night">
│   ├── package.json                 #   {"type":"module"} so `node --check` parses the modules as ESM
│   └── js/                          #   frontend as ES modules (no build step; recursive node --check)
│       ├── main.js                  #   entry/orchestrator only: boot + sets state.inspector targets (Settings menu, tabs, time, panes)
│       ├── api.js                   #   the ONLY backend import path (fetchCatalog, loadSeries/loadAllSeries, reloadBag, watchBag, uploadBag, downloadBag)
│       ├── state.js                 #   shared mutable `state` + helpers (colors, topics, shapes, hints)
│       ├── clock.js                 #   master clock, tick, seek, HUD overlay
│       ├── timebar.js               #   bottom timeline: object/topic rows, segments, event sublevels, time zoom/selection + time/part/topic inspector UIs
│       ├── timeline_map.js          #   pure piecewise time↔pixel map for compact periods (node-tested)
│       ├── tabs.js                  #   view tabs (tab bar, mviz-tabs persistence, YAML view-config import/export, tab props UI)
│       ├── panes.js                 #   pane grid, split/close, float/dock, drag&drop of topics onto panes
│       ├── selection.js             #   part selection / follow / camera modes / entity visibility
│       ├── ctxmenu.js               #   right-click context menu (+ color picker rows)
│       ├── settings.js              #   settings DISPATCHER only: renderProperties() switches state.inspector.kind → owning module
│       ├── general.js               #   general config UI (inspector kind "general", via Settings → General settings)
│       ├── activitybar.js / trajectory.js / matrixview.js / messageinspect.js / topicinspect.js
│       │                            #   bag status, complex-type consumers, matrix tables, one-message and full-topic inspection
│       ├── watch.js / reload.js     #   ⟳ button + auto-refresh wiring; in-place data swap on reload
│       ├── exportpane.js            #   PNG/JPG/CSV + 2D SVG + exact current-scene 3D vector SVG
│       ├── docshots.js              #   deterministic UI states for docs screenshots (window.MV.docShots)
│       ├── menubar.js / theme.js / toolbar.js  # menus, top transport/rate/mode, bottom theme/status + File>Open
│       ├── view3d.js / plot2d.js / plot3d.js   # pane modules (Cesium globe / Chart.js 2D / custom 3D)
│       ├── timeutil.js / cammath.js / yaml.js  # pure modules (node-tested); plotting helpers stay DOM/Cesium-free
│       └── plotting_tools/          # one folder per view type; each tool class owns render + its settings UI (props)
│           ├── plotting_tool.js     #   PlottingTool base + shared options + ParaView transfer-function editor
│           ├── colormap.js          #   pure transfer functions/ranges/interpolation/scalar-bar primitives
│           ├── scene.js             #   shared Canvas2D primitives + vector SVG serializer
│           ├── plot2d/plot2d.js     #   Plot2DTool (curves/xy/limits + scalar-bar plugin + props)
│           ├── plot3d/plot3d.js     #   Plot3DTool (interaction/limits3/props + retained-scene redraw)
│           ├── plot3d/plot3dmath.js #   pure limits/ticks/rotation/perspective/cube-hull math
│           ├── plot3d/scene3d.js    #   pure matplotlib-style cube/axes/data/legend scene builder
│           └── mapview/view3d.js    #   class MapViewTool (globe; Cesium)
├── generator/                      # MissionViz-Generator submodule (rosbag generation system)
│   ├── missionviz/                 #   user-facing module: model.py (data classes), rules.py (Rule
│   │                               #   hierarchy), orchestrator.py (fail-fast MissionVizOrchestrator),
│   │                               #   translator/ (Rosbag builder + write_bag dict writer — the
│   │                               #   rosbag-writing code), reader.py (the reader.py system:
│   │                               #   read_bag / Recording.from_bag import API + BagReader, the
│   │                               #   shared lazy serving reader instance the backend uses)
│   ├── missionviz_msgs/            #   message DEFINITIONS package: msg/*.msg (RecordingMeta, Segment,
│   │                               #   Event, TopicInfo, EphemerisSample, RelativeState, Object,
│   │                               #   TopicList), types.py (TypeStore registration), matrix.py
│   │                               #   (label convention + reader decode), bagio.py (shared constants)
│   └── cases/launch/               #   demo generator: make_bag.py + write_demo_bag.py
│                                       #   + invented-ascent-multipart.bag (committed demo
│                                       #   recording — the app's default bag)
├── scripts/make_doc_images.py        # regenerates docs/images via Playwright (CI runs it on master/main push)
├── scripts/doc_images_manifest.json  # shot names, stable filenames, viewports, themes, captures, renderer needs
├── scripts/requirements-docimages.txt # pinned Playwright/Chromium for doc images
├── tests/test_api.py                 # pytest: bag API tests (TestClient) — windows, decimation, ETag/304, upload/reload/watch
├── tests/test_ui_contract.py         # pytest: requirements contract (DOM/CSS hooks, JS exports, routes, packaging, CI wiring)
├── tests/*.test.mjs                  # node suites: colormap, buildings, frontend_units, timeline_map,
│                                     # yaml_roundtrip, trajectory, tf_tree, plot3d, labelarrow,
│                                     # matrix_raw_frontend, theme_export, timebar_regressions
├── docs/README.md                    # documentation home / audience index
├── docs/user-guide.md                # stable user-guide landing
├── docs/wiki/                        # 12 task pages + trajectory/TF/compact-time deep dives
├── docs/developer-guide.md           # architecture/API/testing + doc-image automation
├── docs/requirements.md              # full requirements checklist → which test/CI job verifies each
└── docs/                             # current schemas + historical spec.md/repo-skeleton.md + feature-status.md
```

## Data model — ROS1 `.bag` recordings (schema 3.0-bag, object-based), via `missionviz_msgs`

One `.bag` file = one recording (the demo lives at `generator/cases/launch/invented-ascent-multipart.bag` in the MissionViz-Generator submodule; ROS1 v2.0, lz4 chunks,
read/written with the pure-Python `rosbags` library — no ROS install). Format guards
refuse files that are not MissionViz recordings with a clear error (the /mviz/meta
connection md5 must match the current RecordingMeta definition, and /mviz/objects must
exist).

```
/mviz/meta                 missionviz_msgs/RecordingMeta  (LATCHED catalog: name, epoch,
                           duration_s, segments[], topics[] TopicInfo — FLAT topic list,
                           no part ownership; TopicInfo carries t_start/t_end, const,
                           interp, max_points and dark — flat float64[] pairs [t1,t2,...]
                           of silent periods whose boundaries must be sample times with
                           no sample strictly between (DarkRule at generation); the
                           catalog JSON exposes "dark" as [[t1,t2],...] when non-empty)
/mviz/events               one missionviz_msgs/Event per event {header.stamp, t, name, kind,
                           shape, color, position_kind, ephemeris, relative} — optional location;
                           shape (circle|square|triangle|diamond|star|cross|pentagon|hexagon) and
                           color (#rrggbb[aa]) style the marker, consistent per kind group
                           (EventStyleRule); the app seeds evStyle from the bag (user overrides win)
/mviz/objects              TIME SERIES of missionviz_msgs/Object snapshots, written ONLY
                           on state change (born/label/parent/state/geometry — one message
                           per object per change, NOT per position update): {header, id,
                           label, parent (OBJECT tree, NOT the TF tree), state
                           (ACTIVE/DEACTIVATED/IDLE — idle = alive but not
                           drawn; catalog objects[].idle = [[t1,t2],...]), 
                           has_geometry, geometry
                           (visualization_msgs/Marker: MESH_RESOURCE file address or
                           CUBE/SPHERE/CYLINDER primitives, RViz-style)} — position is NOT
                           in this message
/mviz/objects/<id>/topics  missionviz_msgs/TopicList {header, string[] topics} — reserved
                           per-object subtopic listing the topic paths CONNECTED to the
                           object (the "network" membership; time-varying; a topic path may
                           appear in several objects' lists)
/mviz/objects/<id>/tf  missionviz_msgs/TFRef {header, string topic} — reserved
                           per-object subtopic: position LINK records (time-varying address
                           of the object's active generated TF topic; "" = none)
/mviz/tf/<id>[/n]    missionviz_msgs/EphemerisSample / RelativeState — GENERATED
                           main-TF topics stored by the module at generate() time (one per
                           position segment), declared in /mviz/meta with full TopicInfo,
                           flagged "generated" + "tf": "main" in the catalog JSON
/mviz/tf/<name>[/n]  same two messages — GENERATED sub-TF topics: frames with NO object
                           of their own (sensors, attachment points), connected to objects
                           through their topics lists; flagged "tf": "sub" in the catalog
<free-form path>           typed series under their OWN structure (e.g. /telecom/link_quality,
                           /propulsion/vehicle/thrust, /electrical/battery_voltage) — NEVER
                           under /mviz/ (reserved namespace; /mviz/tf/ is the
                           system-owned exception for generated TF topics):
                           ephemeris → EphemerisSample,
                           relative_state → RelativeState, attitude →
                           QuaternionStamped, scalars → Float64, matrices →
                           Float64MultiArray, text/consts → String
```

- Objects form their own tree via `parent` — distinct from the position/TF tree (TF edges
  come from RelativeState `reference_id`/`target_id`). Abstract objects (one empty-address
  TFRef record, no main TF) need no position and are never drawn on the map; real objects
  carry position in their generated main-TF topics. `state=DEACTIVATED` kills the object (born = first snapshot, died
  = last deactivation; reactivation clears died).
- Position is stored as **generated topics** under `/mviz/tf/<id>[/n]` (written by
  the module at generate() time, declared in /mviz/meta, served by the reader like any
  stored topic) — NOT virtual topics (that term is reserved for future macro-computed
  topics). The object links to them by address via **TFRef records** on
  `/mviz/objects/<id>/tf`. **The position kind and reference frame may change
  mid-recording** (ephemeris cruise → relative approach → ephemeris departure, reference
  parent may switch too): the module splits the position samples into **segments**
  (contiguous runs sharing kind + reference_id/target_id/frame_type/frame_id) and stores
  one generated topic per segment — `/mviz/tf/<id>` (first), `/mviz/tf/<id>/2`,
  `/3`, … — each with its own message type, plus a link record at each switch time. Every
  sample is stored; kind/reference changes raise no parse error. The catalog carries
  `objects[].tf_segments[]` ({t0,t1,kind,topic,label,...}) and `tf_refs`
  ({t:[...], topics:[addr,...]}); the single-value
  `tf_topic`/`tf_type`/`tf_t_start`/`tf_t_end` describe the FIRST
  segment. Frontend: `trajectory.js` helpers `positionSegments/positionSegmentAt/
  positionRange/hasPosition/segmentTopic`; `adaptCatalog` builds one intrinsic topic per
  segment; the globe track builder loops segments (ephemeris → own series, relative → TF
  graph); `tf_tree.js sampleRec` prefers in-window edges, out-of-window edges only as a
  nearest-window freeze fallback and never override an available absolute attitude.
- **Sub-TFs** (frames with no object of their own) live in the same global `/mviz/tf/`
  namespace at `/mviz/tf/<name>[/n]` — NO object id in the path. The module declares them
  with `MissionObject.add_tf(name, samples, ...)`; they connect to objects through the
  ordinary topics list (`/mviz/objects/<id>/topics`), never through TFRef links, and cannot
  be any object's main TF (a parse error if attempted). A real object = an object with a
  main TF; objects may carry several TFs (one main + any number of sub-TFs); abstract
  objects may connect sub-TFs too. Sub-TF relative positions may reference an object id OR
  another sub-TF name. Catalog: generated TF topics carry `"tf": "main"|"sub"`; object
  entries list `sub_tfs: [{path, name}]`. Frontend: `trajectory.js` helpers
  `subTfFrames/findSubTfFrame/subTfSegmentAt`; `tf_tree.js buildTFTree` registers sub-TF
  frames as graph nodes (lifetime = their topic windows); the globe draws a small point
  marker + HTML name label per frame (owner-colored), resolved through the TF graph,
  hidden while the owner is idle/dead/out of lifetime. Rules: `TFRule` (name validity +
  global uniqueness), `PositionRule` extended to sub-TF samples.
- User errors found in the bag are never corrected: each is reported as a plain-text line
  in `catalog.parse_errors` (shown in the permanent Console tab) and the offending
  information is ignored (unknown parents, parent cycles, connections to undeclared
  topics, invalid state, TF links to undeclared/non-position topics, unlinked
  generated topics, unsupported geometry, reserved-namespace or undeclared topics, ...).
- The public [MissionViz-Generator](https://github.com/WyllDuck/MissionViz-Generator)
  submodule at `generator/` is the standalone rosbag generation system, two packages:
  `missionviz_msgs/` — the message DEFINITIONS (reader side): `msg/{RecordingMeta,Segment,Event,
  TopicInfo,EphemerisSample,RelativeState,Object,TopicList,TFRef}.msg` + `types.py` TypeStore registration
  + `matrix.py` (matrix label convention constants + reader-side decode) + shared constants/helpers
  in `bagio.py`; and `missionviz/` — the user-facing generation module: `model.py` data classes,
  `rules.py` Rule hierarchy, `orchestrator.py` (fail-fast `MissionVizOrchestrator`), and
  `translator/` holding ALL the rosbag-writing code (`rosbag.py` append-style builder + writer-side
  helpers `build_msg`/`matrix_fields`/`cdr`/`ros1`; `bagio.py` `write_bag(path, rec_dict)` +
  recording-level field builders), and `reader.py` — the reader.py system: `read_bag(path)` parses
  a .bag back into the recording dict (byte-identical read→write round-trip), `Recording.from_bag()`
  builds the model classes, and `BagReader` is the shared lazy serving reader — the instance
  `backend/main.py` loads the bag into and serves the frontend from (catalog + objects + events
  eagerly, series windows and raw message text lazily). Writer-only code never lives in
  `missionviz_msgs` — the app imports only definitions-side modules from there. The demo cases live at
  `generator/cases/launch/` (`make_bag.py`
  + `write_demo_bag.py` + `small_launch_example.ipynb`). The app imports `missionviz_msgs` from
  the submodule (`backend/__init__.py` puts `generator/` on `sys.path`); generation itself is
  standalone.
- Initialize the submodule with `git submodule update --init generator`, then regenerate
  with `python generator/cases/launch/make_bag.py`. The writer publishes atomically, so the active bag can
  be picked up with the bottom ⟳ button or auto-refresh/watch; restart for `MVIZ_BAG`/startup
  changes or if watching/reloading is disabled or fails. `POST /api/recording` swaps an
  uploaded bag in memory. Bag path override: `MVIZ_BAG` env var.

The catalog JSON served to the browser (`GET /api/recording`) has the shape
`{schema_version: "3.0-bag", name, epoch, duration_s, events, segments, topics[] (flat,
incl. generated TF topics flagged "generated" + "tf": "main"|"sub"),
objects[] (with connected topic paths + connections time series + geometry + generated
tf_topic + tf_segments[] + tf_refs link series + sub_tfs[] + idle periods), parse_errors[]}` — **without series**; series arrive per topic as binary
column envelopes (see below). The browser adapter (`adaptCatalog` in `js/api.js`) maps this
to the internal part-shaped model: `rec.parts` = objects, `part.topics` = [intrinsic
main-TF segment topics FIRST (one per `tf_segments` entry)] + connected topics (incl.
sub-TF topics), `part.sub_tfs` = the object's sub-TF frame list, `topic.name` = full path
(identity), `topic.label` = display name.

## Server API — `backend/main.py` (+ `backend/encode.py`, `backend/cache.py`, `backend/watcher.py`; bag reading via `missionviz/reader.py` BagReader)

| endpoint | behavior |
|---|---|
| `GET /api/recording` | typed catalog (JSON, no series): flat `topics[]` (incl. generated TF topics), `objects[]` (with connected topic paths, connections time series, geometry, generated `tf_topic` + `tf_segments[]` + `tf_refs` links), `events`, `segments`, `parse_errors[]` — the `rostopic list`/`info` equivalent |
| `GET /api/meta` | name, epoch, duration_s, bag, n_objects, n_topics, n_events, n_errors |
| `GET /api/topics/<path>?t0&t1&max_points` | windowed series (`rostopic echo` equivalent): binary envelope = uint32 LE header length + JSON header + raw little-endian f8 column buffers; complex types add per-sample JSON `string_columns` + `wire_version: 2`; String topics as small JSON. Serves the generated object position topics `/mviz/tf/<id>[/n]` (one per position segment) like any stored topic. Server-side windowed read + stride decimation to `max_points` (default 2000), LRU-cached; ETag includes topic/type/wire version for complex responses + immutable Cache-Control |
| `GET /api/topic-text/<path>` | every raw ROS message on a topic as deterministic undecimated plain text (raw inspector tab) |
| `GET /api/topic-message/<path>?t=<s>` | one complete raw ROS message at an exact bag timestamp; 404 when none matches |
| `GET /api/recording/bag` | download the current .bag |
| `POST /api/recording?filename=x.bag` | raw-body .bag upload (File > Open), swaps the active recording; 400 on invalid |
| `POST /api/reload` | re-read the active .bag from disk (toolbar ⟳); returns a diff: added/removed topics + per-topic t0/t1/message-count/ROS-type changes + schema version |
| `GET /api/watch` | SSE stream; pushes `event: bag` with the same diff when the .bag file changes on disk (backend/watcher.py polls md5/mtime/size every 2 s; notebook-recompute workflow) |
| `GET /` + `/static/*` | webapp; Cesium/Chart.js/Leaflet vendored under `frontend/cesium|chartjs|leaflet` (gitignored, built into the image) |

Frontend: `js/watch.js` wires the ⟳ button (POST /api/reload → `reloadData()` in `js/reload.js`)
and the auto-refresh toggle (`mviz-autorefresh`; on a `bag` SSE event the data is swapped
**in place** — no page reload). `reloadData()` re-fetches the catalog + all series, swaps
`state.rec` after series are attached (no half-loaded ticks), clamps the time window to the
new duration, drops selections/pins/HUD picks whose topics vanished, re-resolves pane
series/axes/xy against the new catalog, then rebuilds timeline/panels/viewports — pane
layout, plots, selections, theme all survive. Diff shown as a toast; with auto off the ⟳
button gets a badge. Point the container at a notebook-written bag with the `MVIZ_BAG` env
var or the `./generator/cases/launch` compose volume. **Write bags atomically** (the `Rosbag`
builder does: tmp file + `os.replace`), so the watcher never reads a half-written bag.

Frontend: `main.js` fetches the catalog, then `api.js loadAllSeries()` fetches every topic's
series (binary/JSON → typed arrays and the shared `series` shapes: `{t,v}` / `{t,lat,lon,alt}` /
`{t,q:[[w,x,y,z],...]}` — **quaternion rows are [w,x,y,z]; Cesium.Quaternion's constructor is
(x,y,z,w), so always convert with `new Cesium.Quaternion(q[1],q[2],q[3],q[0])`** — plus trajectory/relative-state and matrix rows). `adaptCatalog` (api.js) maps the object-based catalog
to the internal part-shaped model (`rec.parts` = objects; `part.topics` = intrinsic position
topic first + connected topics; `topic.name` = full path identity, `topic.label` = display name;
shared topics are fetched once per path and shared). Downstream modules consume one
catalog/series model; display sites render `topicLabel()`/`refLabel()`.

## Frontend architecture — ES modules in `frontend/js/` (loaded by `index.html` as `<script type="module" src="/static/js/main.js">`, assembled in `main.js`)

- `state` (in `state.js`) holds everything: rec, epoch, panes, selection, timeSel (rubber-band period),
  tView (zoomed time window), pinned, overrides (color/units per part|topic), contracted parts,
  partVis, showGraticule, terrainOn, infoLayers, compactTL, theme, mode/rate.
- **Panes** (`state.panes`, grid in `#viewports`): `type: "globe"` (Cesium viewer) or `"plot"`.
  `renderViewports()` tears down and rebuilds all panes (destroys viewers/charts) — called on
  split/close/revert/drop. Plot pane = one Chart.js line chart (`buildPlotInto`).
- **View tabs** (`#tabbar`, grid row 2): `state.tabs[]` = `{name, color, panes[]}`; `state.panes` IS
  the active tab's array (never reassign it — mutate in place with splice; `switchTab` re-points it).
  New tabs are EMPTY (no 3D view; the empty area accepts topic drops) and are inserted BEFORE the
  permanent **Console tab** (rightmost, non-closable, excluded from mviz-tabs/YAML persistence;
  works as an operation terminal — timestamped log of recording loads, ⟳ reloads, disk-change
  watches, uploads, view-config ops and failures via `consoleLog(kind, text)`, sessionStorage
  `mviz-console-log` — plus the `catalog.parse_errors` plain-text report with an error-count
  badge — `js/console.js`).
  Name/color edited in the settings panel ("View tab" section). Persisted in `mviz-tabs`; File ▸
  "Save view config" exports one YAML file (`tabs:` list, one entry per tab) via `tabs.js toYaml`.
  The bar hides its scrollbar (`scrollbar-width: none`); the mouse wheel scrolls it laterally and
  the active tab is kept in view (`renderTabbar` in `tabs.js`).
- **Timeline** (`#timeline`, bottom) owns the objects/topics list: sticky rows time/segments/events,
  then object rows (contract chevron, visibility checkbox, name = select/follow; object-tree
  depth indentation) and topic rows (draggable onto panes, lifetime line + data-point dots,
  right-click context menu). Each object lists its intrinsic position row (tagged `obj`) first,
  then its connected topics — **the same topic path can appear under several objects**
  (shared connections).
  **Topic multi-selection** (Excel-style): circle indicator left-most in every topic row —
  circle click = toggle in/out; row click = select only that one; ctrl/cmd+click = toggle;
  shift+click = range from the anchor (`state.topicSel` Set of `part|topic` keys,
  `state.topicSelAnchor`). The `X/Y` selected/total counter (`#tl-selcount`,
  `updateTopicSelClasses()` in `timebar.js`) is the **left-most bottom-bar item**;
  density pills are on the bottom bar's right. Dragging one of several selected
  topics carries the whole selection (`application/x-mviz-topics` payload) → drop on a pane
  auto-plots it: 1 topic vs time, 2 topics X-vs-Y (`pane.mode="xy"`, `pane.xy` in `plot2d.js`),
  3 numeric topics → 3D plot (`dropSelectionOnPane` in `panes.js`). Multi-topic drag order is
  recording/timeline order, not circle-click order; sequential individual drops use drop order.
  The TIME row's left column is only a **topic filter search bar** (`#tl-search`, `mviz-search`);
  no "TIME" text or counter remains there. Topic-dot stride uses visible-window loaded/retained
  samples and lane width; crowded runs become non-interactive bars and separate into clickable dots
  on zoom. Dots have no value-hover tooltip: clicking one selects exactly one ROS message for the
  copyable Settings inspector, replacing any previous message selection. Topic multi-selection and
  single-message selection are independent interactions.
  Compact periods use `timeline_map.js` (pure, node-tested) as one piecewise time↔pixel map for
  every geometry and mouse inversion. Left-click a selected period for Compact/Expand/Remove;
  right-click toggles `collapsed` while retaining the record. Records persist per tab in
  `compactPeriods` and config-v2 YAML. **Compact playback does not freeze the clock or playhead**:
  only automatic recentering of the visible time window is suppressed around active compact
  geometry, with no delayed catch-up jump; explicit seeks still work. This is distinct from pause,
  FRZ camera freeze, and TF/lifetime sample clamping. The playhead **auto-centers** the time window
  while playing/seeking (`centerTimeView` in `clock.js`, clamped at 0/end) and carries a **time
  pill** (`#ph-time`, `T+…s`, clamped into the lane); ⏮/⏭ skip buttons (prev/next event or segment
  boundary, `timebar.js prevMarker/nextMarker`) live in the **top transport** between Start and Play/Next/End;
  the full order is **Start → Previous → Play/Pause → Next → End → Loop**, followed by Rate and Mode.
  Start/End respect `state.timeSel`; Loop toggles Loop/Once and syncs `#btn-loop[aria-pressed]` with
  `#sel-mode` (Backwards remains available there). **Space** toggles Play/Pause via shared
  `togglePlayback()` except in inputs/selects/buttons/links/editable content (native keyboard behavior
  is preserved there). `state.playing` records intended state; `renderViewports()` captures the old
  clock before teardown and `rewireClock()` restores it, so pause survives settings/bag rebuilds.
  Buttons are wired in `toolbar.js`; previous/next are
  enabled in `updatePlayhead`. Time-axis labels use a pixel-aware step (`niceStep(w, laneW/w)`),
  suppress labels inside compact zones, and enforce pixel spacing so they never overlap; the
  toolbar wraps (`#toolbar { flex-wrap: wrap }`, topbar row `minmax(34px,auto)`) so
  transport/rate/mode are never clipped. The **28 px bottom status bar** keeps Playing/Paused, `T+`,
  current rate, and mode left-aligned in `#status` (truncated on narrow windows), with theme/reload on the right.
  The bright bag pill (`activitybar.js`) shows current/changed/error/reloading with ellipsis and a dot-only
  <800 px fallback; `#btn-refresh` swaps its arrow for a square while `:active` or `.busy`.
  Segment clicks store `timeSel.name` (shown as the highlight label on plots).
- **Inspector = single target, dispatched**: `state.inspector = { kind: "general"|"tab"|"time"|"part"|"topic"|"pane" }`.
  `settings.js renderProperties()` only switches on the kind and delegates — general sections
  (`#sec-general`) are visible only for "general" (**Settings → General settings** selects it and
  un-minimizes the sidebar; the old top brand/logo is removed); tab → `renderTabProps` (tabs.js); time → `renderTimeProps`
  (timebar.js; TIME row click selects it, the ▾ chip toggles compact); part/topic →
  `renderPartProps`/`renderTopicProps` (timebar.js); pane → `pane.tool.props(el)` — the plot
  tool's own settings UI in its file under `plotting_tools/`.
- **Plot tools** (`plotting_tools/`): `panes.js` maps pane type → tool class
  (`TOOLS = { plot: Plot2DTool, plot3d: Plot3DTool, globe: MapViewTool }`) and does
  `p.tool = new TOOLS[p.type](p); p.tool.render(body)`. Base `PlottingTool` holds `this.api`
  (api.js — no other module calls `/api/` directly, contract-tested) + shared view options
  (export PNG/JPG/CSV/SVG, selMode filter-vs-highlight with segment-name shade, showEvents,
  axis limits auto-vs-fixed per tool, ParaView transfer-function color mapping). NOTE:
  `plotting_tool.js` must stay acyclic at eval time (subclasses do `class X extends PlottingTool`)
  — it statically imports only api.js/state.js/pure colormap helpers and lazy-imports
  panes.js/exportpane.js inside handlers.
  Interactions: wheel scrubs time over lanes (list scrolls over the `.tl-label` column),
  ctrl+wheel / ctrl+drag zooms the time window, drag = rubber-band select a period
  (`state.timeSel`, editable in the toolbar, playback loops inside it), click = seek,
  dblclick = focus selection / reset. Segments: click = select period, dblclick = focus.
  Compact mode (`toggleCompact`, persisted `mviz-compact`) hides part/topic rows, keeps
  time/segments/events.
- **3D plot retained scene**: `plot3d.js` owns pointer/wheel/reset interaction and `_draw3d()`;
  `plot3dmath.js` computes padded limits, nice ticks, perspective, twelve cube edges, projected
  convex hulls, and outer emphasized axes; `scene3d.js` returns plain primitives for shaded back
  panes/grids, boundary ticks, topic names/units, trajectory, depth-sorted points, events/current
  ring, and scalar bar. `scene.js` paints the same primitives to canvas and SVG. **SVG export must
  call `_draw3d()` and `sceneToSvg()`** — never revive the old fixed 900×560 flat 3D chart. Tick
  labels thin on edge-on axes. A visible scalar bar reserves a wider right camera margin and a
  separate axis-label boundary so titles/ticks cannot collide with the legend. Pointer capture
  replaces leaked window drag listeners.
- **Globe pane** (`initGlobeInto`): per object with a position topic (intrinsic generated
  `/mviz/tf/<id>[/n]` main TF preferred) — track polyline, marker point+label, 3D model from
  the object's **visualization_msgs/Marker geometry** (`buildMarkerModel`: CUBE→box,
  SPHERE→ellipsoid, CYLINDER→cylinder, MESH_RESOURCE→Cesium model (glTF/GLB only; STL/DAE
  addresses are stored but need external conversion), dimensions = marker.scale ×
  `MODEL_SCALE=100` display exaggeration, marker pose offset in the body frame, marker color
  unless the user overrode the object color), orientation = TF-graph pose for relative
  objects, else the intrinsic snapshot attitude (EphemerisSample.orientation, absolute
  ECEF — `partAbsoluteQuat` in state.js). Sub-TF frames get a small owner-colored point
  marker (CallbackProperty, undefined outside the owner's lifetime) + an HTML name label
  in `updateLabelOverlay`, positioned by `subTfCartesian` (ephemeris segments sample their
  own series; relative segments compose through `pane.tfModel`, which `framePoseAt`
  feeds with sub-TF absolute poses),
  invisible fat hit-polyline for hover (`_isHit`). Objects whose position is a
  RelativeState (tf_type `relative_state`, e.g. electronics_bay/antenna) are
  drawn through the functional TF graph (`tfGraphCartesian`: parent pose ∘ relative
  transform) — track, marker, model, and label like any positioned object. Hover
  track/marker/timeline row cross-highlights (`setHoverPart`). Camera modes per pane
  (`applyCamera` in `selection.js`; FIT/FRM/ATC/FRZ buttons in `panes.js`; full UI in the globe pane's
  props in `view3d.js`): `free` (independent world camera used by Home/Top), `follow` (orbit:
  `viewer.trackedEntity = followEnt`), `frame` (FRM — rigid in the anchor's ENU frame), `attach`
  (ATC — rigid in the anchor's **body frame** via the TF-graph pose or the intrinsic
  attitude quaternion, so the camera turns with the object), `frozen` (FRZ). Home's house/**Iso** button calls `releaseCamera()` (clears follow
  state and resets `lookAtTransform(Matrix4.IDENTITY)`) then `frameIsometric()` (bounding sphere,
  45° heading / −35.264° pitch). Per pane also `camAttach` (the specific object to follow,
  default = selection), `camLookAt` (position stays on the anchor, orientation points at a second object)
  and `camRot {on,h,p,r}` (fixed rotations relative to the view direction, usable standalone).
  `selectionPoints`/`partPositionAt` **clamp t to the position topic's [t_start,t_end]** — following survives
  playback past a dead part's last sample. FIT button fits the selection.
  NED widget canvas bottom-left of each globe pane (`drawNED`, uses camera **viewMatrix** rotation);
  clicking opens an NED/ENU/ECEF chooser menu rather than cycling directly.
  Layers: graticule, terrain (ArcGIS WorldElevation3D, default on when online, ellipsoid fallback
  offline), six hardcoded whole-ellipsoid info-layer tint shells driven by earth topics (`LAYER_STYLE`).
- **Globe label overlay** (`updateLabelOverlay` in `view3d.js`, `.globe-labels` HTML + SVG): crisp
  vector labels (the Cesium label texture pixelates). **Object tags are rectangles with bold upright
  white letters; event labels are parallelograms with a darker outline and italic white letters**
  (`labelBoxPoints`/`darkenColor`/`LABEL_SLANT` in `labelarrow.js`; box drawn as an SVG polygon, text
  as HTML measured with canvas `measureText`). Arrows use only H/V/45° segments with a diamond tip and
  attach to the slanted edge (`boxEdgeAnchor(..., slant)`); `arrangeLabels()` declutters automatically,
  dragged labels persist (`mviz-labeloff` globe / `evLabelOff` tab config), double-click resets.
  Off-screen/occluded anchors are skipped. Event controls (master toggle + per-kind tree) live ONLY in
  each pane's "Events in this view" props section (`eventTreeHtml`/`wireEventTree`, per-pane `evSel`);
  toggles redraw in place via `refreshEventViews()` — never `renderViewports()` (would reset the camera).
  2D plots additionally offer a **display** select (`#pp-evdisplay`, pane field `evBars`, persisted in the
  tab config): vertical lines (default) or **horizontal event bars** — kind-colored named bars auto-arranged
  in rows (`arrangeLabels` with extended `distances` so dense clusters never stack) with label-style arrows
  (`arrowPath`/`boxEdgeAnchor`/`diamondPoints`) to each event's exact time. Timeline event markers/names
  carry NO `title` tooltips (old tag method removed; click seeks, right-click opens shape/color).
  Globe PNG/JPG exports composite these DOM overlays + the NED widget onto the WebGL capture
  (`drawGlobeOverlays` in `exportpane.js`) — a bare canvas readback loses them.
  PNG/JPG exports are SUPERSAMPLED: `exportImage` re-renders at 2× the on-screen pixel density
  (Chart.js `helpers.retinaScale`, Cesium `viewer.resolutionScale`, `pane._exportScale` for the
  custom 3D plot / 2D canvas globe), capped by `MAX_EXPORT_PIXELS`, all restored in the same turn.
- **Side panel** (right, 380 px): recording info, pinned topics with live values, editable properties of
  the selected part/topic. Color/unit/pin overrides persist; `partVis` and trace toggles are
  session-only. Matrix tables, one-message text, and full-topic raw inspection have their own modules.
- **Clock**: one master viewer drives all; bounds = selection if any (loop stays inside it);
  `onTick` updates HUD, playhead, pinned values, NED, info layers, charts, follow.

### localStorage keys
`mviz-theme` (`system`/`light`/`night`), `mviz-mode`, `mviz-pins`, `mviz-props`, `mviz-collapsed`,
`mviz-layers`, `mviz-basemap`, `mviz-buildings`, `mviz-compact`, `mviz-density`, `mviz-sidebar`,
`mviz-search`, `mviz-evorder`, `mviz-evstyle`, `mviz-evkind`, `mviz-labeloff`, `mviz-ned`, `mviz-autorefresh`,
`mviz-tabs`, `mviz-hud`, `mviz-hudpos`, and
`mviz-hudmin`. The Console tab's operation log lives in **sessionStorage** `mviz-console-log`
(capped at 200 entries; survives the page reload after a bag upload, cleared with the tab's
"clear log" button). View tabs/YAML config v2 also carry per-tab
`compactPeriods` ({id,name,t0,t1,width,collapsed}), per-pane `evSel` (event-visualization
selection, null = all) and `evLabelOff`, plus raw-topic identities, never fetched raw text.
Persistence is deliberate, not universal: `partVis`/trace, rate, graticule/terrain, timeline
visibility, event collapse, HUD expansion, current selections/time, and 3D rotation/zoom are not
generally persisted; manual floating move/resize has caveats. The bottom theme toggle chooses an
explicit effective Light/Dark override and therefore leaves System mode.

### Gotchas (hard-won — do not regress)
- **Quaternion convention**: series quaternion rows are `[w,x,y,z]` (ROS/math order) but
  `new Cesium.Quaternion(x, y, z, w)` takes x FIRST. Always convert with
  `new Cesium.Quaternion(q[1], q[2], q[3], q[0])` (helpers: `tfQuaternion` in view3d.js,
  `partAbsoluteQuat` in state.js). Identity is `new Cesium.Quaternion(0,0,0,1)`. Passing rows
  directly permutes components.
- **Format guards**: a bag whose /mviz/meta connection md5 does not match the current
  RecordingMeta definition, or that lacks /mviz/objects, is not a MissionViz recording —
  BagReader raises a clear ValueError (upload → HTTP 400 with the message).
- **Never write test bags to `generator/cases/launch/`** — tests must use `tmp_path`; the demo bag
  there is the app's default recording.
- Cesium 1.148 does **not** bundle widget CSS in `Cesium.js` — `index.html` loads
  `Widgets/widgets.css` explicitly (CDN fallback for local dev).
- A destroyed viewer's `.clock` getter **throws** — wrap in try/catch and detach the tick handler
  before `viewer.destroy()` (see `renderViewports`).
- `renderViewports()` tears down the `initializedPanes` registry, not only current `state.panes`:
  replacement splices and tab switches re-point the array before rendering. Never bypass that
  registry or old viewers/render loops survive offscreen.
- `viewer.cesiumWidget.resize()` is the resize call (ResizeObserver per pane). Graticule polylines
  use a synchronous 100 m altitude offset (`GRATICULE_ALTITUDE_M`); zero-altitude lines z-fight and
  async ground-clamped geometry can miss a capture. Globe capture/export uses full `viewer.render()`,
  not bare `scene.render()`, so entity/data-source state is current before canvas readback.
- Info-layer shells are viewer-owned `EllipsoidPrimitive`s. `paneOverlays()` resets the map when the
  viewer identity changes and `renderViewports()` clears it during teardown; never reuse a primitive
  after its viewer was destroyed.
- Frame-follow must use `camera.positionWC` and compute the offset as a **vector** relative to the
  part; keep the stored offset across loop wraps (`followFrameTick`).
- Never set the camera destination to `Cartesian3.ZERO` (crashes camera-changed) — use
  `fromDegrees(0, 0, 2.5e7)` (`frameGlobe`).
- NED widget must use the camera `viewMatrix` rotation (projecting the camera position returns null).
- Quaternion topics have `series.q`, not `series.v` — handle in `topicValueAt`/renderers/dtype.
  Ephemerides use `series.position/velocity/acceleration` **plus `series.orientation` ([w,x,y,z]
  rows, body frame relative to the ephemeris `frame`), `series.angular_velocity` and
  `series.covariance` (N×36)** — EphemerisSample mirrors RelativeState's attitude fields;
  RelativeState uses `series.orientation` ([w,x,y,z]) plus local `position` and string IDs.
  `positionTopic()` resolves an object's ephemeris position topic (absolute objects) —
  relative objects are positioned through the TF graph. Globe attitude:
  `partAbsoluteQuat` (state.js) samples the intrinsic ephemeris orientation (converting
  ICRF/TEME to ECEF); relative objects take their orientation from the TF graph.
- TF graph poses are ECEF `[x,y,z]` + `[w,x,y,z]`. Absolute position wins when available; relative
  translation is used for TF-only frames. Link-kill events affect `edgeActive`, not measurement sampling.
- Timeline wheel handler must return early over `.tl-label` so the list scrolls natively.
- Browsers heuristically cache ES modules — after rebuilding the image the page can run **stale JS**.
  `backend/main.py` answers `/` and `/static/*` with `Cache-Control: no-cache` (ETag still gives 304);
  if a verification ever shows old behavior, hard-reload or use a fresh origin (dev server port).
- `flyToBoundingSphere`/`lookAt` rely on the local frame at the target: when track bounding spheres
  are centred deep inside the Earth (global/orbital recordings) that frame is degenerate and the
  camera lands on an arbitrary longitude (possibly the antipode, hiding all tracks/labels).
  `frameAllTracks`/`frameIsometric` detect this and place the camera manually (`setViewEcef`).
- `localhost` is IPv6-flaky with pasta/podman port forwarding — use `http://127.0.0.1:8000`.
- Container runtime: this machine has a working **docker** daemon (`docker build -t missionviz-mvp .` /
  `docker run -d --name missionviz -p 8000:8000 missionviz-mvp`; `docker rm -f missionviz` before re-running).
  Machines with only a rootless podman setup use `podman build -t missionviz-mvp .` /
  `podman run -d --name missionviz -p 8000:8000 localhost/missionviz-mvp`. `podman` may be absent — check `which docker podman` first.
- Cesium 1.148 removed several provider `fromUrl` statics AND the constructors of some providers:
  use `new OpenStreetMapImageryProvider({url})`, `new UrlTemplateImageryProvider({url})` for satellite
  tiles (Esri World Imagery tile URL; `ArcGISMapServerImageryProvider` is NOT a constructor anymore).
- 3D buildings: `CesiumOSMBuildings` needs a Cesium ion token (we don't use one) → we query OSM via
  **Overpass** and extrude polygons. Query/parse logic lives in `plotting_tools/mapview/osm.js`
  (pure, node-tested by `tests/buildings.test.mjs` in CI): ≥4 mirrors + retry, XML/HTML error
  pages returned with HTTP 200 are detected, 30 s failure cooldown, bbox cached only on success.
  In `loadBuildings` compute the camera world position SYNCHRONOUSLY
  (`camera._transform ? transform∘position : camera.position`) — `positionWC` is only refreshed
  during render and is undefined right after viewer creation (that crashed startup loads when
  `mviz-buildings=1`), and guard `pane.viewer !== v` after awaits (destroyed viewer's `.entities`
  throws). Overpass is flaky under load (502/429/DNS) — graceful hint on failure.
- ES modules load deferred; never touch `Cesium` at module top level (CDN fallback may not be ready) —
  build quaternions lazily inside functions.
- Doc captures (`docshots.js`): pause all clocks AFTER `renderViewports()` (`rewireClock()` starts
  playback), or the capture time advances while rendering settles. Demo tracks cross the dateline;
  `frameAllTracks()` therefore fits a world-space `BoundingSphere` in ECEF (never a lon/lat
  rectangle) and clears tracked/anchor transforms first. The image driver uses isolated contexts in
  one Chromium process, stops the continuous render loop, and does a final full `viewer.render()`;
  do not replace that with a timer-only capture. Headless Firefox may omit WebGL from full-page
  compositor screenshots — verify the canvas by direct readback and allow async tile geometry/render
  settling before judging a blank capture.

## Run / test / package

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
git submodule update --init generator           # fetch MissionViz-Generator (schema + demo generator)
.venv/bin/python generator/cases/launch/make_bag.py  # regen demo bag atomically; use ⟳/auto-refresh or restart
.venv/bin/uvicorn backend.main:app --port 8000       # dev server → http://127.0.0.1:8000
.venv/bin/python -m pytest -q                    # tests (real-Chromium legs need Playwright)
.venv/bin/python -m pip install -r scripts/requirements-docimages.txt  # once for doc images/browser tests
.venv/bin/python -m playwright install chromium                        # once
.venv/bin/python scripts/make_doc_images.py --out /tmp/mviz-images  # real offline captures
.venv/bin/python scripts/compare_doc_images.py --candidate /tmp/mviz-images --output docs/images
find frontend/js -name '*.js' | while read f; do node --check "$f"; done   # ES-module syntax check, recursive (CI does this)
docker build -t missionviz-mvp . && docker rm -f missionviz 2>/dev/null; docker run -d --name missionviz -p 8000:8000 missionviz-mvp
# rootless podman alternative: podman build -t missionviz-mvp . && podman run -d --name missionviz -p 8000:8000 localhost/missionviz-mvp
# plain docker on a normal machine: docker compose up --build
```

### Browser checking (browse CLI / opencode MCP, Firefox WebDriver BiDi)

The user's opencode setup (`~/.config/opencode/opencode.json`) runs the **browse** MCP server
(`/home/one/.local/bin/browse mcp`), which gives agents control of the real browser; the same CLI can be
called directly from bash. Firefox is driven through WebDriver BiDi:

```bash
browse status --json                     # relay + connected browsers
browse firefox                           # connect Firefox (asks to --relaunch if it runs without remote control)
browse firefox --headless                # dedicated headless profile (may conflict with a running snap Firefox)
browse navigate http://127.0.0.1:8000    # opens a tab, prints its id
browse snapshot --tab <id>               # compact page outline with element refs
browse eval --tab <id> '<js>'            # run JS in the page, returns { value }
browse screenshot --tab <id> --output /tmp/shot.png
browse click <ref> --tab <id> · browse fill <ref> <text> --tab <id> · browse tabs
```

- `/home/one/.local/bin/browse` may not be on PATH — call it by absolute path.
- **Ask the user before `browse firefox --relaunch`** (it restarts their Firefox; private windows don't come back).
  `--dedicated` uses a separate profile and leaves their session alone.
- Headless Chromium via Playwright (`.venv/bin/python` + `~/.cache/ms-playwright/chromium-*`) is the fallback
  when Firefox/browse is unavailable; `node` is not installed locally (CI has it) — verify JS by importing
  modules in a real browser page instead of `node --check`.

## Git / CI

- Repo: `project_earthviz/` is its own git repo, `origin = https://github.com/WyllDuck/MissionViz.git`.
  Commit + `git push origin master` after each feature batch.
- `.github/workflows/ci.yml`: pytest matrix (py3.11–3.14) incl. `tests/test_ui_contract.py`
  (requirements contract, see `docs/requirements.md`), `node --check` on every
  `frontend/js/*.js` module, all 11 `tests/*.test.mjs` suites, six required real-Chromium
  workflows, and container image build (push to ghcr.io on tags). Runs on every push to master/main.
- `.github/workflows/doc-images.yml`: runs `scripts/make_doc_images.py` with
  `scripts/doc_images_manifest.json` on every push to master/main and manual dispatch. The driver
  verifies stamped pinned web libraries (Node 22/npm), forces the committed demo with watching off,
  and blocks every external request. `compare_doc_images.py` filters only tiny WebGL noise before
  the workflow auto-commits significant `docs/images/` changes with `[skip ci]` (needs
  `contents: write`; serialized per branch). See `docs/developer-guide.md` §6.5.
- `.gitignore` excludes `.venv/`, `__pycache__/`, `.pytest_cache/`, the vendored
  `frontend/cesium/`, `frontend/chartjs/`, `frontend/leaflet/`, and the `.mviz-weblibs` stamp/
  temporary install paths (built into the image, not committed).

## Feature status (user-approved list — all implemented & browser-verified)
1. ✅ OSM base map (`new Cesium.OpenStreetMapImageryProvider({url})` — **no `fromUrl` static in 1.148**;
   constructor-based), toggleable OSM/Bare pills; bare-ellipsoid fallback offline. Race guard:
   after `await readyPromise` re-check `p.viewer === v` (panes get rebuilt on split/drop).
2. ✅ Right settings panel (minimizable ⟨/rail), grouped sections + segmented pills + blue primary;
   bottom-center view tabs (Iso Home/Top/Orbit) + chips; bottom-left floating profile plot (default
   `fpos {left:12, bottom:208}` — above the FIT/NED cluster).
3. ✅ Multi-curve 2D plots + dual y-axis (different units → `y1` right axis; right-click curve =
   remove / move axis; lookup is manual pixel-nearest, not getElementsAtEventForMode).
4. ✅ 3D plot: **by default** dropping 3 numeric topics (1st → 2D pane, 2nd → 2nd curve, 3rd →
   pane converts to 3D) — drop order = axes green/blue/red (`AXIS3`); shift-drop or View menu also
   work. Custom 2D-canvas renderer (drag rotate / wheel zoom / right-click remove / current-time ring).
   `isNumericTopic`: scalar + all finite numbers + NOT values ⊆ {0,1} (binary). A step signal
   (0 / 2.2e6) is allowed; unknown topics get their own hint. 2D plots also draw a per-curve
   current-time point (cursorPlugin).
5. ✅ Floating panes: ⤢ button next to ✕ moves the pane into `#float-layer` (draggable header,
   CSS resize), press again to dock (re-inserted at its grid index).
6. ✅ Sidebar minimize button + rail; timebar ▾ button in the sticky time row = compact mode.
7. ✅ Per-part trace toggle (context menu + inspector); a selected period filters globe track
   positions, track points, 2D plot data and 3D plot points to [t0,t1] (`updateGlobeSelection`,
   `rebuildPlotData`) **and highlights across the timeline** (`highlightSelection`: segment `.sel`,
   event markers, topic dots `.in-sel`, lifetime lines `.in-sel`).
8. ✅ Data points in all views: timeline dots (density pill stride), plot `pointRadius: 2.5`,
   globe track sample points (`pane.trackPts`, ≤150/part, tagged `_isTrackPt`).
9. ✅ KSP-style view options on each globe pane: Iso Home/Top/Orbit tabs + Labels/Traces/Points
   chips (`pane.opts`, applied by `applyEntityVisibility`).
10. ✅ Event shapes: sublevel per event `kind`, 8 SVG shapes + color picker (right-click legend chip
    or marker), legend chips drag&drop to reorder (`mviz-evorder`), collapsed/compact shows top 4
    sublevels only; overlapping event names fade. NED widget click → NED/ENU/ECEF (`mviz-ned`).
    Wrapping topbar with six-action SVG transport + Rate/Mode; 28 px bottom status bar with left T+/rate readout.
    Custom theme-aware checkboxes replace native accent rendering. Compact timebar frees its grid row (`#app.compact-tl`).
    Floating panes re-expand the grid (`layoutGrid()`). Pane-header click → inspector shows plot
    settings (curves: color/axis/remove, points toggle; 3D: axes list). Full report: `docs/feature-status.md`.
11. ✅ Interaction/plotting batch: Space Play/Pause; ParaView editable transfer functions + scalar
    bars; matplotlib-style 3D cube with outer axes/names/units; exact current-view vector SVG;
    plot-to-Earth header button removed; house Iso Home/free camera; square-on-reload and bright,
    overflow-safe bag status. Pytest, Node, and real-Chromium suites cover the interactions,
    including a byte-identical downloaded SVG/retained-scene comparison.
12. ✅ Trajectory/TF + compact timeline: `EphemerisSample`/`RelativeState`
    storage, functional TF graph (relative-object poses, camera attach), visible-window crowd bars, gentler zoom,
    dedicated event handles, piecewise 40 px compact periods with per-tab/YAML persistence, and
    dateline-safe bounding-sphere camera fitting. Firefox WebDriver BiDi verified real-mouse
    gestures, reload/YAML round trips, relative-object positioning, and direct-WebGL globe rendering; pure
    trajectory/TF/timeline-map/YAML suites run in CI. Deep guides: `docs/wiki/`.
13. ✅ Matrix/raw inspection + theme/export: labeled `Float64MultiArray` tables, undecimated raw-topic
    tabs, exactly one copyable timeline-message selection, timeline regression tests, System/Light/Dark
    preference with live OS following, and normalized exports (light PNG/JPG on opaque white; transparent
    light-geometry SVG; exact current-view 3D vector SVG). Raw TXT is undecimated; CSV/ordinary SVG use
    loaded, potentially decimated browser series; 2D SVG is a lightweight fixed 900×560 chart, not WYSIWYG.
    Real-Chromium workflows are required CI. User documentation: `docs/user-guide.md` + `docs/wiki/`.
14. ✅ Schema 3.0-bag (object-based): topics live under their own structure (flat catalog,
    free-form paths, never under /mviz/); objects are a time series of `missionviz_msgs/Object`
    snapshots on `/mviz/objects` (id, label, parent = object tree ≠ TF tree, state
    active/deactivated, visualization_msgs/Marker geometry — MESH_RESOURCE file address or
    cube/sphere/cylinder primitives); topic membership via
    reserved `/mviz/objects/<id>/topics` TopicList subtopics (a topic can connect to several objects →
    repeated timeline rows); abstract objects need no position; parse errors are reported in
    plain text (never corrected) in the permanent rightmost **Console** tab; format guards
    refuse non-MissionViz bags via the meta md5 check and the required /mviz/objects topic.
    Also fixed a latent quaternion convention bug at the Cesium boundary ([w,x,y,z] rows into the
    (x,y,z,w) constructor — verified empirically, now converted everywhere).
15. ✅ Position storage redesign: position moved OUT of the Object snapshots into
    module-generated **stored** topics under `/mviz/tf/<id>[/n]` (one per position
    segment — kind/reference may change mid-recording, e.g. ephemeris → relative → ephemeris
    with reference switches; every sample stored, no parse error), declared in `/mviz/meta`
    with full TopicInfo and flagged `"generated"` in the catalog; objects link to them by
    address via `missionviz_msgs/TFRef` records on `/mviz/objects/<id>/tf`
    (catalog `tf_refs`); Object messages are written ONLY on state change
    (born/label/parent/state/geometry) — position-only updates produce no Object message
    (demo bag 22.0 → 21.9 MB, 62 → 73 topics incl. 11 generated); the Python API is
    unchanged (`add_snapshot(t, position=...)` at any rate; the module extracts at
    generate()/to_dict() time; `Recording.from_bag` rebuilds the position series from the
    links); read→write round-trip stays byte-identical; "virtual topic" is reserved for
    future macro-computed topics. Generator suite 67 tests + app suite 134 tests green.
16. ✅ Object idle state (`STATE_IDLE = 2`): an IDLE snapshot starts an idle period
    (alive but NOT drawn) that ends at the next ACTIVE/DEACTIVATED snapshot or the
    recording end; idle never affects born/died, position topics keep emitting, only
    ACTIVE reactivates a dead object. Catalog: `objects[].idle = [[t1,t2],...]` +
    state string "idle"; the globe hides idle objects' entities (track/marker/model/
    label) at the playhead and the timeline dims their rows (`partIdleAt` in state.js,
    `refreshIdleVisibility` in selection.js, `updateIdleRows` in timebar.js). Model API:
    snapshot state is STICKY (omitting `state` inherits the previous snapshot's) so
    position-only updates during idle don't reactivate. Demo: the satellite is idle
    while riding onboard (T+0..520), active from separation. Generator 75 + app 136
    tests green.

FELIN and everything outside `project_earthviz/` are explicitly out of scope.
