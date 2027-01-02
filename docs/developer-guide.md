# MissionViz Developer Guide

This guide explains the current MissionViz codebase: the FastAPI/rosbags backend, the ROS1 recording schema, the binary series protocol, the browser ES-module architecture, and the test/CI contracts. It is intended for developers adding importers, view tools, API behavior, or frontend features.

For end-user workflows, see the [User Guide](user-guide.md). The normative recording-format reference is [`recording-format.md`](recording-format.md) (object-based schema 3.0-bag). The human-readable requirements-to-test mapping is in [`requirements.md`](requirements.md).

## Contents

1. [Repository layout and architecture](#1-repository-layout-and-architecture)
2. [Data model and recording production](#2-data-model-and-recording-production)
3. [Server and API reference](#3-server-and-api-reference)
4. [Frontend architecture](#4-frontend-architecture)
5. [Testing and CI](#5-testing-and-ci)
6. [Development workflows and gotchas](#6-development-workflows-and-gotchas)

## 1. Repository layout and architecture

MissionViz is a Python FastAPI server plus a browser frontend written as native ES modules. There is no frontend bundler or build step in the development server. The container build vendors the browser libraries with npm.

```text
├── Dockerfile / docker-compose.yml   # python:3.14-slim; npm stage vendors Cesium/Chart.js/Leaflet
├── requirements.txt                  # pinned server and test dependencies
├── AGENTS.md                         # compressed project context and hard-won gotchas
├── .github/workflows/ci.yml          # pytest matrix, JS checks/unit tests, Chromium workflows, image build
├── generator/                        # MissionViz-Generator submodule (standalone rosbag generation system)
│   ├── missionviz/                   # user-facing generation module (classes + inheritance)
│   │   ├── model.py                  # Recording/MissionObject/DataTopic/Event/Segment + Position/Geometry hierarchies
│   │   ├── rules.py                  # Rule hierarchy policing the schema 3.0 rules
│   │   ├── orchestrator.py           # Orchestrator base + MissionVizOrchestrator (fail fast)
│   │   ├── reader.py                 # the reader.py system: read_bag / Recording.from_bag (import)
│   │   │                           #   + BagReader, the shared lazy serving reader the backend uses
│   │   └── translator/               # the rosbag-writing code
│   │       ├── base.py               # Translator abstract base
│   │       ├── ros1.py               # Ros1BagTranslator
│   │       ├── rosbag.py             # append-style Rosbag builder; atomic publish
│   │       └── bagio.py              # dict-style write_bag wrapper and field builders
│   ├── missionviz_msgs/              # message DEFINITIONS package (imported by backend + missionviz)
│   │   ├── msg/*.msg                 # RecordingMeta, Segment, Event, TopicInfo, EphemerisSample, RelativeState, Object, TopicList (Part/Model removed in schema 3.0)
│   │   ├── types.py                  # rosbags TypeStore registration and type-name conversion
│   │   ├── bagio.py                  # shared schema constants and topic-path helpers
│   │   └── matrix.py                 # Float64MultiArray layout/label codec
│   └── cases/launch/                 # demo generator cases
│       ├── make_bag.py               # regenerate the case recording
│       ├── write_demo_bag.py         # invented multipart launch scenario
│       └── invented-ascent-multipart.bag  # committed demo recording (the app default)
├── backend/                          # the FastAPI server (1st level)
│   ├── main.py                       # routes, active recording (a BagReader instance), upload/reload/watch
│   ├── encode.py                     # binary column envelope and test decoder
│   ├── cache.py                      # small OrderedDict LRU for parsed windows
│   └── watcher.py                    # polling fingerprinter, reload callback, SSE broadcast
├── frontend/                         # the webapp (1st level; served at / and /static/*)
│   ├── index.html                    # application shell and script/CSS fallback loading
│   ├── style.css                     # light/night themes through CSS variables
│   ├── package.json                  # {"type":"module"} for node --check
│   └── js/
│       ├── main.js                   # boot/orchestration and debug handles
│       ├── api.js                    # the only backend HTTP/SSE import path
│       ├── state.js                  # shared mutable state and sampling/display helpers
│       ├── panes.js                  # pane grid, tool dispatch, split/float/drop behavior
│       ├── clock.js                  # master/fallback clock, tick, seek, HUD
│       ├── selection.js              # part selection, visibility, camera modes
│       ├── timebar.js                # timeline, topic/message selection, search, time/topic props
│       ├── timeline_map.js           # pure compact map, playback, geometry, and message-selection helpers
│       ├── messageinspect.js         # one selected ROS message as copyable plain text
│       ├── topicinspect.js           # open/reuse a named raw-topic inspector tab
│       ├── matrixview.js             # labeled matrix-table renderer
│       ├── trajectory.js             # pure position/trajectory helpers
│       ├── settings.js               # inspector dispatcher only
│       ├── general.js                # general sidebar, pins, display and HUD controls
│       ├── tabs.js                   # view tabs, persistence, YAML view-config import/export
│       ├── menubar.js/toolbar.js     # menus and transport/upload wiring
│       ├── watch.js/reload.js        # SSE/manual reload and in-place data swap
│       ├── exportpane.js             # PNG/JPG/CSV + 2D SVG + current-view 3D vector SVG
│       ├── ctxmenu.js/theme.js/activitybar.js
│       ├── console.js                # permanent rightmost Console tab: catalog parse_errors + error-count badge
│       ├── timeutil.js/cammath.js/yaml.js  # pure, node-tested helpers
│       └── plotting_tools/
│           ├── plotting_tool.js      # PlottingTool base, shared options, transfer-function editor
│           ├── colormap.js           # pure ParaView transfer functions and scalar-bar primitives
│           ├── scene.js              # shared canvas primitives + vector SVG serializer
│           ├── plot2d/plot2d.js      # Chart.js Plot2DTool + scalar-bar plugin
│           ├── plot3d/
│           │   ├── plot3d.js         # Plot3DTool, interaction, inspector, retained-scene redraw
│           │   ├── plot3dmath.js     # pure limits/ticks/rotation/perspective/cube-hull math
│           │   └── scene3d.js        # renderer-independent cube/axes/data/legend scene builder
│           ├── rawtopic/
│           │   └── rawtopic.js       # RawTopicTool: full undecimated ROS text, refresh/download
│           └── mapview/
│               ├── view3d.js         # Cesium MapViewTool, layers, buildings, camera props
│               ├── osm.js            # pure Overpass query/parse/height helpers
│               ├── tf_tree.js        # pure TF graph/quaternion/lifetime/link math
│               ├── leaflet_map.js    # tiled-map fallback when WebGL is unavailable
│               └── canvas_globe.js   # interactive 2D canvas-globe fallback
├── scripts/
│   ├── make_doc_images.py            # pinned-demo, offline real-Chromium capture driver
│   ├── compare_doc_images.py         # exact UI / narrow WebGL-tolerance image comparison
│   ├── doc_images_manifest.json      # authoritative shot inventory
│   └── requirements-docimages.txt    # pinned Playwright/Chromium + Pillow
├── tests/
│   ├── test_api.py                   # FastAPI TestClient and bag/wire/reload tests
│   ├── test_objects_schema.py        # schema-3.0 object model: round trip, connections, parse errors, format guards
│   ├── test_ui_contract.py           # source/DOM/CSS/export/route/packaging contracts
│   ├── test_matrix_raw_topics.py     # matrix round trips and raw-message routes
│   ├── test_matrix_raw_frontend.py   # matrix/raw frontend and CI contracts
│   ├── test_theme_export.py          # system theme and light/transparent export contracts
│   ├── test_timebar_regressions.py   # timeline wiring plus Node-suite runner
│   ├── test_browser_workflows.py     # six real-Chromium end-to-end workflows
│   ├── test_doc_image_compare.py     # pixel-comparator thresholds (doc-images job)
│   ├── colormap.test.mjs             # node transfer-function/range/legend tests
│   ├── buildings.test.mjs            # node Overpass helper tests
│   ├── frontend_units.test.mjs       # node timeutil/cammath/yaml tests
│   ├── matrix_raw_frontend.test.mjs  # node matrix formatting/table tests
│   ├── plot3d.test.mjs               # node projection/cube/scene/SVG equivalence tests
│   ├── theme_export.test.mjs         # node transparent-SVG geometry tests
│   ├── timebar_regressions.test.mjs  # node compact playback/geometry/message regressions
│   ├── trajectory.test.mjs           # node trajectory helpers
│   ├── tf_tree.test.mjs              # node TF graph/quaternion tests
│   ├── timeline_map.test.mjs         # node compact-map/inverse/boundary tests
│   ├── yaml_roundtrip.test.mjs       # node view-config parser/roundtrip tests
│   ├── test_trajectory_api.py        # exact messages/writer/reader/wire tests
│   └── test_demo_trajectory.py       # committed demo catalog/offset/metadata tests
└── docs/                             # regular Markdown guides and reference docs
    ├── README.md                     # documentation home / audience index
    ├── user-guide.md                 # stable landing page and quick start
    ├── developer-guide.md            # architecture, API, data model, and CI
    ├── images/                       # real UI captures referenced across the guide; CI-recomputed
    ├── recording-format.md           # normative recording format (object-based schema 3.0-bag)
    ├── requirements.md               # requirements-to-test mapping
    ├── wiki/                         # 12 task pages + trajectory/TF/compact-time deep dives
    ├── feature-status.md             # implemented features and known limitations
    ├── spec.md / repo-skeleton.md    # clearly labeled historical v0 design records
```

### 1.1 Request and rendering lifecycle

```text
browser start()
  ├─ fetchCatalog()                 GET /api/recording       (metadata, no series)
  ├─ loadAllSeries()                GET /api/topics/...      (binary/JSON series)
  ├─ state.rec / topic.series       shared mutable frontend state
  ├─ renderViewports()              pane type → PlottingTool subclass
  └─ master clock / fallback clock  onTick → globe, plots, timeline, pins, HUD, cameras
```

At server import/startup, `backend/main.py` loads the bag selected by `MVIZ_BAG` (default `generator/cases/launch/invented-ascent-multipart.bag`) into a `BagReader` instance from the shared reader system (`generator/missionviz/reader.py`) — that instance is what the backend serves the frontend from. It creates a 64-entry window cache and starts the watcher unless `MVIZ_WATCH=0`. The `BagReader` owns a `rosbags.rosbag1.Reader`; a lock serializes reader access because the reader is not thread-safe.

The browser initially fetches the catalog and then all topic series in chunks of eight. Each topic uses its catalog `max_points`, falling back to 2,000. The resulting `topic.series` objects are shared by all views; views do not independently re-fetch data for every frame.

## 2. Data model and recording production

### 2.1 ROS1 bag schema 3.0-bag (object-based)

A recording is one **ROS1 v2.0 `.bag`** (`#ROSBAG V2.0`, normally lz4-compressed chunks), read and written with the pure-Python [`rosbags`](https://pypi.org/project/rosbags/) library. No ROS installation is required. The format is **schema 3.0-bag** (object-based). Format guards refuse files that are not MissionViz recordings with a clear error: the `/mviz/meta` connection md5 must match the current `RecordingMeta` definition, and `/mviz/objects` must exist. The normative format reference is [recording-format.md](recording-format.md).

```text
/mviz/meta                 missionviz_msgs/RecordingMeta  (LATCHED catalog: name, epoch,
                           duration_s, segments[], topics[] TopicInfo — FLAT list)
/mviz/events               missionviz_msgs/Event          (one message per event)
/mviz/objects              missionviz_msgs/Object         (TIME SERIES of object snapshots,
                                                           written only on state change;
                                                           position is NOT in this message)
/mviz/objects/<id>/topics  missionviz_msgs/TopicList      (per-object connected topic paths)
/mviz/objects/<id>/tf  missionviz_msgs/TFRef   (main-TF link records; "" = no main TF)
/mviz/tf/<id>[/n]    EphemerisSample / RelativeState (GENERATED main-TF topics,
                                                           stored by the module, one per
                                                           segment, declared in /mviz/meta)
/mviz/tf/<name>[/n]  same messages (GENERATED sub-TF topics — frames with no object
                           of their own, connected via the objects' topics lists)
<free-form path>           typed data series under their OWN structure (e.g.
                           /telecom/link_quality) — NEVER under /mviz/ (reserved;
                           /mviz/tf/ is the system-owned exception)
```

| Display kind | ROS1 type | Server wire columns | Browser series shape |
|---|---|---|---|
| `quaternion` | `geometry_msgs/QuaternionStamped` | `t, w, x, y, z` | `{t, q: [[w,x,y,z], ...]}` |
| `scalar` | `std_msgs/Float64` | `t, v` | `{t, v}` |
| `matrix` | `std_msgs/Float64MultiArray` | small JSON `series: {t, v, row_labels, column_labels}` | `{t, v, row_labels, column_labels}`; each `v[i]` is a 2-D row-major matrix |
| `text` / constant text | `std_msgs/String` | small JSON `series: {t, v}` | `{t, v}` with string values |
| `ephemeris` | `missionviz_msgs/EphemerisSample` | binary `t,x,y,z,vx,vy,vz,ax,ay,az,qw,qx,qy,qz,wx,wy,wz,cov0…cov35,frame,time_system` + header `string_columns` | `{t, position, velocity, acceleration, orientation, angular_velocity, covariance, frame, time_system, ...metadata, lat, lon, alt}` |
| `relative_state` | `missionviz_msgs/RelativeState` | binary local state/quaternion/rate/covariance columns + header `string_columns` | `{t, position, velocity, orientation, angular_velocity, covariance, frame_type, reference_id, target_id}` |

ROS quaternion messages store `(x,y,z,w)`. `BagReader.read_window()` deliberately writes **w-first** columns, and `api.js` converts them to frontend rows in `[w,x,y,z]` order (`series.q` for QuaternionStamped topics and `series.orientation` for `EphemerisSample`/`RelativeState`). Code that consumes quaternion topics must not assume `series.v`.

Matrix topics use the standard ROS `std_msgs/Float64MultiArray`, with exactly two layout dimensions and row-major data. `missionviz_msgs/matrix.py` validates the layout and stores optional per-row/per-column names as namespaced JSON in the two ROS dimension-label strings (`mviz-row-labels:` and `mviz-column-labels:`), so other ROS consumers can ignore the labels and read the numeric payload normally. Matrix windows use a JSON envelope rather than flat binary columns; decimation selects whole matrices and applies identical indices to values and labels. See [recording-format.md](recording-format.md#data-topics) for the exact convention and producer example.

Complex-type string metadata travels in the binary header's `string_columns` object and is decimated with the same sample indices as the numeric columns. Absolute ECEF vectors map directly to Cesium; ICRF/TEME vectors are rotated at each sample time. See [recording-format.md](recording-format.md) for exact fields, covariance layout, and producer examples.

### 2.2 `missionviz_msgs` definitions

| Message | Important fields |
|---|---|
| `RecordingMeta` | `header`, `name`, ISO-8601 UTC `epoch`, `duration_s`, `Segment[] segments`, `TopicInfo[] topics` — FLAT topic catalog, no part ownership (latched on `/mviz/meta`) |
| `Object` | `header`, `id`, `label`, `parent` (OBJECT tree, not the TF tree), `state` (`STATE_ACTIVE=0` / `STATE_DEACTIVATED=1`), `has_geometry`, `geometry` (`visualization_msgs/Marker`) — time series of snapshots on `/mviz/objects`, written only on state change; position is NOT in this message (it lives in the generated `/mviz/tf/<id>` topics) |
| `TFRef` | `header`, `string topic` — address of the object's active generated TF topic; time series on the reserved per-object subtopic `/mviz/objects/<id>/tf` |
| `TopicList` | `header`, `string[] topics` — connected topic paths, on the reserved per-object subtopic `/mviz/objects/<id>/topics` |
| `Segment` | `name`, `t_start`, `t_end`; intervals may overlap |
| `TopicInfo` | full `topic` path, display `name`, `ros_type`, `units`, `frame`, `t_start`, `t_end`, `const`, `interp`, `max_points` — NO `part_id` (flat list) |
| `Event` | `header`, convenience `t`, `name`, `kind`, optional location: `position_kind` (0 none / 1 ephemeris / 2 relative) + `ephemeris` / `relative` fields |
| `EphemerisSample` | absolute `position`/`velocity`/`acceleration`, `orientation`, `angular_velocity`, `covariance`, `frame`, `time_system`, `center_body`, `propagator`, `object_id` |
| `RelativeState` | `reference_id`, `target_id`, `frame_type`, local `position`/`velocity`, relative `orientation`, `angular_velocity`, `covariance` |

Object geometry travels as an RViz-style `visualization_msgs/Marker` inside `Object` snapshots. See [recording-format.md](recording-format.md) for the full field reference, constants, and parse-error policy.

`missionviz_msgs/types.py` registers the custom `.msg` files into a `Stores.ROS1_NOETIC` TypeStore. `cdr()` converts ROS1 names such as `std_msgs/Float64` to rosbags' internal `std_msgs/msg/Float64`; `ros1()` performs the reverse conversion for on-disk names.

### 2.3 Catalog JSON

`GET /api/recording` is built from the latched metadata and bag connections. It intentionally contains **no `series` arrays**. Its shape is approximately:

```json
{
  "schema_version": "3.0-bag",
  "name": "invented-ascent-multipart",
  "epoch": "2026-01-01T08:30:00Z",
  "duration_s": 6000.0,
  "events": [{"t": 12.0, "name": "liftoff", "kind": "imported"}],
  "segments": [{"name": "ascent", "t_start": 0.0, "t_end": 520.0}],
  "topics": [{
    "path": "/telecom/link_quality",
    "name": "link_quality",
    "type": "scalar",
    "ros_type": "std_msgs/Float64",
    "units": "dB",
    "frame": "",
    "t_start": 0.0,
    "t_end": 6000.0,
    "const": false,
    "interp": "",
    "max_points": 2000
  }],
  "objects": [{
    "id": "vehicle",
    "label": "Vehicle (stage 2)",
    "parent": null,
    "born": 0.0,
    "died": null,
    "state": "active",
    "abstract": false,
    "tf_type": "ephemeris",
    "tf_topic": "/mviz/tf/vehicle",
    "tf_t_start": 0.0,
    "tf_t_end": 6000.0,
    "tf_segments": [
      {"t0": 0.0, "t1": 6000.0, "kind": "ephemeris",
       "topic": "/mviz/tf/vehicle", "label": "main tf",
       "frame": 1, "frame_id": "ecef"}
    ],
    "tf_refs": {"t": [0.0], "topics": ["/mviz/tf/vehicle"]},
    "geometry": {
      "type": 3, "type_name": "cylinder",
      "scale": [5.0, 5.0, 20.0],
      "color": [0.75, 0.75, 0.75, 1.0],
      "mesh_resource": "",
      "pose": {"position": [0.0, 0.0, 0.0], "orientation": [1.0, 0.0, 0.0, 0.0]}
    },
    "topics": ["/propulsion/vehicle/thrust", "/telecom/link_quality"],
    "connections": {"t": [0.0], "topics": [["/propulsion/vehicle/thrust", "/telecom/link_quality"]]}
  }],
  "parse_errors": []
}
```

`topics[]` is the **flat** catalog (the full `path` is the identity; no part ownership) and includes the generated TF topics, flagged `"generated": true`. `objects[]` carries the object tree (`parent`), lifetime (`born`/`died`; `died: null` = still alive), `state` (`active`/`deactivated`), `abstract` (no TF link), the generated `tf_topic`, **`tf_segments[]`** (one entry per contiguous run of position samples sharing the same position kind/reference — the position kind and reference frame may change mid-recording; each segment has its own stored topic `/mviz/tf/<id>[/n]` and the single-value `position_*` fields describe the first segment), **`tf_refs`** (the TFRef link series: `{t: [...], topics: [addr, ...]}`), `geometry` (the Marker dict; `null` = none), the connected `topics` (union over time, in catalog order) and the `connections` time series. A topic path may appear in several objects' `topics` (shared topics → repeated timeline rows). `parse_errors[]` lists user errors found in the bag as plain-text lines (the offending info is ignored, never corrected) — shown in the permanent Console tab. Position units may be returned as a list when the metadata contains comma-separated units. Topic `t_start`/`t_end` bound the series lifetime and are also used to clamp following and sampling at the edges.

### 2.4 Time, sparse data, and constants

- `t` is seconds since the recording epoch. Bag timestamps are `epoch_ns + round(t * 1e9)` nanoseconds.
- The `Rosbag` builder fills `header.stamp` automatically for stamped message types unless a header is supplied.
- Ordinary scalar sampling uses the nearest sample. `interp: "step"` and `const` topics hold the last value at or before the requested time.
- `const` topics are displayed with the timeline's zebra treatment; they are not a separate wire type.
- `matrix` topics may also be constant/step samples. The inspector renders a labeled table at the master-clock time; matrices are rejected as ordinary scalar plot inputs.
- `max_points` is the per-topic server decimation cap. The frontend uses `topic.max_points || 2000`, so zero/unset selects the default.

### 2.5 Producing bags

Use the append-style builder when messages are computed incrementally:

```python
from missionviz.translator import Rosbag

with Rosbag("mission.bag", epoch="2026-01-01T00:00:00Z") as bag:
    bag.append(
        "/mviz/meta", t=0.0, latching=True,
        msg_type="missionviz_msgs/RecordingMeta",
        fields={
            "name": "mission",
            "epoch": "2026-01-01T00:00:00Z",
            "duration_s": 600.0,
            # Replace these with your recording's catalog entries.
            "segments": [],
            "topics": [
                {"topic": "/propulsion/vehicle/thrust", "name": "thrust",
                 "ros_type": "std_msgs/Float64", "units": "N", "frame": "",
                 "t_start": 0.0, "t_end": 2.0, "const": False,
                 "max_points": 0, "interp": ""},
                {"topic": "/aero/vehicle/Cd", "name": "Cd",
                 "ros_type": "std_msgs/Float64MultiArray", "units": "", "frame": "body",
                 "t_start": 0.0, "t_end": 0.0, "const": True,
                 "max_points": 0, "interp": ""},
            ],
        },
    )
    bag.append(
        "/mviz/events", t=12.0,
        msg_type="missionviz_msgs/Event",
        fields={"t": 12.0, "name": "liftoff", "kind": "imported"},
    )
    # Objects are snapshot time series on /mviz/objects (REQUIRED: a bag
    # without /mviz/objects is not a MissionViz recording and is refused).
    bag.append(
        "/mviz/objects", t=0.0,
        msg_type="missionviz_msgs/Object",
        fields={"id": "vehicle", "label": "Vehicle", "parent": "",
                "state": 0},
    )
    # Topic membership via the reserved per-object subtopic.
    bag.append(
        "/mviz/objects/vehicle/topics", t=0.0,
        msg_type="missionviz_msgs/TopicList",
        fields={"topics": ["/propulsion/vehicle/thrust"]},
    )
    # Data topics live under their OWN structure, never under /mviz/.
    bag.append_series(
        "/propulsion/vehicle/thrust", "std_msgs/Float64",
        t=[0.0, 1.0, 2.0], v=[0.0, 10.0, 25.0],
    )
    bag.append_series(
        "/aero/vehicle/Cd", "std_msgs/Float64MultiArray",
        t=[0.0],
        v=[[[0.32, 0.01, 0.0], [0.01, 0.28, 0.02], [0.0, 0.02, 0.24]]],
        row_labels=[["x", "y", "z"]], column_labels=[["x", "y", "z"]],
    )
    # QuaternionStamped: q=[[w,x,y,z], ...]
```

For `Float64MultiArray`, `append_series()` accepts one vector/matrix (broadcast across timestamps), a 3-D array, or a ragged list with one 2-D matrix per sample. `row_labels` and `column_labels` accept either one common flat list or one list per sample; label counts must match the matrix shape.

`append()` also accepts a ready-made rosbags message object through `msg=`. Nested plain dictionaries are recursively converted by `build_msg()`. A topic cannot be registered with two different message types.

The builder writes to `<path>.tmp`, closes the writer/index, and publishes with `os.replace()` only when the context exits successfully. A failed context removes the temporary file. This atomic publish is required for the disk watcher: readers should never observe a partially written bag. `missionviz.translator.write_bag(path, rec_dict)` is the convenience wrapper for an already assembled recording dictionary; it writes metadata, events, object snapshots and topic connections, and each topic series through the same builder. See [recording-format.md](recording-format.md#producer-example) for a complete `write_bag` recording-dict example.

## 3. Server and API reference

The routes live in `backend/main.py`; bag parsing/windowing is in the shared reader `generator/missionviz/reader.py` (`BagReader`); wire encoding is in `backend/encode.py`.

| Method and path | Inputs | Response and behavior |
|---|---|---|
| `GET /api/recording` | none | Typed catalog JSON: schema/name/epoch/duration, events, segments, flat `topics[]` (incl. generated TF topics, flagged `generated`), `objects[]` (object tree, lifetime, geometry, connected topics + connections series, `tf_refs` links + `tf_topic`/`tf_segments[]`), and `parse_errors[]`, **without series**. |
| `GET /api/meta` | none | `{name, epoch, duration_s, bag, n_objects, n_topics, n_events, n_errors}`. |
| `GET /api/topics/{path:path}` | `t0=0`, optional `t1`, `max_points=2000` | One windowed topic. Numeric types return `application/octet-stream` binary columns; String and matrix return JSON. Serves the generated TF topics (`/mviz/tf/<id>[/n]` main, `/mviz/tf/<name>[/n]` sub) like any stored topic. Unknown/unsupported topics return 404. |
| `GET /api/topic-text/{path:path}` | none | `{topic, ros_type, count, text}` with every undecimated message and all nested fields in deterministic rostopic-echo-like text. Used by raw inspector tabs. |
| `GET /api/topic-message/{path:path}?t=<s>` | finite bag time `t` | One complete message whose timestamp matches within 1.1 µs, including its actual `t` and full `text`; 404 when no sample matches. Used by single-message timeline selection. |
| `GET /api/recording/bag` | none | `FileResponse` for the active `.bag`, with its filename. |
| `POST /api/recording?filename=x.bag` | raw request body | Validates `#ROSBAG` magic and `.bag` filename, parses a temporary upload, swaps the active recording, clears the cache, resets watcher baseline, and returns the new meta. Invalid input returns 400. |
| `POST /api/reload` | none | Re-opens the active path, swaps the recording, clears the cache, and returns a diff. This is a POST-only route. |
| `GET /api/watch` | none | SSE stream (`text/event-stream`) emitting `event: bag` and JSON diff data when the active file changes. |
| `GET /` and `/static/*` | none | Serves `index.html` and the frontend assets. |

Example requests:

```bash
curl -s http://127.0.0.1:8000/api/meta
curl -s 'http://127.0.0.1:8000/api/topics/mviz/tf/vehicle?t0=0&t1=600&max_points=2000' -o position.bin
curl -s 'http://127.0.0.1:8000/api/topics/telecom/link_quality?t0=0&t1=600' -o link.bin
curl -s 'http://127.0.0.1:8000/api/topic-text/aero/vehicle/Cd'
curl -s 'http://127.0.0.1:8000/api/topic-message/propulsion/vehicle/thrust?t=3.0'
curl -s -X POST --data-binary @generator/cases/launch/invented-ascent-multipart.bag \
  'http://127.0.0.1:8000/api/recording?filename=invented-ascent-multipart.bag'
```

### 3.1 Window reading and decimation

`BagReader.read_window(topic, t0, t1, max_points)`:

1. Looks up the bag connection and supported ROS type.
2. Converts the relative time window to bag nanosecond timestamps using the recording epoch.
3. Deserializes messages under the reader lock and packs columns according to `COLUMNS`. Matrix values and labels remain nested lists; `matrix_from_message()` validates the two-dimensional layout and `data_offset`.
4. If the row count exceeds a truthy `max_points`, selects evenly spaced indices with `np.linspace(0, n - 1, max_points).astype(int)` and applies those indices to every numeric, string, matrix, and label column.
5. Returns numeric NumPy columns, or lists for String topics and ragged matrix/label columns.

The route clamps `t0` to at least zero and `t1` to the recording duration. Its cache key is `(topic, round(t0, 6), round(t1, 6), max_points)`. The LRU holds 64 parsed windows and is cleared on upload/reload.

### 3.2 Binary column envelope

Numeric responses use this layout:

```text
[uint32 little-endian header_len]
[JSON header, UTF-8, exactly header_len bytes]
[column 0 bytes][column 1 bytes]...
```

The header has this form:

```json
{
  "topic": "/status/vehicle/speed",
  "ros_type": "std_msgs/Float64",
  "encoding": "bin",
  "count": 2000,
  "columns": [
    {"name": "t", "dtype": "f8", "offset": 0, "bytes": 16000},
    {"name": "v", "dtype": "f8", "offset": 16000, "bytes": 16000}
  ]
}
```

`offset` and `bytes` are relative to the first byte after the JSON header. `encode_window()` currently coerces every numeric column to contiguous little-endian float64 (`<f8`); `decode_window()` also knows `f4`, `i4`, and `u1` for tests/future producers. The browser reads the header with `DataView`, slices each column, and wraps it in the appropriate typed array before converting to ordinary arrays for the shared series object.

`std_msgs/String` is one exception: it is sent as plain JSON with `encoding: "json"` and `series: {t, v}`, without the uint32 prefix. This keeps small text/constant topics simple. `std_msgs/Float64MultiArray` also uses JSON because each sample is a ragged nested matrix: `series` contains `{t, v, row_labels, column_labels}`, with one complete 2-D matrix per `v[i]`. Non-finite matrix numbers are represented by explicit `nan`/`inf`/`-inf` strings rather than invalid JSON constants.

The raw inspection routes are deliberately separate from these windowed/decimated series. `read_topic_text()` formats every complete message; `read_topic_message()` uses a narrow bag-index window around the requested timestamp and then verifies the match within 1.1 µs before deserializing one message. Both format nested fields deterministically through the registered ROS type definitions.

Responses carry an ETag derived from the bag MD5 and window key, plus `Cache-Control: public, max-age=31536000, immutable`. A matching `If-None-Match` receives **304 Not Modified**. A new bag has a new MD5/ETag; upload and reload also clear the server-side LRU.

### 3.3 Reload diffs and SSE watcher

`BagReader.diff(other)` compares catalog topic paths, object ids/lifetimes, and bag-index message counts. A typical payload is:

```json
{
  "type": "bag",
  "changed": true,
  "added_topics": ["/propulsion/vehicle/new_topic"],
  "removed_topics": [],
  "changed_topics": [{
    "topic": "/propulsion/vehicle/thrust",
    "t0": [0.0, 0.0],
    "t1": [500.0, 600.0],
    "count": [100, 120]
  }],
  "added_objects": [],
  "removed_objects": [],
  "changed_objects": [],
  "duration_s": [500.0, 600.0],
  "schema_version": ["3.0-bag", "3.0-bag"],
  "n_events": [8, 9],
  "n_errors": [0, 0],
  "bag": "mission.bag",
  "bag_md5": "..."
}
```

`BagWatcher` polls `(md5, size, mtime_ns)` every two seconds. On a fingerprint change it invokes the reload callback and broadcasts the diff to all registered asyncio queues. A reload exception is broadcast as `{"type":"error", "error":"reload failed: ..."}` and the watcher continues polling. SSE frames are formatted as:

```text
event: bag
data: {"type":"bag", ...}

```

`GET /api/watch` registers a queue and removes it when the client disconnects. `MVIZ_WATCH=0` disables the background watcher at startup; manual `POST /api/reload` remains available.

## 4. Frontend architecture

### 4.1 Module responsibilities

| Module | Responsibility |
|---|---|
| `main.js` | Boot sequence, default tab/profile pane, global wiring, optional globe initialization, `window.state` and `window.MV` debug handles |
| `api.js` | **Only** module that directly calls `/api` or creates the `/api/watch` `EventSource`; binary decoding and upload/download helpers |
| `state.js` | Mutable `state`, topic keys (`partId|topicName`), colors, shapes, dtype icons, numeric validation, nearest/step sampling, value formatting, TF quaternion helper |
| `panes.js` | `TOOLS = {plot: Plot2DTool, plot3d: Plot3DTool, globe: MapViewTool, raw: RawTopicTool}`, grid/layout, teardown/rebuild, float/dock, topic drops, four-pane limit |
| `clock.js` | Master Cesium clock or fallback `Cesium.Clock`, playback bounds/rate/mode, `onTick`, `seek`, auto-centering, HUD and pinned-value updates |
| `selection.js` | Part selection/visibility/trace/hover, average selection position, lifetime clamping, camera free/follow/frame/attach/frozen logic |
| `timebar.js` | Sticky timeline rows, segments/events, topic circles and Excel-style selection, single-message dot selection, search, drag payloads, time gestures, playhead, matrix tables, and time/part/topic props |
| `messageinspect.js`, `topicinspect.js`, `matrixview.js` | Copyable full text for exactly one selected ROS message; named raw-tab opener/reuser; labeled matrix-table HTML |
| `settings.js` | Dispatcher for `general`, `tab`, `time`, `part`, `topic`, `message`, and `pane` inspector targets; override persistence/application |
| `general.js` | General sidebar sections, recording summary, pinned rows, display/TF controls, HUD topic picker |
| `tabs.js` | Tab CRUD/switching, `mviz-tabs` persistence, pane/compact-period serialization/hydration, YAML view-config import/export |
| `menubar.js`, `toolbar.js` | File/Edit/View/Settings/Help menus; top transport/rate/mode, Space Play/Pause shortcut, General-settings action, file upload |
| `watch.js`, `reload.js` | Manual/auto refresh, diff toast/status, catalog+series reload and in-place state reconciliation |
| `exportpane.js` | Light-theme canvas image export on white, CSV rows, transparent 2D SVG, and forced-redraw transparent current-scene 3D vector SVG; restores the user's theme synchronously |
| `ctxmenu.js`, `theme.js`, `activitybar.js` | Context menus, System/Light/Dark preference with live OS updates, export-time theme helpers, bright bag status pill |
| `console.js` | Permanent rightmost **Console** view tab (non-closable, excluded from tab/YAML persistence): shows `catalog.parse_errors` as plain text with an error-count badge |
| `plotting_tools/rawtopic/rawtopic.js` | `RawTopicTool`: full undecimated ROS text with stale-request protection, Refresh, Download .txt, and its own inspector props |
| `timeutil.js`, `cammath.js`, `yaml.js` | Pure helpers for axis steps/markers, camera offset math, and YAML serialization/parsing |
| `timeline_map.js` | Pure compact-period normalization/mapping, cache signatures, finite seek/click decisions, compact-safe centering, wall-clock throttle, playhead/span geometry, and single-message selection matching |
| `trajectory.js`, `plotting_tools/mapview/tf_tree.js` | Pure position helpers and TF graph/quaternion/lifetime/link math |
| `plotting_tools/colormap.js`, `scene.js` | Pure ParaView mapping/range/interpolation/legend descriptors; shared canvas painter and SVG serializer |
| `plotting_tools/plot3d/plot3dmath.js`, `scene3d.js` | Pure projection/cube-hull math and the retained matplotlib-style 3D scene used by canvas and SVG |

### 4.2 State and persistence

`state.js` deliberately uses a shared mutable object rather than a reactive framework. Important fields include `rec`, `epoch`, `panes`, `tabs`/`activeTab`, `currentT`, `tView`, `timeSel`, `selection`, `topicSel`/`topicSelAnchor`, `messageSel` (exactly one ROS sample), `pinned`, `overrides`, `partVis`, `trace`, `infoLayers`, `evOrder`/`evStyle`, `hudTopics`, `inspector`, `themePref` versus effective `theme`, and playback/base-map preferences. Raw panes persist only `rawTopic: {partId, topicName}`; fetched `rawText`/`rawMeta` are runtime data and are never serialized.

`state.panes` is always the **active tab's array**. Tab switching re-points that reference; modules should mutate the array in place rather than replacing it casually. Topic identity in selection/pin/override structures is generally `partId|topicName` (the browser adapter `adaptCatalog` maps the schema-3.0 object catalog onto the internal part-shaped model: `rec.parts` = objects, `part.topics` = intrinsic main-TF segment topics first + connected topics (incl. sub-TF topics), `part.sub_tfs` = sub-TF frame list, `topic.name` = full path, `topic.label` = display name), while the recording path is the topic's full free-form path (data topics never live under `/mviz/`).

Browser preferences are persisted under `mviz-*` keys, including `mviz-tabs`, `mviz-pins`, `mviz-props`, `mviz-mode`, `mviz-theme`, `mviz-basemap`, `mviz-buildings`, `mviz-layers`, `mviz-compact`, `mviz-density`, `mviz-search`, `mviz-evorder`, `mviz-evstyle`, `mviz-ned`, `mviz-autorefresh`, and HUD keys. These are browser-local UI preferences, not changes to the recording. Persistence is not universal: `partVis` and trace toggles are session-only; rate, graticule/terrain, timeline visibility, event collapse, HUD expansion, current selections/time, and 3D rotation/zoom are not generally persisted; manual floating move/resize has caveats. The bottom theme toggle pins an explicit effective Light/Dark choice and leaves System mode.

### 4.3 Pane lifecycle and drag-and-drop

`renderViewports()` is the central rebuild operation. Before creating new panes it:

- removes the master clock tick handler;
- disconnects resize observers and window listeners;
- destroys Leaflet/canvas fallbacks, Cesium viewers, and Chart.js charts;
- clears per-pane viewer/chart references and rebuilds the grid.

This teardown is necessary because a destroyed Cesium viewer's `.clock` getter can throw. The resize call for a live Cesium pane is `viewer.cesiumWidget.resize()`.

Each pane gets `p.tool = new TOOLS[p.type](p)` and the tool owns both `render(body)` and `props(el)`. `RawTopicTool` handles `type: "raw"` inspector tabs; its body is assigned to `p.bodyEl` so asynchronous refreshes can verify that the pane is still connected. Empty tabs render a `.vp-empty` drop target. Floating panes move between the grid and `#float-layer`; docking reinserts them and re-runs layout.

Drag payloads are `application/x-mviz-topic` for one topic and `application/x-mviz-topics` for a multi-selection. `dropSelectionOnPane()` implements the user-facing rules: one usable topic → time plot, two → XY, three numeric scalars → 3D, more than three → hint. `dropTopicOnPane()` also implements ordinary multi-curve drops, automatic dual-axis assignment, third-numeric-topic conversion to 3D, and Shift-drop 3D creation/extension. Quaternion/text/matrix/relative-state topics are rejected for ordinary plots; `isNumericTopic()` accepts only finite, non-binary scalar series for 3D axes. Topic multi-selection for plotting remains independent from the exactly-one `messageSel` used by timeline message inspection.

### 4.4 `PlottingTool` base class

`plotting_tools/plotting_tool.js` defines the shared contract:

```js
class PlottingTool {
  constructor(pane) { this.pane = pane; this.api = api; }
  render(bodyEl) { /* subclass */ }
  update(t) { /* optional per-tick redraw */ }
  props(el) { /* subclass settings UI */ }
}
```

The base class also supplies:

- PNG/JPG buttons for every tool and CSV/SVG buttons for plot tools;
- selection `filter` versus `highlight` mode and event-overlay toggle;
- ParaView-style `colorBy` transfer-function editor (custom control points, RGB/HSV/Lab interpolation, log mapping, inversion, discrete colors, clamp/grow/manual ranges, special-value colors) and cached range/sampling helpers;
- lazy `import()` of `panes.js` and `exportpane.js` inside handlers.

The module must remain **acyclic at evaluation time** because subclasses execute `class X extends PlottingTool` while modules are being evaluated. It statically imports only the low-level API/state/colormap dependencies; higher-level modules are lazy-loaded in callbacks. New tools should follow that rule and keep their own `props()` UI in their own file.

### 4.5 Renderers

**MapViewTool / Cesium.** `view3d.js` creates a `Cesium.Viewer` with built-in widgets disabled, `baseLayer: false`, and `preserveDrawingBuffer: true` for image export. It builds sampled position properties, track polylines, track points, markers/labels, primitive models, and TF arrows. Base maps use Cesium 1.148 constructor APIs: `new OpenStreetMapImageryProvider({url})` and `new UrlTemplateImageryProvider({url})`; older `fromUrl` statics are not used. Terrain uses `ArcGISTiledElevationTerrainProvider.fromUrl(TERRAIN_URL)` with `EllipsoidTerrainProvider` fallback. `frameAllTracks()` clears tracked/anchor transforms and fits a world-space `BoundingSphere`, never a lon/lat rectangle, so dateline-crossing recordings cannot produce a degenerate near-surface camera. Graticules use a synchronous 100 m altitude offset to avoid ellipsoid z-fighting without asynchronous ground-geometry readiness. Globe capture/export calls full `viewer.render()` rather than bare `scene.render()`, keeping entity and data-source state current before canvas readback. `renderViewports()` tears down an `initializedPanes` registry so replaced panes and inactive tabs cannot leave viewers or render loops running offscreen.

The globe initialization is wrapped in a fallback chain: Cesium → `renderLeafletMap()` → `renderCanvasGlobe()` → explanatory unavailable UI. This keeps the non-WebGL application functional. `leaflet_map.js` draws tiled base layers, tracks, and current markers; `canvas_globe.js` projects a sphere onto a 2D canvas and supports drag rotation, wheel zoom, and double-click reset.

OSM buildings are intentionally **not** `CesiumOSMBuildings` (which needs an ion token). Pure `osm.js` builds an Overpass query and parses building ways/heights; `view3d.js` tries multiple mirrors, detects XML/HTML error pages even with HTTP 200, applies retry/cooldown, extrudes polygons, and caches a bbox only after success. Async callbacks re-check `pane.viewer === v` before touching entities because panes can be rebuilt while a request is in flight.

**Plot2DTool / Chart.js.** `plot2d.js` creates one Chart.js line chart per pane. `plotDatasets()` handles ordinary time series, position components, step/constant lines, XY sampling, selection filtering, and value-based point colors. `cursorPlugin` draws the current-time line/markers; `overlayPlugin` draws selection shading, segment names, and event lines/rings; `colorbarPlugin` draws the ParaView scalar bar in a reserved right margin. `applyLimits()` applies automatic/fixed `x`, `y`, and `y1` limits. The canvas context menu finds the nearest visible curve by pixel distance and offers removal/axis movement.

**Plot3DTool / retained custom scene.** `plot3d.js` owns interaction and redraws but delegates geometry to two pure modules. `plot3dmath.js` validates/pads limits, generates nice ticks, applies `rx`/`ry` rotation and perspective, constructs twelve cube edges, computes the projected convex hull, and selects emphasized boundary axes (with projected-length scoring). `scene3d.js` builds renderer-independent primitives for three shaded back panes, grids, cube edges, boundary ticks and unit-aware titles, time-ordered trajectory, far-to-near points, event/current-time rings, and the scalar bar. Nearly edge-on tick labels are thinned to prevent collisions. `scene.js` paints those primitives to Canvas2D and serializes the same objects as absolute SVG geometry. Pointer capture handles drag, wheel handles zoom, double-click resets, and `ResizeObserver` redraws. `exportpane.js` forces one final `_draw3d()` and serializes that exact scene—no raster image, fixed flat chart, or root 2D transform. `limits3`, `selMode`, `showEvents`, and `colorBy` remain pane state.

### 4.6 Clock, selection, and camera math

`clock.js` uses the first live globe viewer as master when available. With no WebGL viewer it creates a fallback `Cesium.Clock` and ticks it with a 50 ms timer, so playback and linked plots still work. `applyClockConfig()` sets start/stop from `timeSel` or the full recording, `CLAMPED` for Once and `LOOP_STOP` otherwise, and a signed multiplier for Backwards. `seek()` clamps to a finite target in the selected period and calls `centerTimeView(true)`, allowing an explicit seek to recenter from outside the old window. Tick-driven centering uses a wall-clock throttle, so backward playback and high rates behave consistently. `stableCenteredView()` keeps a window fixed when it or the candidate contains compact geometry; it also prevents a delayed catch-up jump after playback leaves a frozen window across compact spans. Ordinary regions still center normally, and drag gestures temporarily suppress rerendering.

`selection.js` stores selected part IDs and computes either one position or the average of several. `partPositionAt()` clamps to the position topic's lifetime, which keeps follow alive after a dead part's last sample. Camera modes are:

- `free`: independent world camera used by Home/Top; follow processing leaves it unchanged;
- `follow`: Cesium `trackedEntity` orbit following;
- `frame`: rigid transform in the anchor ENU frame;
- `attach`: rigid transform in ENU composed with the body TF quaternion;
- `frozen`: retain the current transform/pose.

`camAttach`, `camLookAt`, and `camRot` add an explicit anchor, a second look-at target, and fixed heading/pitch/roll offsets. Rigid offsets are captured as **vectors** relative to the anchor using `camera.positionWC`, then stored across loop wraps. Pure `cammath.js` converts between local `(x=east,y=north,z=up)` and heading/pitch/range and clamps engagement range. Home resets any anchor transform to `Matrix4.IDENTITY`, enters `free`, and uses `frameIsometric()` with a track bounding sphere and a 45° / −35.264° local view direction. `frameAllTracks()` uses the same dateline-safe bounding-sphere principle for a top-down fit. `frameGlobe()` uses a nonzero destination such as `Cartesian3.fromDegrees(0, 0, 2.5e7)`; setting the destination to `Cartesian3.ZERO` can break Cesium camera-changed handling.

The NED widget uses the camera `viewMatrix` rotation, not a projection of the camera position; clicking it opens an NED/ENU/ECEF chooser menu rather than cycling directly. TF arrows and model orientation use the composed ENU/body quaternion; quaternion series are always read through `series.q`.

### 4.7 Timeline, inspector, tabs, and reload

`timebar.js` owns the timeline DOM and its interactions. It renders sticky time/segment/event rows, variable-height overlapping segment lanes, event sublevels and SVG shapes, part/topic rows, lifetime lines/dots, and the playhead pill. Its wheel handler returns early over `.tl-label` so the list can scroll natively. `timeutil.js` supplies pixel-aware `niceStep()` and strict previous/next marker helpers.

Clicking an individual topic dot calls `selectMessage()` and replaces the single global `state.messageSel`; it does not add to the topic multi-selection used for plotting. `messageinspect.js` fetches that exact sample through `api.js`, shows deterministic full ROS text in a read-only textarea, and supports full-message copy or native partial selection. Request sequence checks and `messageSelMatches()` prevent stale responses/highlights. Listener generations created with `AbortController` prevent duplicate timeline handlers after in-place reloads. The playhead uses shared `playheadFraction()`/`clampPlayheadX()` geometry and stays glued to the timeline's visible scroll viewport.

The selected-topic counter is the bottom bar's left-most item and density pills are on its right. Dot stride is computed from visible-window loaded/retained samples and lane width; adjacent retained samples closer than 8 px become non-interactive crowd bars, while zooming restores individual clickable dots. Dots have no value-hover tooltip: clicking one inspects exactly one ROS message. Ctrl+wheel uses a bounded exponential zoom and Ctrl+drag commits once from a frozen starting view. Event kinds reorder only through their dedicated `.ev-drag-handle`.

Compact periods are implemented by pure `timeline_map.js`: records are clamped/sorted/merged, ordinary gaps share remaining width, compact spans retain internal linear time mapping, and `timeToX()`/`xToTime()` invert the same segments used by every row, selection, playhead, and mouse gesture. Requested widths total at most 60% of the lane unless compact records cover the full recording. The map cache key includes lane width, `tView`, and the active tab's compact-record signature, preventing stale geometry after tab switches or reloads. Axis labels are suppressed in compact zones and pixel-spaced elsewhere. Left-click opens Compact/Expand/Remove actions without arming `timeSel` or changing clock bounds; right-click toggles `collapsed` while retaining the record. During compact-geometry playback the clock and playhead continue; only automatic recentering of the visible time window is suppressed around active compact spans, with no delayed catch-up jump. Explicit seeks may still recenter intentionally. This is distinct from pause, FRZ camera freeze, and TF/lifetime clamping.

`settings.js` only switches on `state.inspector.kind` and delegates to `general.js`, `tabs.js`, `timebar.js`, `messageinspect.js`, or `pane.tool.props()`. This prevents the settings panel from becoming a second copy of every feature's UI. Choosing any non-message target clears the single-message selection. Topic props include **Inspect topic**, which lazily imports `topicinspect.js` to open or reuse a named raw tab; matrix props use `matrixview.js` for the labeled table.

`tabs.js` serializes pane fields including `type`, `series`, `axes`, `xy`, `mode`, `floating`, `fpos`, `opts`, `camMode`, `camAttach`, `camLookAt`, `camRot`, `showPoints`, `selMode`, `showEvents`, `limits`, `limits3`, `colorBy`, and `rawTopic`, plus per-tab `compactPeriods` (`id/name/t0/t1/width/collapsed`). Raw tabs serialize only the topic identity, never fetched text or response metadata. Hydration drops references to topics that no longer exist and clamps compact bounds to the recording. `yaml.js` is a small pure serializer/parser for the MissionViz subset (nested maps/lists, scalars, flow collections, and clear malformed-input errors); it is not a general YAML library. Config version 2 round-trips compact state and raw-topic references through both `mviz-tabs` and File → Open/Save view config.

`reload.js` fetches the new catalog and **all new series before** assigning `state.rec`, avoiding half-loaded clock ticks. It then clamps time state, removes vanished selections/pins/HUD picks/pane references, rebuilds the sidebar/timeline/viewports, reapplies terrain and clock configuration, seeks to the clamped current time, and saves the reconciled tabs. A selected message survives only if its topic and exact timestamp are still present in the reloaded, potentially decimated **browser series** (the survival check is not a fresh raw-bag lookup). Raw panes whose topics vanished are removed; surviving raw panes have their runtime text cleared and request sequence incremented so stale fetches cannot render. Compact-map caches are invalidated before rebuilding. `watch.js` chooses between automatic reload and a stale badge based on `state.autoRefresh`.

## 5. Testing and CI

### 5.1 Run checks locally

```bash
# Python API and source/UI contract tests
.venv/bin/python -m pytest -q

# Every pure frontend unit/regression suite (Node 22 in CI)
for t in tests/*.test.mjs; do
  echo "=== $t"
  node "$t"
done

# Parse every frontend ES module, recursively
find frontend/js -name '*.js' | sort | while read f; do
  node --check "$f"
done

# Real Chromium workflows (Playwright is optional for ordinary development)
.venv/bin/pip install -r scripts/requirements-docimages.txt
.venv/bin/python -m playwright install chromium
.venv/bin/python -m pytest -q -m browser tests/test_browser_workflows.py
```

`frontend/js/package.json` contains `{"type":"module"}`, allowing `node --check` to parse the files as ESM. The pure helper modules must remain import-free with respect to DOM/Cesium so the Node suites can execute them directly. `pytest.ini` registers the `browser` marker. `test_browser_workflows.py` uses `pytest.importorskip("playwright")`; ordinary Python jobs without Playwright report a skip, while the dedicated CI browser job installs the pinned dependency and Chromium and runs all six workflows explicitly.

### 5.2 What the suites cover

| Suite | Coverage |
|---|---|
| `tests/test_api.py` | Catalog shape and demo invariants; meta/index routes; quaternion binary columns; scalar step/const behavior; orbit/lifetimes; unknown-topic 404; window clamping/decimation; ETag/304; text/event envelopes; SSE; bag download; valid/invalid upload; append-builder round trip; reload diff; watcher file-change detection |
| `tests/test_objects_schema.py` | Schema-3.0 object model: writer→reader round trip, object-tree validation (unknown parents/cycles), shared topic connections, generated TF topics + TFRef links, reactivation, parse-error reporting (offending info ignored), format-guard refusal |
| `tests/test_matrix_raw_topics.py` | Standard Float64MultiArray producer/reader round trips, broadcasting and labels, ragged/per-sample matrices, strict JSON numbers, matrix window decimation, full-topic text, exact single-message lookup, demo 3×3 `aero/Cd`/`aero/Cm` metadata, and six-raw/four-loaded `electronics_bay/status` messages |
| `tests/test_matrix_raw_frontend.py` | Matrix/raw module wiring, raw-route contracts, raw-topic-only persistence, non-scalar plot rejection, and Node-suite execution |
| `tests/test_theme_export.py` | System preference and live OS changes, explicit overrides, same-turn export restoration, white raster compositing, transparent SVG, and Cesium capture-state restoration |
| `tests/test_timebar_regressions.py` | Timeline listener generations, cache invalidation, stable playhead/lifetime geometry, compact-menu clock-bound isolation, message cleanup, pure-helper adoption, and Node-suite execution |
| `tests/test_ui_contract.py` | Required HTML IDs and control order; JS exports; plotting-tool inheritance/props; single backend import path; timeline hooks; tabs/pane hooks; plot/camera/colormap contracts; CI wiring; pure-module wiring; OSM buildings; inspector dispatch; CSS hooks; server routes; message package/demo bag; Dockerfile/CI packaging |
| `tests/colormap.test.mjs` | Six presets, custom control points, linear/log mapping, RGB/HSV/Lab interpolation, inversion, discrete colors, special values, clamp/grow/manual ranges, scalar-bar primitives |
| `tests/buildings.test.mjs` | Overpass query/bbox/output cap, at least four HTTPS mirrors, height rules, way/ring parsing, empty results, XML/HTML/JSON/error-remark failures |
| `tests/frontend_units.test.mjs` | Pixel-aware axis steps, previous/next markers, camera HPR/local round trips and range clamping, YAML scalars/nesting/arrays |
| `tests/matrix_raw_frontend.test.mjs` | Matrix sample formatting, inline values, labeled-table escaping, non-finite values, and raw-topic reference serialization |
| `tests/plot3d.test.mjs` | Limits/ticks, rotation/perspective/zoom, twelve cube edges, hull boundary selection across rotations, retained-scene content, depth order, XML escaping, primitive-for-primitive Canvas/SVG coverage, and rotation-sensitive absolute SVG coordinates |
| `tests/trajectory.test.mjs` | Position-topic preference, ECEF→LLA conversion, vector/quaternion/matrix rows, and metadata broadcasting |
| `tests/tf_tree.test.mjs` | TF graph construction, quaternion composition/slerp, absolute/relative pose reconstruction, lifetimes, kill edges, cycles, and malformed input |
| `tests/timeline_map.test.mjs` | Linear identity, compact inverse round trips, overlap merging, 60% cap, narrow/full-view lanes, invalid input, and endpoint clamping |
| `tests/timebar_regressions.test.mjs` | Per-tab cache signatures, click/seek ordering, finite targets, forward/backward compact freeze without delayed jumps, wall-clock throttle, playhead/lifetime geometry, and exactly-one message selection/cleanup |
| `tests/theme_export.test.mjs` | Transparent SVG scene geometry and light-theme primitive generation without a raster substitute |
| `tests/yaml_roundtrip.test.mjs` | Nested config-v2/compact-period/raw-topic round trips, scalar types, comments/flow collections, empty documents, and malformed YAML errors |
| `tests/test_browser_workflows.py` | Six real-Chromium workflows: live System theme, compact playhead/lifetime/scroll/transport, actual forward/backward playback with compact auto-recenter suppression (the clock continues), matrix/raw-tab persistence and single-message clipboard, byte-identical light exports with transparent SVG/white PNG, and viewer/overlay teardown across rebuilds, pane replacement, and tab switches |
| `tests/test_doc_image_compare.py` | Exact non-globe comparison, identical images, sparse one-level WebGL noise tolerance, and rejection of large or widespread globe changes (run by the Doc images workflow) |

The pytest UI contract tests are **source and packaging contract checks**. The separate browser marker suite exercises the real application in Chromium, including Cesium/WebGL, layout, scrolling, clock behavior, clipboard, downloads, and byte-level export comparisons; it is required in CI rather than left as a manual-only check.

### 5.3 GitHub Actions workflow

`.github/workflows/ci.yml` runs on pushes to `master`/`main`, version tags (`v*`), and pull requests.

| Job | Details |
|---|---|
| `test` | Ubuntu, Python matrix **3.11, 3.12, 3.13, 3.14** with Node 22; installs `requirements.txt`; runs `python -m pytest -q` and the UI contract suite verbosely. Python wrappers also execute their covered Node regressions instead of silently skipping them. |
| `js-syntax` | Node 22; recursively runs `node --check` over `frontend/js`; runs every `tests/*.test.mjs` suite through a wildcard loop |
| `browser` | Python 3.14; installs app dependencies plus pinned `scripts/requirements-docimages.txt`, installs Chromium with system dependencies, and runs `pytest -q -m browser tests/test_browser_workflows.py` |
| `build-image` | Runs after all three test jobs; uses buildx and GitHub Actions cache; builds the container; logs in/pushes to GHCR only for tags; lowercases the repository name for GHCR and tags `latest` plus the ref name |

Workflow permissions are `contents: read`, `packages: write`, and `actions: read` (the latter is needed by the image job's `type=gha` cache). `requirements.txt` selects NumPy 2.5.5 on Python 3.12+ and 2.4.0 on older interpreters; test dependencies include `httpx2==2.18.0` and `pytest==9.2.0`. Playwright and its Chromium pin live in `scripts/requirements-docimages.txt`, shared by deterministic documentation captures and the CI browser job so the two browser workflows use the same runtime.

## 6. Development workflows and gotchas

### 6.1 Routine workflows

```bash
# Fetch the demo generator and regenerate the recording atomically.
# Use the bottom ⟳/auto-refresh for the active file; restart for MVIZ_BAG/startup changes.
git submodule update --init generator
.venv/bin/python generator/cases/launch/make_bag.py
.venv/bin/uvicorn backend.main:app --port 8000

# Build and run the self-contained image
podman build -t missionviz-mvp .
podman run -d --name missionviz -p 8000:8000 localhost/missionviz-mvp

# Or use Docker Compose
docker compose up --build
```

When changing the bag schema or catalog, update `generator/missionviz_msgs/msg/*.msg` (in the MissionViz-Generator repo), `types.py` registration if necessary, the writer in `generator/missionviz/translator/` (`bagio.py`/`rosbag.py`), the reader in `generator/missionviz/reader.py` (BagReader), frontend consumers, and `tests/test_api.py` together. When changing UI behavior, update the relevant source contract in `tests/test_ui_contract.py` and the human-readable `docs/requirements.md` where appropriate.

### 6.2 Hard-won implementation rules

- **One backend path:** do not add direct `fetch("/api…")` or `EventSource` calls outside `api.js`; `test_single_backend_import_path` enforces this.
- **Keep the base tool acyclic:** subclasses extend `PlottingTool` at module evaluation. Use lazy imports for higher-level modules inside handlers.
- **Keep pure helpers pure:** `timeutil.js`, `cammath.js`, `yaml.js`, `colormap.js`, `scene.js`, `plot3d/plot3dmath.js`, `plot3d/scene3d.js`, and `mapview/osm.js` are directly imported by Node tests; do not add DOM/Cesium dependencies to them.
- **Cesium 1.148 APIs:** use constructor-based imagery providers and load `Widgets/widgets.css` explicitly. ES modules are deferred; do not touch `Cesium` at module top level before the CDN/local script is ready—construct Cesium objects lazily inside functions.
- **Viewer teardown:** detach tick handlers and destroy handlers/viewers safely during `renderViewports()`. A destroyed viewer's `.clock` getter may throw. Use `viewer.cesiumWidget.resize()` for resize.
- **Camera math:** use `positionWC` and vector offsets for frame following; preserve offsets across loop wraps. Never use `Cartesian3.ZERO` as a camera destination. Use the camera `viewMatrix` for the NED widget.
- **Quaternions:** wire columns are w-first and frontend attitude data is `series.q` rows `[w,x,y,z]`; do not treat them as scalar `series.v`.
- **Timeline input:** return early from the wheel handler over `.tl-label` so native list scrolling works. Keep the playhead pill clamped and the toolbar wrapping on narrow windows.
- **Async globe work:** after `await`, verify that the pane still owns the same viewer before touching entities. For building loads, compute the camera world position synchronously because `positionWC` may be stale immediately after viewer creation.
- **Overpass is flaky:** retain mirror failover, HTTP/error-page handling, backoff/cooldown, and success-only bbox caching. Show a graceful hint rather than breaking the globe.
- **Atomic bag writes:** use the supplied builder or tmp-file-plus-`os.replace`; otherwise the watcher can read a partial file.
- **Local networking:** prefer `http://127.0.0.1:8000` over `localhost` when container port forwarding is IPv6-flaky. Some environments require rootless Podman because the Docker daemon socket is restricted; use the runtime available on your machine.

### 6.3 Adding a view tool checklist

1. Add a directory under `frontend/js/plotting_tools/` and a class extending `PlottingTool`.
2. Implement `render(body)`, optional `update(t)`, and `props(el)`; keep feature-specific settings in that module.
3. Register the pane type in `TOOLS` in `panes.js` and define its drop/serialization behavior in `panes.js`/`tabs.js` as needed.
4. Route any backend access through `api.js`; add pure calculations to an import-free helper when they can be node-tested.
5. Add or update API/UI contract tests and the relevant Node suite; run the complete local check commands above.
6. Document the user workflow in the relevant `docs/wiki/` task page, update the wiki/landing indexes when adding a page, and record the implementation contract here.

### 6.4 Documentation layout

The README links to the guides as ordinary files in the main repository. `docs/README.md` is the audience-based documentation home; `docs/user-guide.md` is the stable user-guide landing page and preserves anchors published by the older monolithic guide. `docs/wiki/README.md` indexes twelve task-focused user pages plus the stable `trajectory.md`, `tf-tree.md`, and `compact-time.md` deep dives. `docs/developer-guide.md` remains the canonical implementation/API/test reference. `docs/spec.md` and `docs/repo-skeleton.md` are historical v0 design records, not current behavior.

All documentation and `docs/images/` are versioned with the code. No submodule, separate wiki checkout, or documentation build step is required; edit these files and commit them with the related code changes. Relative links, anchors, manifest entries, and image references are checked by `tests/test_ui_contract.py`.

### 6.5 Automated documentation images

`scripts/make_doc_images.py` regenerates the manifest-defined guide image set from the real webapp. `scripts/doc_images_manifest.json` is the single shot inventory: each entry defines the setup name, stable filename, viewport, light/night theme, capture target (`page`, `pane:<type>`, or `selector:<css>`), whether a real Cesium globe is required, and optional readiness/settle overrides. The original four names and files—`overview`, `plot2d`, `timeline`, and `plot3d`—remain stable while the task pages use the additional captures.

The driver starts FastAPI with `MVIZ_BAG` forced to the committed demo and `MVIZ_WATCH=0`, then verifies `/api/meta` opened that exact bag; a developer's alternate-bag environment cannot change a capture run. It opens headless Chromium through Playwright and calls the fixed states in `frontend/js/docshots.js` via `window.MV.docShots.setup(name)`. Those states fix pane layouts, inspectors, selections, playback times, themes, and cameras; they pause every clock and await asynchronous work so a capture cannot advance while rendering settles. Each shot uses an isolated browser context; one shared Chromium process reduces software-WebGL variation, while local vendored assets avoid repeated CDN startup work.

After the readiness/settle waits, the driver stops each viewer's continuous render loop (`useDefaultRenderLoop = false`) and forces one final synchronous `viewer.render()` for every live viewer, so no later frame can replace the capture. Unlike a bare scene render, the full Viewer render updates entity/data-source state before presenting the frame. Chromium runs with `--disable-lcd-text`, so grayscale font antialiasing cannot introduce intermittent RGB fringe pixels. Any uncaught page error fails the shot and removes its partial PNG.

`requiresGlobe` marks setups or captures that need a real Cesium viewer, including globe-dependent inspector UI. `--allow-fallback` skips those shots explicitly when WebGL is unavailable instead of waiting for controls that cannot exist; plot/selector/raw-text shots that do not need a globe remain WebGL-independent. The final log reports captured and skipped counts, and skipped outputs are explicitly reported as not regenerated (existing files are not mistaken for fresh captures). `main.js` only imports and exposes the setup hook.

Before starting the server, `ensure_weblibs()` requires a version stamp and a complete required asset set (including Cesium workers/assets and Leaflet images). If the stamp, versions, or files are wrong or missing, Node 22/npm installs the exact `cesium@1.148.1`, `chart.js@4.6.3`, and `leaflet@1.9.4` packages into a temporary directory. The driver stages complete `cesium`, `chartjs`, and `leaflet` trees, replaces the gitignored targets by rename with rollback rather than merging stale files, and writes the stamp last. CI installs Node 22 for this one-time step. Every browser request outside the local FastAPI origin is then aborted—including CDN fallbacks, OSM/Esri tiles, ArcGIS terrain, and Overpass—so isolated browsers cannot stall on repeated CDN downloads and network imagery is never silently replaced with mocks. `scripts/requirements-docimages.txt` pins Playwright/Chromium and Pillow; upgrade those pins deliberately and let CI recommit the resulting images.

Run locally from the repository root (Node 22/npm is needed only for the first vendoring run):

```bash
python -m pip install -r scripts/requirements-docimages.txt
python -m playwright install chromium
python scripts/make_doc_images.py --out /tmp/mviz-images   # every manifest shot
python scripts/compare_doc_images.py --candidate /tmp/mviz-images --output docs/images
python scripts/compare_doc_images.py --candidate /tmp/mviz-images --check  # report only
# Direct partial regeneration without the comparison step:
python scripts/make_doc_images.py --shots overview,plot2d,matrix-table
```

`.github/workflows/doc-images.yml` runs the comparator unit tests and the same capture/comparison pipeline on every push to `master`/`main` and on manual dispatch. `compare_doc_images.py` requires exact pixels for non-globe UI; for globe captures it tolerates only channel deltas ≤2 with a conservative changed-pixel upper bound ≤0.5%. Meaningful changes and missing originals are copied into `docs/images`, while tiny renderer-only variations keep the existing real capture; missing candidates fail the comparison. Runs are serialized per branch, and significant image changes are committed back with `[skip ci]`, which prevents an infinite CI loop. The workflow needs `contents: write`, and the branch must allow the GitHub Actions token to push. Do not edit the PNGs manually: change the UI or the state definitions in `docshots.js`/manifest, then regenerate locally or let CI do it. Local and CI captures can still differ by a few pixels because of system fonts and software-WebGL rasterization; the CI-generated images are the reference. `test_doc_images_automation` checks the script/hook/workflow wiring, stable original paths, manifest uniqueness, real PNG files, and image references; separate tests cover links, anchors, required pages, and comparator thresholds.
