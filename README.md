# MissionViz MVP (working title; see `docs/` for the full spec)

Smallest useful demo of the EarthViz/MissionViz idea: **one data file with an
invented multipart launch recording → Python server → webapp** with a 3D globe
(CesiumJS, plain ellipsoid: no terrain, no imagery, no token), a left
parts/topics tree, and a bottom timeline (segments, event markers, per-topic
lifetime bars, draggable playhead).

The invented scenario: stage-1 booster burn → MECO-1 → staging (booster
separates, flies ballistic, impacts at T+481 s) → stage-2 burn with fairing
separation at T+200 s (both halves fall back, impact at T+432 s) → MECO-2 →
kick-stage burn → SECO at T+520 s → coast. 5 parts (incl. Earth), 14 topics,
11 events.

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
python scripts/make_trajectory.py        # regenerate data/recording.json
uvicorn app.main:app --port 8000         # open http://localhost:8000
```

Without the vendored web libs, `index.html` falls back to the pinned
Cesium/Chart.js CDN (needs internet once).

## Webapp

Professional ParaView/RVIZ-style console UI (system sans-serif, flat panels,
1px borders, blue accent) with a **light/dark theme toggle** (persisted in
localStorage; globe, scene and plots follow the theme).

- **Menu bar**: **File** (Open recording… via upload, Reload, Download JSON),
  **Edit** (clear selection, select all parts, unpin all), **View** (split
  vertically/horizontally, single view, zoom to selection / all, follow
  selection, toggle side panel & timeline, reset cameras), **Settings**
  (theme, loop playback), **Help** (about).
- **Top toolbar**: transport (▶ Play / ❚❚ Pause, Reset), playback rate
  (1×/10×/20×/60×), playback **mode** (Loop / Once / Backwards), an editable
  exact-time field (type to seek), editable selection bounds when a period is
  selected, theme toggle, live status line.
- **Left — side panel**: recording info, **pinned topics** with live values
  at the cursor (persisted), and an **editable properties panel** for the
  selected part/topic (color, units, visibility, pin — persisted in
  localStorage and applied to tracks, models, bars and plots).
- **Center — splittable viewports**: each pane is a 3D globe (Cesium) or a
  plot pane (Chart.js); all panes share the time cursor. Plot panes show a
  red cursor at the current time and click-to-seek. Pane headers allow
  reverting to 3D or closing the pane. Each 3D pane has a **camera tool
  cluster bottom-left** (`FIT` = fit the selected part into the window,
  `FRM` = camera rigidly follows the part's reference frame for as long as it
  is engaged, `FRZ` = freeze the reference frame at its current position) and
  a **NED axes widget** in the corner showing the current viewing orientation.
  Selecting a part in the timeline centers the view on it (multi-select =
  average position). Each part renders as a cylinder+cone model (exaggerated
  ×100) whose orientation is driven by its `TF` quaternion topic, with the
  ROS-style X(red)/Y(green)/Z(blue) frame arrows (View > Part frames), plus
  its track and marker; dead parts freeze at their last sample. **Hovering a
  trajectory on the 3D map highlights it** (thicker, brighter track + bigger
  marker, and the part's timeline row lights up; hovering the timeline row
  highlights the 3D track too). Layers
  (View menu): graticule (default on), terrain with depth (ArcGIS
  WorldElevation3D, default on when online — the offline Docker image keeps
  the plain ellipsoid), TF axes, and **information layers** that tint the
  globe from earth topics (sun illumination → night shading, humidity, wind,
  pressure, temperature) at the current time.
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
| `GET /api/recording` | the recording: `parts[]` (topics with decimated series + `t_start`/`t_end` lifetimes), `events[]`, `segments[]` |
| `POST /api/recording` | replace the in-memory recording with an uploaded JSON (File > Open) |
| `GET /api/meta` | name, duration, part/topic/event counts |
| `GET /` | the webapp |

## Layout

```
├── Dockerfile / docker-compose.yml   # packaged server (python:3.14-slim + vendored Cesium & Chart.js)
├── requirements.txt                  # fastapi, uvicorn, numpy (+ test deps)
├── scripts/make_trajectory.py        # generates the invented multipart launch
├── data/recording.json               # THE data file: parts, topics, events, segments
├── app/main.py                       # FastAPI: GET/POST /api/recording + static webapp
├── app/static/                       # index.html + app.js + style.css (menus, panes, globe, plots, timeline)
├── tests/test_api.py                 # pytest smoke tests (TestClient)
└── docs/                             # full product spec, schema v0, repo skeleton (from planning)
```

## Tests

```bash
pytest
```

## Docs & context

- `AGENTS.md` — compressed project context (data model, API, UI map, gotchas, commands)
- `.opencode/skills/missionviz/SKILL.md` — data-processing structure + UI style guide

## Next steps (toward the full spec in `docs/`)

- HDF5 recording schema v0 (`docs/schema-v0.md`), real importers (OpenMDAO case-recorder, CSV mapping)
- Analysis panels (elevation/range to ground stations), run sets / comparison
- MCAP export, mission review bundles
