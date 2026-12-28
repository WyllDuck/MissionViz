# MissionViz

MissionViz is an open-source **post-processing workbench for Earth-vehicle recordings**. It turns one ROS1 `.bag` file into an interactive web application with a CesiumJS Earth view, linked 2D/3D plots, a parts/topics timeline, events, matrix/raw-message inspection, and synchronized playback.

```text
one recording → FastAPI server → browser ES modules → linked views
```

MissionViz reviews recordings after they have been produced. It does **not** run simulations, accept live telemetry streams, or send commands to vehicles.

## Documentation

- **[User Guide](docs/user-guide.md)** — quick start, learning paths, main console, original UI figures, and links to every task page.
- **[Complete multi-page guide](docs/wiki/README.md)** — twelve cross-linked guides covering setup, recordings, workspace, globe/cameras, plots, color mapping, timeline, raw inspection, layouts, themes/exports, and troubleshooting.
- **[Developer Guide](docs/developer-guide.md)** — architecture, data model, HTTP API, binary wire protocol, frontend modules, testing/CI, and screenshot automation.
- **[Documentation home](docs/README.md)** — audience-based index, deep dives, and technical references.
- **[Recording format](docs/recording-format.md)** — the normative recording format (object-based schema 3.0-bag).

The guide includes real application screenshots stored in [`docs/images/`](docs/images/). They are regenerated from the real UI by the Doc images workflow; see [Automated documentation images](docs/developer-guide.md#65-automated-documentation-images).

## Included demo

The prebuilt recording is an invented multipart ascent followed by orbital coast: booster burn and staging, stage-2 flight with fairing separation, kick-stage burn, SECO, and coast. The schema-3 demo contains 13 objects, 62 topics, and 13 events, including absolute ephemerides, relative-position objects (electronics bay/antenna), abstract objects (telecom/electrical grids), scalar telemetry, two labeled 3×3 matrix constants, and sparse messages for raw inspection.

Use it to learn the interface before opening your own recording. The demo generator, the `missionviz` generation module, and the `missionviz_msgs` message-definitions package live in the separate [MissionViz-Generator](https://github.com/WyllDuck/MissionViz-Generator) submodule (`generator/`); the application imports the definitions from there, and the container image bundles them.

## Run with Docker or Podman

```bash
# Docker Compose; mounts ./generator/cases/launch for notebook/reload workflows
docker compose up --build

# Plain Docker
docker build -t missionviz-mvp .
docker run --rm -p 8000:8000 missionviz-mvp

# Rootless Podman
podman build -t missionviz-mvp .
podman run --rm -p 8000:8000 localhost/missionviz-mvp
```

Open **http://127.0.0.1:8000**. Using `127.0.0.1` rather than `localhost` avoids IPv6/port-forwarding problems on some Linux container setups.

The image vendors CesiumJS 1.148.1, Chart.js 4.6.3, and Leaflet 1.9.4. No Cesium ion token is required. The application itself can run offline; OSM/satellite tiles, ArcGIS terrain, and Overpass buildings still require network access. See [Getting started](docs/wiki/getting-started.md) and [Globe and cameras](docs/wiki/globe-cameras.md).

To select another recording with Compose, place it in the mounted recordings directory and set the **container** path:

```bash
cp /absolute/path/to/recording.bag generator/cases/launch/
MVIZ_BAG=/app/generator/cases/launch/recording.bag docker compose up --build
```

Or use **File → Open recording…** in the webapp. **File → Download recording (.bag)** downloads the active recording.

## Run a development server

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
git submodule update --init generator          # schema package + demo generator
.venv/bin/python generator/cases/launch/make_bag.py  # optional: regenerate the demo
.venv/bin/uvicorn backend.main:app --port 8000
```

Then open **http://127.0.0.1:8000**. To use a different file without changing the default:

```bash
MVIZ_BAG=/absolute/path/to/recording.bag .venv/bin/uvicorn backend.main:app --port 8000
```

Without vendored web libraries, `index.html` can use pinned CDN fallbacks, which requires internet access. The container image is the reproducible self-contained option.

## Capabilities

| Area | Highlights | Guide |
|---|---|---|
| Earth view | OSM/satellite/bare base maps, terrain fallback, graticule, Overpass buildings, tracks/models/points, info-layer shells, and RViz-style TF axes/green links | [Globe and cameras](docs/wiki/globe-cameras.md), [TF tree](docs/wiki/tf-tree.md) |
| Cameras | Follow/orbit, rigid ENU Frame, body-frame Attach, Frozen, FIT, isometric/Top/Orbit, look-at/fixed rotation, and NED/ENU/ECEF widget | [Camera controls](docs/wiki/globe-cameras.md#camera-modes) |
| 2D plots | Multi-curve time plots, automatic/manual dual Y axes, X-vs-Y, click-to-seek, current-time markers, limits, events, and period filter/highlight | [2D plots](docs/wiki/plot-2d.md) |
| 3D plots | Three ordered numeric axes, green/blue/red boundary framework, matplotlib-style cube/grid/ticks, topic names/units, rotate/zoom/reset, events, and exact-current-view SVG | [3D plots](docs/wiki/plot-3d.md) |
| Color mapping | ParaView-style presets/control points, RGB/HSV/Lab interpolation, linear/log mapping, inversion, discrete colors, range modes, special values, and scalar bars | [Color mapping](docs/wiki/color-mapping.md) |
| Timeline | Sticky time/segment/event rows, eight event shapes, search, Excel-style topic multi-selection, drag-and-drop plotting, density/crowd aggregation, compact mode, and persisted compact periods | [Timeline and playback](docs/wiki/timeline-playback.md), [Compact time](docs/wiki/compact-time.md) |
| Inspection | Context-sensitive inspector, pinned live values, HUD, labeled `Float64MultiArray` tables, full undecimated raw-topic tabs, and exactly one copyable selected ROS message | [Workspace](docs/wiki/workspace-selection.md), [Matrix and ROS inspection](docs/wiki/data-inspection.md) |
| Workspace | Independent view tabs, split/float/dock/resize, config-v2 YAML export/import, and explicit local-versus-session persistence | [Tabs and layouts](docs/wiki/tabs-layouts-preferences.md) |
| Themes and export | System/Light/Dark preferences; light PNG/JPG on opaque white; transparent light-geometry SVG; CSV, raw TXT, YAML, and BAG downloads | [Themes and exports](docs/wiki/themes-exports.md) |
| Recording updates | File upload/download, manual in-place reload, atomic file replacement, SSE change notification, and optional auto-refresh | [Recordings and watch mode](docs/wiki/recordings-watch.md) |

The top bar contains Start, Previous, Play/Pause, Next, End, Loop, Rate, and Mode. **Space** toggles playback outside form controls. The bottom status bar keeps the selected-topic counter at the far left and playback, density, theme, bag-status, reload, and auto-refresh controls at the right.

## Recording format and notebook updates

Recordings are ROS1 `.bag` files read/written with the pure-Python [`rosbags`](https://pypi.org/project/rosbags/) library; no ROS installation is required. The format is **schema 3.0-bag** (object-based): the latched `/mviz/meta` catalog describes the recording, segments, events, and the flat topic list; objects are a time series of snapshots on `/mviz/objects`; topic membership comes from the per-object `/mviz/objects/<id>/topics` lists.

**Positions and TF transforms come only from the two missionviz message types:**

- `missionviz_msgs/EphemerisSample` — absolute Cartesian state (position, velocity, acceleration, orientation, …);
- `missionviz_msgs/RelativeState` — local state in a reference frame (`reference_id` → `target_id`), which builds the TF graph.

Object snapshots and event locations carry these same two messages (`position_kind` selects none/ephemeris/relative); the globe, the TF graph, and the camera modes all consume them. Data topics use ordinary ROS types (`std_msgs/Float64`, `std_msgs/String`, `geometry_msgs/QuaternionStamped`, `std_msgs/Float64MultiArray`) under their own free-form paths — never under `/mviz/`. See the [schema references](docs/README.md#technical-references) for fields, units, frames, and wire columns.

For a notebook/recompute workflow, write the bag **atomically** (temporary file plus `os.replace`). The server polls the active file, broadcasts a diff over `GET /api/watch`, and the browser either refreshes in place or marks the bottom bag pill as changed. The bottom **⟳** button performs the same reload on demand; **File → Reload** instead reloads the browser page. See [Atomic reload and watch mode](docs/wiki/recordings-watch.md#atomic-reload-and-watch-mode).

## Tests and CI

```bash
# Python API/contract suites and pure Node suites wrappers
.venv/bin/python -m pytest -q -m 'not browser'

# Recursive ES-module syntax check and every pure frontend suite
find frontend/js -name '*.js' | sort | while read f; do node --check "$f"; done
for t in tests/*.test.mjs; do node "$t"; done

# Real Chromium workflows (required in CI; optional locally)
.venv/bin/pip install -r scripts/requirements-docimages.txt
.venv/bin/python -m playwright install chromium
.venv/bin/python -m pytest -q -m browser tests/test_browser_workflows.py
```

GitHub Actions runs the Python 3.11–3.14 matrix, recursive JavaScript syntax checks, all Node suites, six real-Chromium workflows, and the container image build. A separate Doc images workflow regenerates the guide screenshots on `master`/`main` pushes and manual dispatch, then uses pixel-aware comparison before auto-committing significant changes. See the [Developer Guide](docs/developer-guide.md#5-testing-and-ci) for suite ownership and the [requirements matrix](docs/requirements.md).

## Project layout

```text
├── app/                     # FastAPI server, bag reader/cache/encoder, static webapp
├── generator/               # MissionViz-Generator submodule: missionviz_msgs/ package
│                            # + cases/launch/ (demo generator + committed demo .bag,
│                            #   the app's default recording)
├── docs/                    # user/developer guides, wiki, schemas, real UI images
├── scripts/                 # deterministic documentation-image driver/manifest
├── tests/                   # pytest, real-Chromium workflows, and Node suites
├── Dockerfile               # self-contained python:3.14-slim image
└── docker-compose.yml       # port 8000 + recordings volume + MVIZ_BAG
```

For current behavior, use the [User Guide](docs/user-guide.md) and [Developer Guide](docs/developer-guide.md).
