# Getting Started with MissionViz

[User Guide](../user-guide.md) › [Wiki index](README.md) › Getting started

This guide takes you from zero to a running MissionViz console: the three ways
to start the app (Docker, Podman, development server), what works online and
offline, and a first tour of the interface. For the recording file itself and
the reload/watch workflow, continue with
[Recordings & watch mode](recordings-watch.md#atomic-reload-and-watch-mode).

> **Scope:** MissionViz is a **post-processing workbench** for Earth-vehicle
> recordings. It reviews one recorded `.bag` file after the fact — it does not
> run simulations, accept live telemetry streams, or send commands to vehicles.

## Contents

1. [What you need](#what-you-need)
2. [MissionViz in one picture](#missionviz-in-one-picture)
3. [Run with Docker or Podman](#run-with-docker-or-podman)
4. [Run a development server](#run-a-development-server)
5. [Online and offline behavior](#online-and-offline-behavior)
6. [A first five-minute tour](#a-first-five-minute-tour)
7. [Troubleshooting startup](#troubleshooting-startup)

## What you need

MissionViz is one data file plus one server process:

```text
one ROS1 .bag recording → FastAPI server → browser webapp (CesiumJS globe + plots + timeline)
```

- **Container route:** any machine with Docker or Podman. The image is
  self-contained — CesiumJS, Chart.js, and Leaflet are vendored into it at
  build time, and no Cesium ion token is required.
- **Development route:** Python 3.11–3.14 (the CI matrix tests all four),
  plus the pinned `requirements.txt` (`fastapi 0.165.2`,
  `uvicorn[standard] 0.55.0`, `rosbags 0.11.11`, `lz4 4.4.5`, `numpy`).
- **A browser with WebGL** for the 3D globe. Without WebGL the rest of the
  app — timeline, plots, inspector — still works; see
  [Online and offline behavior](#online-and-offline-behavior).

The repository ships a demo recording,
`generator/cases/launch/invented-ascent-multipart.bag` (an invented multipart
ascent to orbit: 13 objects, 73 topics (62 user + 11 generated position), 13 events, 7 segments, 6,000 s), so you can
explore immediately before opening your own file.

## MissionViz in one picture

![MissionViz main console: top menu and transport, Cesium globe pane with recorded tracks and a floating altitude profile, right settings panel, bottom timeline, and status bar](../images/ui-overview.png)

*Figure 1 — the first-run tab: a Cesium globe with recorded tracks plus the
floating altitude profile (bottom-left), the right settings panel, and the
bottom timeline. Automated captures block external tiles, so the globe shows
the bare ellipsoid; online browsers default to the OSM base map.*

The console has five regions:

| Region | Purpose |
|---|---|
| Top menu bar + transport | File / Edit / View / Settings / Help menus; below them the playback transport (Start, Previous, Play/Pause, Next, End, Loop) with Rate and Mode selectors |
| View tab bar | Switch between independent pane layouts; `+` adds a new, empty tab |
| Center viewports | Globe, 2D plot, 3D plot, and raw topic panes; panes split, float, and close |
| Right settings panel | The single-target inspector: general display controls, recording info, pinned values, and the selected target's properties |
| Bottom timeline + status bar | Time axis, segments, events, part/topic rows; the 28 px status bar carries the `X/Y selected` counter (left), playback readouts, density pills, theme, and recording controls (right) |

All times are seconds relative to the recording epoch, shown as `T+…s`.
Everything visualizes one shared master clock: seeking or playing updates the
globe, plots, playhead, pinned values, and HUD together.

## Run with Docker or Podman

From the repository root:

```bash
# Docker Compose (builds the image, publishes port 8000, mounts ./generator/cases/launch)
docker compose up --build

# Plain Docker
docker build -t missionviz-mvp .
docker run --rm -p 8000:8000 missionviz-mvp

# Rootless Podman
podman build -t missionviz-mvp .
podman run -d --name missionviz -p 8000:8000 localhost/missionviz-mvp
```

Then open **http://127.0.0.1:8000**. Prefer `127.0.0.1` over `localhost`:
`localhost` is IPv6-flaky with rootless Podman/pasta port forwarding on some
Linux setups.

What the container gives you:

- A two-stage image: a Node stage vendors **Cesium 1.148.1**, **Chart.js
  4.6.3**, and **Leaflet 1.9.4** from npm at build time; the runtime stage is
  `python:3.14-slim` with the pinned Python dependencies.
- The Compose file mounts `./generator/cases/launch` into the container at
  `/app/generator/cases/launch` and sets `MVIZ_BAG` (default
  `/app/generator/cases/launch/invented-ascent-multipart.bag`), so a notebook on the
  host can replace the recording while the server runs — the basis of the
  [atomic reload and watch workflow](recordings-watch.md#atomic-reload-and-watch-mode).
- To use a different recording, set `MVIZ_BAG` or drop the file into
  `./generator/cases/launch`.

## Run a development server

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
git submodule update --init generator          # fetch MissionViz-Generator (schema + demo generator)
.venv/bin/python generator/cases/launch/make_bag.py  # regenerate the demo .bag
.venv/bin/uvicorn backend.main:app --port 8000
```

Then open **http://127.0.0.1:8000**.

Things to know about the dev route:

- **The server opens the active bag at startup**; the path comes from
  `MVIZ_BAG`. When that file is **replaced atomically** (temporary file +
  rename — the `missionviz_msgs` `Rosbag` builder writes `<name>.bag.tmp` and
  renames it on close), the running server picks the new recording up through
  the bottom-bar **⟳** button or watch auto-refresh — **no restart needed**.
  Restart only to point `MVIZ_BAG` at a different file, or to clear a bag
  error caused by a non-atomic (half-written) replacement. See
  [Atomic reload and watch mode](recordings-watch.md#atomic-reload-and-watch-mode).
- **Pick another file** with the `MVIZ_BAG` environment variable:

  ```bash
  MVIZ_BAG=/absolute/path/to/recording.bag .venv/bin/uvicorn backend.main:app --port 8000
  ```

- **Without the vendored web libraries**, `index.html` falls back to pinned
  CDN copies of Cesium/Chart.js/Leaflet. That fallback needs internet access
  once; the container image is the reproducible, self-contained option.
- The demo generator and the `missionviz_msgs` package live in the public
  [MissionViz-Generator](https://github.com/WyllDuck/MissionViz-Generator)
  submodule (`generator/`); the app imports the package from there
  (`app/__init__.py` puts `generator/` on `sys.path`).

## Online and offline behavior

The running app needs **no internet for its core job** — reading the recording
and showing tracks, plots, and the timeline all work offline. Only the
optional Earth-imagery layers are online services:

| Layer | Online | Offline |
|---|---|---|
| **OSM base map** (default) | Token-free OpenStreetMap tiles | Tile failure automatically switches to the **bare ellipsoid** with a hint ("Map tiles unavailable (offline?)") |
| **Satellite base map** | Esri World Imagery via URL template (no ion token) | Same automatic bare-ellipsoid fallback |
| **Bare base map** | Plain ellipsoid, no tiles | The deliberate offline/stripped-down mode |
| **Terrain (depth)** | ArcGIS World Elevation 3D; enabled at startup when a globe exists | Falls back to the ellipsoid terrain provider |
| **3D buildings (OSM)** | Token-free Overpass queries with mirrors, retries, and a failure cooldown | Graceful hint; no buildings |
| **CDN fallback (dev only)** | Pinned Cesium/Chart.js/Leaflet CDN copies | Fails — use the container image or vendor the libraries |

Other resilience behavior:

- **No WebGL?** The globe pane degrades through a fallback chain: Cesium →
  Leaflet tiled map → interactive 2D canvas globe → an explanatory
  "unavailable" message. A pane labeled **Map (fallback)** or **2D globe
  (fallback)** means WebGL is unavailable or blocked; the timeline, plots, and
  settings remain fully usable.
- **Base map choice persists** as `mviz-basemap` (`osm` / `sat` / `bare`) in
  browser local storage, so an offline choice survives reloads.

## A first five-minute tour

1. **Press Play** in the top transport (or press **Space** outside a form
   control). The playhead, globe markers, plots, pinned values, and HUD all
   move together on the master clock. Previous/Next jump between event times
   and segment boundaries; Start/End jump to the selected period's bounds (or
   the recording's). Rate offers 1×/10×/20×/60×/100×/200×/240×/600× (default
   20×); Mode offers Loop/Once/Backwards.

   ![The top transport bar: Start, Previous, Play/Pause, Next, End, and Loop buttons, followed by the Rate and Mode selectors](../images/ui-transport.png)

   *Figure 2 — the transport bar, in order: Start → Previous → Play/Pause →
   Next → End → Loop, then Rate and Mode.*

2. **Click a part name** in the timeline to select and follow it; Shift-click
   additional parts to follow their average position. The part row checkbox
   shows/hides it on the globe.
3. **Drag one numeric topic** from the timeline onto a pane for a
   time-versus-value plot; drop further topics one at a time on the same pane
   to add curves (different units get a right-hand axis automatically).
4. **Select topics with the circle indicators** at the left of each topic row,
   then drag the selection onto a pane: two topics make an X-vs-Y plot, three
   numeric topics make a 3D plot. See
   [Workspace & selection](workspace-selection.md#selecting-topics-and-drag-and-drop-plotting)
   for the exact rules, including axis ordering.
5. **Drag across the timeline** to select a time period. Linked views filter
   or highlight to that period and playback loops inside it.
6. **Click a pane header** to edit that view in the inspector (curves, axes,
   limits, events, export).
7. **Inspect the data**: select the demo's `vehicle/aero/Cd` or `aero/Cm` topic for its
   labeled 3×3 matrix table, click **Inspect topic** for every raw ROS
   message, or click a single timeline data dot to select exactly one message
   and copy its text. See [Data inspection](data-inspection.md).

**Theme preference.** A fresh profile follows the operating system (**System**)
live. **Settings → Theme: Light / Theme: Dark** — or the System/Light/Dark
pills in **Settings → General settings** — pin an explicit choice (stored as
`mviz-theme`). The bottom status bar's theme button toggles the *effective*
light/dark theme and likewise pins an explicit choice, leaving System; choose
**Theme: System (follow device)** to resume following the OS.

![The theme preference pills: System, Light, and Dark, as shown in Settings → General settings](../images/ui-theme-preference.png)

*Figure 3 — the theme preference control (System / Light / Dark). System
follows the OS live; Light and Dark pin an explicit persistent choice.*

## Troubleshooting startup

| Symptom | What to check |
|---|---|
| `localhost` does not connect | Use **http://127.0.0.1:8000**, especially with container port forwarding on Linux. |
| Globe says **Map (fallback)** / **2D globe (fallback)** | WebGL/WebGL2 is unavailable or blocked; enable graphics acceleration, then reload. Everything else still works. |
| Globe is bare, or tiles/terrain/buildings are missing | Those layers need internet; select **Bare** deliberately offline, or check tile/ArcGIS/Overpass connectivity. |
| A regenerated bag does not appear | Replace the active file **atomically** (tmp + rename) and press **⟳** or enable auto-refresh — the watcher polls every 2 s. Restart only if you changed the `MVIZ_BAG` path or a half-written file caused a bag error (see [Atomic reload and watch mode](recordings-watch.md#atomic-reload-and-watch-mode)). |
| Dev server fails on dependencies | Use a fresh venv with the pinned `requirements.txt`; numpy 2.5.x needs Python ≥ 3.12 (2.4.x is installed automatically on 3.11). |
| Settings seem to reset | Preferences are browser-local `localStorage`, not server data; clearing site data resets them. Note that per-part visibility/trace toggles are session-only by design (see [Workspace & selection](workspace-selection.md#selecting-parts)). |

---

[← Wiki index](README.md) · [Next: Recordings & watch mode →](recordings-watch.md)
