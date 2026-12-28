---
name: missionviz
description: MissionViz data-processing structure and UI style guide. Use when adding importers/recordings, touching frontend/js/ (ES modules), style.css, or the server — keep the data contract and the visual style consistent.
---

# MissionViz skill

## 1. Data processing structure

**One .bag file = one recording.** The pipeline is: producer (Jupyter notebook or
`generator/cases/launch/write_demo_bag.py`) → `generator/cases/launch/<name>.bag` (ROS1 .bag via
pure-Python `rosbags`) → FastAPI (`backend/main.py` + the shared reader `missionviz/reader.py` BagReader: catalog + windowed
columnar reads, server-side decimation) → browser (ES modules in `frontend/js/`, entry
`main.js` + `api.js` binary series loader).
There is no database; `POST /api/recording?filename=x.bag` (raw body) swaps the in-memory
recording (File > Open). The server watches the bag file (`backend/watcher.py`, `GET /api/watch`
SSE) and pushes a diff when it changes on disk; the ⟳ toolbar button (`POST /api/reload`)
forces a reimport — use this after recomputing the bag in a notebook. **Write bags
atomically** (tmp + `os.replace`) so the watcher never sees a partial file.

Producing a bag — use the `missionviz` module (generator submodule); the orchestrator
polices the format rules, then the translator writes the file atomically:
```python
from missionviz import Recording, MissionObject, DataTopic, EphemerisPosition, PrimitiveGeometry
rec = Recording("my-launch", "2026-01-01T00:00:00Z", 600.0)
rec.add_topic(DataTopic("/propulsion/vehicle/thrust", "scalar", {"t": ts, "v": values}, units="N"))
veh = MissionObject("vehicle", "Vehicle")
veh.add_snapshot(0.0, position=EphemerisPosition(pos_ecef, object_id="vehicle"),
                 geometry=PrimitiveGeometry("cylinder", scale=(5, 5, 20)))
veh.connect(0.0, "/propulsion/vehicle/thrust")
rec.add_object(veh)
rec.generate("out.bag")          # rules checked -> .bag written atomically (tmp + os.replace)
```
Lower level: `missionviz.translator.Rosbag` (append-style) / `write_bag(path, rec_dict)`.
Reading back: `missionviz.reader.read_bag()` / `Recording.from_bag()` (import API) and
`BagReader` (the lazy serving instance the backend uses).

Recording = ROS1 bag, **schema 3.0-bag (object-based)**:

- `/mviz/meta` — latched `missionviz_msgs/RecordingMeta`: `name, epoch (ISO8601), duration_s, segments[], topics[] (TopicInfo)` — the FLAT topic catalog.
- `/mviz/events` — one `missionviz_msgs/Event` per event: `{ t, name, kind, payload_json, position_kind, ephemeris, relative }`.
- `/mviz/objects` — time series of `missionviz_msgs/Object` snapshots: `{ id, label, parent (OBJECT tree), state (active/deactivated), position_kind, ephemeris, relative, has_geometry, geometry (visualization_msgs/Marker) }`.
- `/mviz/objects/<id>/topics` — `missionviz_msgs/TopicList` time series: the topic paths connected to the object (full list per change; a topic may connect to several objects).
- Data topics live under their OWN free-form paths (e.g. `/propulsion/vehicle/thrust`, `/telecom/link_quality`) — **never under `/mviz/`** (reserved namespace).
- **Positions and TF come only from the two missionviz messages**: `missionviz_msgs/EphemerisSample` (absolute: position/velocity/acceleration/orientation/…) and `missionviz_msgs/RelativeState` (local: reference_id → target_id, position/velocity/orientation/…). `position_kind` 0 = abstract (no position), 1 = ephemeris, 2 = relative; anything else is a parse error and the position is ignored. Object snapshots and event locations carry these same two messages; the reader also serves each positioned object's snapshot position as the virtual topic `/mviz/objects/<id>/position`.
- Data-topic kinds: scalar = `std_msgs/Float64` (plottable; all-finite values NOT ⊆ {0,1} — binary {0,1} signals are **rejected as 3D-plot axes**); text/consts = `std_msgs/String`; quaternion = `geometry_msgs/QuaternionStamped` (UI series `q` rows are [w,x,y,z]; plottable/inspectable attitude series); matrix = `std_msgs/Float64MultiArray` (optional row/column labels); ephemeris / relative_state = the two missionviz messages above.
- Objects form their own tree via `parent` (indented in the timeline) — distinct from the position/TF tree built from RelativeState `reference_id`/`target_id`. Abstract objects (position_kind=0) have no position and are never drawn on the map; `state=DEACTIVATED` kills the object (born = first snapshot, died = last deactivation; reactivation clears died).
- Lifetimes: every topic's samples lie within its `TopicInfo.t_start/t_end`; deactivated objects freeze at their last sample.
- Topic flags in `TopicInfo`: `units`, `frame`, `const` (single sample → gray zebra row), `interp: "step"` (sparse),
  `max_points` (server decimation cap, default 2000).

Demo data: initialize the MissionViz-Generator submodule with `git submodule update --init generator`,
then `python generator/cases/launch/make_bag.py` regenerates `generator/cases/launch/invented-ascent-multipart.bag`
(13 objects incl. Earth + relative-position electronics bay/antenna + abstract telecom/electrical grids, 62 topics, 13 events, 7 segments; booster impact T+481, fairing T+432, max-Q T+36).
The `missionviz_msgs` package (message definitions + rosbag generation code) lives in that submodule at `generator/missionviz_msgs/`; the app imports it from there.
After regenerating, the running app picks the file up via the bottom **⟳** button or auto-refresh (watcher) — no restart needed; restart only for `MVIZ_BAG`/startup changes.

Server: `GET /api/recording` (typed catalog JSON, no series), `GET /api/topics/<path>?t0&t1&max_points`
(binary envelope: uint32 header len + JSON header + raw LE f8 columns; String topics as JSON),
`POST /api/recording?filename=x.bag` (raw upload, 400 on invalid), `POST /api/reload` (re-read bag
from disk + diff), `GET /api/watch` (SSE bag-change events), `GET /api/meta`,
`GET /api/recording/bag`, `GET /` + `/static/*`. Pinned deps in `requirements.txt` (fastapi 0.165.2,
uvicorn[standard] 0.55.0, numpy 2.5.5, rosbags 0.11.11, lz4 4.4.5, httpx2 2.18.0, pytest 9.2.0).
Tests: `tests/test_api.py` (`pytest -q`; `MVIZ_WATCH=0` via conftest — watcher driven manually).

Frontend contract (see `AGENTS.md` for the full map): view tabs in `#tabbar` — `state.tabs[]`
={name,color,panes[]}, `state.panes` is the ACTIVE tab's array (mutate in place, never reassign
except on tab switch; persisted `mviz-tabs`; File menu exports the view config as YAML).
`state.panes[]` = globe (Cesium) or plot panes; timeline rows carry `data-part` /
`data-topic="part|name"`; topic drag payload = `application/x-mviz-topic` with JSON
`{ part, topic }` (plus `application/x-mviz-topics` with the whole `state.topicSel` selection
when dragging one of several selected topics — drop auto-plots: 1 = vs time, 2 = X-vs-Y
`pane.mode="xy"`, 3 = 3D plot). Topic rows have a `.tsel` circle for multi-selection
(ctrl/shift = toggle/range, see `selectTopic` in `timebar.js`). The TIME row's left column is a
topic filter (`#tl-search`). Pane inspector (click pane header): PNG/JPG/CSV/SVG export
(`exportpane.js`; 3D SVG serializes the exact current retained scene), ParaView transfer-function
color mapping, `selMode` filter/highlight, `showEvents`, axis limits (`pane.limits` /
`pane.limits3`). Playhead auto-centers (`centerTimeView` in `clock.js`) and has hover ⏮/⏭ skip
buttons (`prevMarker`/`nextMarker` in `timebar.js`). Space toggles Play/Pause outside editable
controls. Three-axis plots use `plot3dmath.js` + `scene3d.js` + `scene.js`: cube boundary axes,
topic names/units, and shared canvas/vector geometry — do not restore center axes or flat 3D SVG.

## 2. UI style guide (reference screenshot)

Professional mission-console look, **System theme by default** (explicit Light/Dark overrides kept):

- System sans-serif, flat white panels, 1 px `--line` borders, soft shadows, blue `--accent`
  (`#2563eb` light / `#3b82f6` dark) for **primary actions**; everything else neutral.
- **Right-side settings/inspector panel** (not left): grouped sections with uppercase micro-headers
  (e.g. *Display*, *Traffic density*, *Inspector*), white background.
- **Segmented pill buttons** for mutually exclusive choices (theme Light/Dark; base map
  OSM/Terrain/Bare; density Normal/Busy/Very busy; view Iso Home/Top view/Orbit) — active pill = blue.
- **Bottom-center view tabs** on the 3D view (house **Iso Home** · Top view · Orbit camera presets), plus
  KSP-style option chips (labels, traces, points).
- **Bottom-left**: small floating profile plot (altitude vs time) hanging over the globe.
- Base map = **OpenStreetMap** (`Cesium.OpenStreetMapImageryProvider`, token-free); terrain with
  depth and graticule as extra layers; offline container keeps the plain ellipsoid.
- Timeline at the bottom owns objects/topics; time/segments/events rows stay sticky; compact mode
  keeps only those three rows. Topic rows show data-point dots; plots show point markers;
  right-click a curve → remove it.

Keep all colors behind CSS variables in `style.css` (`[data-theme="light"]` / `[data-theme="night"]`)
so both themes stay consistent; charts read the vars via `cssVar()` in `js/state.js`.
