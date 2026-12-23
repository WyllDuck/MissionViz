# MissionViz MVP (working title; see `docs/` for the full spec)

> **📚 Project Documentation:**
> - [User Guide](docs/user-guide.md) — Comprehensive guide explaining all features, 3D globe, 2D/3D plots, timeline, and workflows.
> - [Developer Guide](docs/developer-guide.md) — Deep technical dive into architecture, server APIs, data model, rosbags, and testing/CI.

Smallest useful demo of the EarthViz/MissionViz idea: **one data file with an
invented multipart launch recording → Python server → webapp** with a 3D globe
(CesiumJS, plain ellipsoid: no terrain, no imagery, no token), a left
parts/topics tree, and a bottom timeline (segments, event markers, per-topic
lifetime bars, draggable playhead).

The invented scenario: stage-1 booster burn → MECO-1 → staging (booster
separates, flies ballistic, impacts at T+481 s) → stage-2 burn with fairing
separation at T+200 s (both halves fall back, impact at T+432 s) → MECO-2 →
kick-stage burn → SECO at T+520 s → coast. The schema-2 demo has 10 parts
(incl. Earth), 63 topics, and 13 events, including absolute ephemerides and
relative TF transforms.

## Run in a container (self-contained, offline-capable at runtime)

```bash
docker compose up --build        # or: docker build -t missionviz-mvp . && docker run -p 8000:8000 missionviz-mvp
# with rootless podman instead:  podman build -t missionviz-mvp . && podman run -p 8000:8000 missionviz-mvp
# open http://localhost:8000
```

The image vendors CesiumJS and Chart.js (installed from npm at image build
time), so the running app needs no internet and no Cesium ion token.

## Run locally

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
git submodule update --init examples      # fetch the demo generator
python examples/make_bag.py               # regenerate data/recordings/invented-ascent-multipart.bag
uvicorn app.main:app --port 8000         # open http://localhost:8000
```

Without the vendored web libs, `index.html` falls back to the pinned
Cesium/Chart.js CDN (needs internet once).

## Webapp

Professional console UI matching the reference design: **System theme by
default** (follows the OS live; explicit Light/Dark choices are persisted),
**right-side settings panel** with grouped sections (Display: theme/map pills,
terrain, graticule, TF tree controls, blue primary "Reset cameras"), system
sans-serif, flat panels, 1 px borders, blue accent for primary actions.

- **Menu bar**: **File** (Open recording… via .bag upload, Reload, Download .bag),
  **Edit**, **View** (splits, zooms, follow, layers, OSM/bare base map, new 3D
  plot pane, settings panel, compact timebar, reset cameras), **Settings**,
  **Help**.
- **Top toolbar**: transport (blue primary ▶ Play / ❚❚ Pause, Reset), rate,
  mode (Loop/Once/Backwards), editable T+ time and selection bounds, theme
  toggle, status line. **Space** toggles Play/Pause outside editable controls.
- **Right — settings panel** (minimizable via ⟨, re-open from the rail):
  Display/TF controls, recording info, **pinned topics** with live
  values, and an **editable inspector** for the selected part/topic (color,
  units, visibility, trace on globe, pin — persisted in localStorage). Matrix
  topics show labeled tables; clicking one timeline sample selects exactly one
  ROS message and shows its complete, copyable plain text.
- **Center — splittable viewports**: each pane is a 3D globe (Cesium), a 2D
  plot (Chart.js), a 3D plot (custom canvas), or a raw ROS topic inspector;
  visualization panes share the time cursor.
  - **3D globe**: base map = **OpenStreetMap** (token-free, default when
    online; bare ellipsoid fallback offline), plus optional terrain with
    depth (ArcGIS), graticule, an optional RViz-style TF tree (RGB frame axes,
    labels, and glowing green parent-child links), and info layers (sun,
    humidity, wind, pressure, temperature). Parts render as cylinder+cone models
    (×100, oriented by their `TF` quaternion), markers, **traces with data
    points**, hover cross-highlight with the timeline. Camera tools
    bottom-left (FIT/FRM/ATC/FRZ), **NED widget** in the corner, **bottom-center
    view tabs** (house **Iso** home at 45° / −35.264°, Top view, Orbit) plus
    KSP-style chips (Labels / Traces / Points / Frames).
  - **2D plot panes**: drop several topics onto one pane for **multi-curve
    plots**; curves with different units automatically go to a **second
    right-hand y-axis** (right-click a curve to remove it or move axes).
    Data points are shown; a red cursor marks the current time; click seeks.
  - **3D plot panes** (View menu, or shift-drop): drop **3 numeric topics in
    drop order** → 3D scatter/line; axes are colored green/blue/red in drop
    order; binary (0/1) and text topics are rejected with a hint. A
    matplotlib-style **cube surrounds the data**, with shaded panes/grids,
    outer boundary axes, nice ticks, and topic names/units. Drag to rotate,
    wheel to zoom, double-click to reset. SVG export serializes the exact
    current projected view as vector geometry.
  - **ROS topic inspector tabs**: **Inspect topic** opens a tab named after the
    topic with every undecimated message and nested field as deterministic plain
    text, plus Refresh and Download .txt actions. Only the topic identity is
    persisted in the view configuration, never the fetched text.
  - **ParaView color mapping** on plots and globe track points: editable
    transfer-function control points, RGB/HSV/Lab interpolation, linear/log
    mapping, inversion, discrete colors, clamp/grow/manual ranges, special
    below/above/NaN colors, and scalar-bar legends.
  - Plot/3D panes **float over the globe** (⤢ button next to ✕, draggable,
    press again to dock back). A floating **altitude profile** plot opens
    bottom-left by default.
- **Bottom — timeline** (minimize ▾ button keeps only time/segments/events =
  compact mode; those rows are sticky while scrolling): part rows (click =
  select/follow, checkbox = show on globe, right-click = info + trace toggle)
  and topic rows (drag onto a view to plot, right-click for details & pin,
  lifetime line + data-point dots). Time axis, segment bar (click = select
  period, dblclick = focus), event markers (fade on overlap, light up in the
  selection). Wheel scrubs time over lanes (list scrolls over names),
  Ctrl+wheel/Ctrl+drag zooms, drag rubber-band selects a period — **when a
  period is selected, all views (globe tracks, 2D/3D plots) show only that
  time data** and playback loops inside it. The selected-topic counter is at
  the bottom bar's left and density pills at its right. Crowded dots aggregate
  into bars and separate on zoom; left-click a selected period for compact
  actions, or right-click to toggle its ~40 px compact span. Compact state
  persists per view tab and in YAML view configs.
- **Bottom — timeline owns the parts/topics list**: part header rows (click
  label = select/follow, shift-click = multi-select → camera follows the
  average position; checkbox = show/hide on globe; right-click = part info)
  and topic rows rendered as **individual data points** (hover a point to see
  its value; drag the row onto a view to plot it; click = HUD readout;
  **right-click = details**: type, dtype (int/float), units, point count,
  first/last emission, lifetime, value at the cursor — plus Pin / Plot in new
  pane / Copy path). Above the rows: time axis, segment bar (click = select
  the period, double-click = focus on it), clickable event markers (labels
  fade when they overlap, full on hover; events inside the selected period
  light up). **Time control**: scroll/trackpad over the timebar scrubs time
  (over the topic-name column it scrolls the list instead),
  Ctrl+wheel zooms the window around the cursor, Ctrl+drag zooms into a
  region, plain drag rubber-band **selects a period** (exact bounds editable
  on top, double-click the selection to focus on it; playback loops INSIDE
  the selection), double-click elsewhere resets, plain click seeks. Red
  playhead marks the cursor.

## API

| endpoint | returns |
|---|---|
| `GET /api/recording` | typed topic catalog from the ROS1 .bag (parts[] with topic metadata, `events[]`, `segments[]` — no series) |
| `GET /api/topics/<path>?t0&t1&max_points` | one topic's windowed series as a compact binary column envelope (server-decimated; `rostopic echo` equivalent) |
| `GET /api/topic-text/<path>` | every message on a topic as full, undecimated ROS plain text (raw inspector tab) |
| `GET /api/topic-message/<path>?t=<s>` | one complete ROS message at the selected bag timestamp, or 404 if none matches |
| `POST /api/recording?filename=x.bag` | replace the in-memory recording with an uploaded ROS1 `.bag` (File > Open) |
| `POST /api/reload` | re-read the active `.bag` from disk (⟳ button); returns a diff of added/removed topics and per-topic time-range/count changes |
| `GET /api/watch` | SSE stream; pushes a `bag` event with that diff when the `.bag` file changes on disk |
| `GET /api/meta` | name, epoch, duration, bag file, part/topic/event counts |
| `GET /api/recording/bag` | download the current .bag |
| `GET /` | the webapp |

## Notebook workflow (live reload)

Produce the recording with the append-style builder — messages are appended as
they are computed and the `.bag` is published atomically on close:

```python
from missionviz_msgs import Rosbag
with Rosbag("data/recordings/mission.bag", epoch="2026-01-01T00:00:00Z") as bag:
    bag.append("/mviz/meta", t=0.0, latching=True, msg_type="missionviz_msgs/RecordingMeta",
               fields={"name": "mission", "epoch": "2026-01-01T00:00:00Z", "duration_s": 600.0,
                       "parts": [...], "segments": [...], "topics": [...]})
    bag.append_series("/mviz/vehicle/speed", "std_msgs/Float64", t=ts, v=values)
```

Run the server with `MVIZ_BAG=data/recordings/mission.bag` (or mount
`./data/recordings` into the container — see `docker-compose.yml`). When the
notebook recomputes the bag, the server detects the file change and notifies
the webapp over SSE (`/api/watch`): with the **auto** toggle next to the **⟳**
button the page reloads automatically (the change diff is shown as a toast);
otherwise the ⟳ button gets a badge and clicking it reimports on demand.

## Data format

Recordings are **ROS1 `.bag` files** (read/written with the pure-Python
[`rosbags`](https://pypi.org/project/rosbags/) library — no ROS install
needed), with a dedicated message package `missionviz_msgs/` (`msg/*.msg`):
latched `missionviz_msgs/RecordingMeta` on `/mviz/meta` (name, epoch,
duration, parts, segments, typed topic catalog), one `missionviz_msgs/Event`
per event on `/mviz/events`, and typed series on `/mviz/<part>/<topic>`.
Schema 2.0 adds `missionviz_msgs/EphemerisSample` for absolute Cartesian
trajectories and `missionviz_msgs/RelativeState` for local parent-child/TF
transforms. Legacy `sensor_msgs/NavSatFix`,
`geometry_msgs/QuaternionStamped`, `std_msgs/Float64`, and `std_msgs/String`
topics remain supported. Matrix-valued constants such as the demo's labeled 3×3
`aero/Cd` use standard `std_msgs/Float64MultiArray` messages with optional
row/column labels; they appear as tables in the UI and are excluded from scalar
plots. The demo recording is generated by
`python examples/make_bag.py` → `data/recordings/invented-ascent-multipart.bag`.
See [schema 2.0-bag](docs/schema-v2-bag.md) for frames, units, wire columns,
and producer examples.

## Layout

```
├── Dockerfile / docker-compose.yml   # packaged server (python:3.14-slim + vendored Cesium & Chart.js)
├── requirements.txt                  # fastapi, uvicorn, numpy, rosbags, lz4 (+ test deps)
├── missionviz_msgs/                  # core ROS1 schema/reader/writer: msg/*.msg, types.py, rosbag.py, bagio.py, matrix.py
├── examples/                       # MissionViz-examples submodule: make_bag.py + write_demo_bag.py
├── data/recordings/*.bag            # THE recordings (ROS1 .bag files)
├── app/main.py                       # FastAPI: /api/recording, /api/topics/*, /api/meta + static webapp
├── app/bagstore.py / encode.py / cache.py   # bag reader, binary wire envelope, LRU
├── app/static/                       # index.html + style.css + js/ ES modules (no build step):
│   │                                 #   main assembles state, topicfetch, ctxmenu, selection, panes,
│   │                                 #   view3d, plot2d, plot3d, timebar, clock, settings, menubar, theme, toolbar
├── app/static/js/                   # one module per visualization area (see AGENTS.md)
├── tests/test_api.py                 # pytest tests against the bag API (TestClient)
└── docs/                             # full product spec, schema, repo skeleton
```

## Tests

```bash
pytest -q -m 'not browser'       # API, contracts, and Node suites when Node is available
find app/static/js -name '*.js' | while read f; do node --check "$f"; done
for t in tests/*.test.mjs; do node "$t"; done

# Real Chromium workflows (optional locally; required in CI)
pip install -r scripts/requirements-docimages.txt
python -m playwright install chromium
pytest -q -m browser tests/test_browser_workflows.py
```

CI runs the Python 3.11–3.14 matrix, recursive ES-module syntax checks, every
`tests/*.test.mjs` suite, five real-Chromium user workflows, and the container
image build.

## Documentation

### Guides

- **[User Guide](docs/user-guide.md)** — end-user introduction, Docker/Podman and development setup, the Cesium globe and camera modes, 2D/3D plots, timeline and topic/message selection, matrix tables, raw ROS inspection, System/Light/Dark themes, light/transparent exports, watch mode, troubleshooting, and bundled UI screenshots.
- **[Developer Guide](docs/developer-guide.md)** — repository architecture, ROS1 `.bag` data model and producer APIs, binary wire protocol, server API reference, frontend ES modules and renderers, testing, CI, and development gotchas.
- **[Feature Wiki](docs/wiki/README.md)** — detailed standalone guides for [trajectory messages](docs/wiki/trajectory.md), the [Earth-view TF tree](docs/wiki/tf-tree.md), and [compact time / timeline UX](docs/wiki/compact-time.md), plus linked [matrix/raw-inspection and theme/export workflows](docs/user-guide.md#74-matrix-constants-and-raw-ros-inspection).

### Reference

- [Recording schema v2.0-bag](docs/schema-v2-bag.md) — absolute ephemerides, relative TF transforms, message definitions, and the versioned wire format.
- [Recording schema v1.0-bag](docs/schema-v1-bag.md) — legacy ROS1 topics, message definitions, wire columns, and live reload (still supported).
- [Requirements and test matrix](docs/requirements.md) — requirements mapped to automated checks.
- [Feature status](docs/feature-status.md) — implemented features and known limitations.
- `AGENTS.md` — compressed project context, commands, and implementation gotchas.
- `.opencode/skills/missionviz/SKILL.md` — data-processing structure and UI style guide.

## Next steps (toward the full spec in `docs/`)

- Real importers (OpenMDAO case-recorder, CSV mapping) writing ROS1 `.bag` via `missionviz_msgs/bagio.py`
- RViz-style type→renderer registry growth (MarkerArray, Path, PointCloud2, OccupancyGrid panes)
- Analysis panels (elevation/range to ground stations), run sets / comparison
- MCAP/ROS2 export, mission review bundles
