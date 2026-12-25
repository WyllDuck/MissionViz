# MissionViz User Guide

MissionViz is an open-source **post-processing workbench for Earth-vehicle recordings**. One ROS1 `.bag` file becomes an interactive flight console: a CesiumJS Earth view, linked 2D and 3D plots, a parts/topics timeline, event markers, matrix and raw-message inspection, and one synchronized playback clock.

> **Scope:** MissionViz reviews recordings after they have been produced. It does not run simulations, accept live telemetry streams, or send commands to vehicles.

```text
one ROS1 .bag recording → FastAPI server → browser ES modules → linked views
```

This is the stable landing page for the complete, multi-page guide. Task pages live in the [MissionViz wiki](wiki/README.md); implementation and wire-format details live in the [Developer Guide](developer-guide.md) and the recording schema references.

## Main console

![MissionViz main console with the Cesium globe, plots, timeline, and settings](images/ui-overview.png)

*The included demo recording in the real application. Automated captures block external imagery, terrain, and Overpass requests, so this globe uses the Bare ellipsoid; online browsers can select OSM or satellite imagery.*

## Choose a task guide

| Guide | What you will learn |
|---|---|
| [Getting started](wiki/getting-started.md) | Docker, Podman, or development startup; online/offline operation; the demo; a first guided tour. |
| [Recordings and watch mode](wiki/recordings-watch.md) | Parts, topics, segments, events, trajectory/TF/matrix data; open, download, reload, and atomic notebook updates. |
| [Workspace and selection](wiki/workspace-selection.md) | Panes, splitting, floating/docking, the single-target inspector, pins, HUD, part/topic selection, and overrides. |
| [Globe and cameras](wiki/globe-cameras.md) | Base maps, terrain, buildings, tracks, models, info layers, NED/ENU/ECEF, and every camera mode. |
| [2D plots](wiki/plot-2d.md) | Multi-curve time plots, dual Y axes, X-vs-Y plots, cursors, limits, events, and period filtering/highlighting. |
| [3D plots](wiki/plot-3d.md) | Ordered RGB axes, the matplotlib-style cube, labels/units/ticks, rotation/zoom, events, and exact-current-view SVG. |
| [Color mapping](wiki/color-mapping.md) | ParaView-style transfer functions, interpolation, ranges, special values, discrete colors, and scalar bars. |
| [Timeline and playback](wiki/timeline-playback.md) | Sticky rows, event styling, search, topic multi-selection, transport, density, compact mode, and compact periods. |
| [Matrix and ROS inspection](wiki/data-inspection.md) | Labeled matrix tables, full undecimated topic text, and exactly one copyable selected ROS message. |
| [Tabs, layouts, and preferences](wiki/tabs-layouts-preferences.md) | View tabs, pane layouts, view-config YAML, local persistence, and what is intentionally session-only. |
| [Themes and exports](wiki/themes-exports.md) | System/Light/Dark behavior and the exact fidelity/background rules for PNG, JPG, CSV, SVG, TXT, YAML, and BAG. |
| [Troubleshooting](wiki/troubleshooting.md) | Symptom-based fixes for startup, WebGL/network layers, plotting, reload/watch, TF, compact time, inspection, and exports. |

### Suggested learning paths

- **New user:** [Getting started](wiki/getting-started.md) → [Workspace and selection](wiki/workspace-selection.md) → [Timeline and playback](wiki/timeline-playback.md) → [2D plots](wiki/plot-2d.md).
- **Trajectory reviewer:** [Recordings and watch mode](wiki/recordings-watch.md) → [Globe and cameras](wiki/globe-cameras.md) → [Trajectory deep dive](wiki/trajectory.md) → [TF frame graph deep dive](wiki/tf-tree.md).
- **Telemetry analyst:** [2D plots](wiki/plot-2d.md) → [3D plots](wiki/plot-3d.md) → [Color mapping](wiki/color-mapping.md) → [Themes and exports](wiki/themes-exports.md).
- **Recording producer:** [Recordings and watch mode](wiki/recordings-watch.md) → [Matrix and ROS inspection](wiki/data-inspection.md) → [Schema 3.0-bag](schema-v3-bag.md) → [Developer Guide](developer-guide.md).

## Quick start

### Container

```bash
docker compose up --build
# or rootless Podman:
podman build -t missionviz-mvp .
podman run --rm -p 8000:8000 localhost/missionviz-mvp
```

Open **http://127.0.0.1:8000**. `127.0.0.1` avoids IPv6/port-forwarding problems seen with `localhost` in some Linux container setups. See [Getting started](wiki/getting-started.md) for Compose volumes, `MVIZ_BAG`, plain Docker, and offline behavior.

### Development server

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
git submodule update --init generator
.venv/bin/python generator/cases/launch/make_bag.py   # optional: regenerate the demo
.venv/bin/uvicorn app.main:app --port 8000
```

The demo generator and the `missionviz_msgs` schema/writer package live in the separate [MissionViz-Generator](https://github.com/WyllDuck/MissionViz-Generator) submodule (`generator/`); the app imports the package from there, and the prebuilt recording and container image already contain everything needed to run.

### First five-minute tour

1. Press **Play** in the top transport, or **Space** outside a form control. Press again to pause.
2. Click a part name to select/follow it; use the globe pane's camera controls to choose Follow, Frame, Attach, or Frozen.
3. Drag one numeric topic onto a pane for a time plot. Drop another topic onto that plot to add a curve.
4. Use the topic-row circles to select two topics for X-vs-Y, or three numeric topics for a 3D plot. Multi-topic drag order follows recording/timeline order.
5. Drag across the timeline to select a period; linked views filter or highlight it according to each pane's selection mode.
6. Click a pane header for its own limits, events, color mapping, camera, and export settings.
7. Select `/aero/vehicle/Cd` for its labeled matrix, choose **Inspect topic** for every raw message, or click one timeline data dot to inspect and copy exactly one ROS message.

## Main window regions

| Region | Purpose |
|---|---|
| Top menu and transport | File/Edit/View/Settings/Help; Start, Previous, Play/Pause, Next, End, Loop, Rate, and Mode. |
| View tab bar | Independent named/colored pane layouts; `+` creates a new **empty** tab. |
| Center viewports | Globe, 2D plot, 3D plot, and raw ROS topic inspector panes; visualization panes can be split, floated, resized, and closed. |
| Right settings panel | General display controls, recording information, pins/HUD picks, and the context-sensitive inspector. |
| Bottom timeline | Time axis, segments, events, parts, topics, message dots, search, period selection, and compact periods. |
| Bottom status bar | Selected-topic counter at the far left; playback time/rate; density, theme, bag status, reload, and auto-refresh controls at the right. |

All times are seconds relative to the recording epoch and are displayed as `T+…s`. The browser fetches the catalog and then topic series; every linked view shares the same master clock.

## Objects and topic connections (schema 3.0)

Recordings use the object-based **schema 3.0-bag** (legacy part-based 1.0/2.0 bags are refused — regenerate them with the current examples generator).

- **Objects** are defined by a time series of snapshots on the reserved topic `/mviz/objects`. Each object has an id, a display label, a `parent`, a state, an optional position, and optional geometry.
- **Object tree ≠ position/TF tree.** The `parent` field builds the object tree shown in the timeline; positions and the TF frame tree come from the position data (`EphemerisSample`/`RelativeState`) and can reference different parents. In the demo, the antenna's object parent is `electronics_bay` and the satellite's is `kick_stage`, while their TF references stay `vehicle`.
- **Abstract vs real objects.** Abstract objects (e.g. the demo's `telecom_net` and `electrical_grid`) carry no position and are never drawn on the globe; real objects carry position in their snapshots, which the reader serves as a virtual topic `/mviz/objects/<id>/position`.
- **Active / deactivated.** A snapshot with `state = deactivated` ends the object's life; a later active snapshot reactivates it. In the demo the booster deactivates at T+481 s, the fairing halves at T+431.5 s, and the kick stage at T+6000 s.
- **Shared topics.** Topic membership comes from the reserved per-object subtopic `/mviz/objects/<id>/topics`, not from the topic path. One topic path can be connected to several objects (e.g. `/telecom/link_quality` in the demo), so it appears as a row under each of them in the timeline; the series itself is fetched once per path.
- **Geometry markers.** An object's 3D shape is an RViz-style `visualization_msgs/Marker` in its snapshots: CUBE/SPHERE/CYLINDER primitives (scale + color + pose offset) or a MESH_RESOURCE file address (glTF/GLB renders directly; STL/DAE need external conversion). Displayed dimensions are exaggerated ×100 so objects stay visible on the globe.
- **Console tab.** User errors found in the bag (unknown parents, parent cycles, connections to undeclared topics, reserved-namespace topics, invalid state/position values, unsupported geometry, …) are never corrected silently: each is listed as a plain-text line in the permanent rightmost **Console** view tab, which carries an error-count badge; the offending information is ignored.

See [Schema 3.0-bag](schema-v3-bag.md) for the normative format.

## Deep dives and references

The task pages above are the user path. These references go deeper without replacing it:

- [Trajectory messages](wiki/trajectory.md) — absolute `EphemerisSample` and relative `RelativeState` fields, frames, units, and examples.
- [Earth-view TF frame graph](wiki/tf-tree.md) — the functional frame graph behind relative-object positions and camera attach: graph semantics, separation events, and troubleshooting.
- [Compact timeline and time UX](wiki/compact-time.md) — compact-period mapping, density/crowding, persistence, and playback edge cases.
- [Schema 3.0-bag](schema-v3-bag.md) — normative current recording format (object-based); [Schema 2.0-bag](schema-v2-bag.md) and [Schema 1.0-bag](schema-v1-bag.md) are LEGACY (superseded — legacy part-based bags are refused).
- [Developer Guide](developer-guide.md) — architecture, HTTP API, binary envelopes, frontend modules, testing, CI, and screenshot regeneration.
- [Documentation home](README.md) — every audience and reference document in one place.

<a id="9-system-images-and-ui-screenshots"></a>
## UI screenshots

The guide includes **28 real application captures**, not mock canvases or hand-edited images. They are generated from the committed demo by `scripts/make_doc_images.py` using headless Chromium and deterministic states in `app/static/js/docshots.js`. External tile/terrain/Overpass requests are blocked for routine captures. The Doc images workflow runs on pushes to `master`/`main` and on manual dispatch, then auto-commits changed images with `[skip ci]`.

The four original figures remain at stable paths:

### Main console and Cesium globe

![Main console](images/ui-overview.png)

### 2D multi-curve plot with dual Y axes

![2D plot with left and right Y axes](images/ui-plot2d-pane.png)

See [2D plots](wiki/plot-2d.md) for curve creation, axes, XY mode, and interaction.

### Timeline, segments, events, and topic rows

![Timeline with segments, events, and topic rows](images/ui-timeline.png)

See [Timeline and playback](wiki/timeline-playback.md) for selection, transport, density, and compact periods.

### 3D plot axes, labels, ticks, and current-time ring

![3D plot with colored boundary axes and labels](images/ui-plot3d-pane.png)

See [3D plots](wiki/plot-3d.md) for the cube, interaction, color mapping, and vector export.

## Legacy section links

The previous single-page guide published deep links to the anchors below. They are retained here as a compatibility map; each entry now leads to the maintained task page rather than a second copy of the documentation.

<a id="1-introduction"></a>
- [1. Introduction](wiki/getting-started.md#missionviz-in-one-picture)
<a id="2-getting-started"></a>
- [2. Getting started](wiki/getting-started.md)
<a id="21-run-with-docker-or-podman"></a>
- [2.1 Run with Docker or Podman](wiki/getting-started.md#run-with-docker-or-podman)
<a id="22-run-a-development-server"></a>
- [2.2 Run a development server](wiki/getting-started.md#run-a-development-server)
<a id="23-open-download-and-regenerate-recordings"></a>
- [2.3 Open, download, and regenerate recordings](wiki/recordings-watch.md)
<a id="24-a-first-five-minute-tour"></a>
- [2.4 A first five-minute tour](#first-five-minute-tour)
<a id="3-earth-and-3d-globe-view"></a>
- [3. Earth and 3D globe view](wiki/globe-cameras.md)
<a id="31-base-maps-and-layers"></a>
- [3.1 Base maps and layers](wiki/globe-cameras.md#base-maps-and-layers)
<a id="32-tracks-models-orientation-and-selection"></a>
- [3.2 Tracks, models, orientation, and selection](wiki/globe-cameras.md#tracks-models-and-orientation)
<a id="33-ksp-style-camera-modes"></a>
- [3.3 KSP-style camera modes](wiki/globe-cameras.md#camera-modes)
<a id="34-ned-widget"></a>
- [3.4 NED widget](wiki/globe-cameras.md#ned-enu-and-ecef-widget)
<a id="4-2d-multi-curve-plots"></a>
- [4. 2D multi-curve plots](wiki/plot-2d.md)
<a id="41-creating-and-editing-curves"></a>
- [4.1 Creating and editing curves](wiki/plot-2d.md#creating-and-editing-curves)
<a id="42-x-vs-y-plots"></a>
- [4.2 X-vs-Y plots](wiki/plot-2d.md#x-vs-y-plots)
<a id="43-cursor-current-time-markers-and-selection"></a>
- [4.3 Cursor, current-time markers, and selection](wiki/plot-2d.md#cursor-current-time-and-period-selection)
<a id="44-value-based-colors-paraview-transfer-functions"></a>
- [4.4 Value-based colors](wiki/color-mapping.md)
<a id="5-3d-plots"></a>
- [5. 3D plots](wiki/plot-3d.md)
<a id="51-building-a-3d-plot"></a>
- [5.1 Building a 3D plot](wiki/plot-3d.md#building-a-3d-plot)
<a id="52-reading-and-interacting-with-the-plot"></a>
- [5.2 Reading and interacting with the plot](wiki/plot-3d.md#reading-and-interacting-with-the-plot)
<a id="6-timeline-and-timebar"></a>
- [6. Timeline and timebar](wiki/timeline-playback.md)
<a id="61-sticky-rows-segments-and-events"></a>
- [6.1 Sticky rows, segments, and events](wiki/timeline-playback.md#sticky-rows-segments-and-events)
<a id="62-parts-and-topics"></a>
- [6.2 Parts and topics](wiki/timeline-playback.md#parts-and-topics)
<a id="63-excel-style-topic-multi-selection"></a>
- [6.3 Excel-style topic multi-selection](wiki/timeline-playback.md#excel-style-topic-multi-selection)
<a id="64-search-filter"></a>
- [6.4 Search filter](wiki/timeline-playback.md#search-filter)
<a id="65-time-window-and-playback-controls"></a>
- [6.5 Time-window and playback controls](wiki/timeline-playback.md#time-window-and-playback-controls)
<a id="66-compact-mode"></a>
- [6.6 Compact mode](wiki/timeline-playback.md#compact-timeline-mode)
<a id="67-compact-periods"></a>
- [6.7 Compact periods](wiki/compact-time.md)
<a id="7-inspector-and-side-panel"></a>
- [7. Inspector and side panel](wiki/workspace-selection.md)
<a id="71-pinned-live-values"></a>
- [7.1 Pinned live values](wiki/workspace-selection.md#pinned-live-values)
<a id="72-overrides-and-hud"></a>
- [7.2 Overrides and HUD](wiki/workspace-selection.md#overrides-and-hud)
<a id="73-view-tabs"></a>
- [7.3 View tabs](wiki/tabs-layouts-preferences.md)
<a id="74-matrix-constants-and-raw-ros-inspection"></a>
- [7.4 Matrix constants and raw ROS inspection](wiki/data-inspection.md)
<a id="75-theme-preference"></a>
- [7.5 Theme preference](wiki/themes-exports.md#system-light-and-dark)
<a id="8-export-view-configs-and-watch-mode"></a>
- [8. Export, view configs, and watch mode](wiki/themes-exports.md)
<a id="81-exporting"></a>
- [8.1 Exporting](wiki/themes-exports.md#export-formats-and-fidelity)
<a id="82-automated-disk-reloading-watch-mode"></a>
- [8.2 Automated disk reloading (watch mode)](wiki/recordings-watch.md#atomic-reload-and-watch-mode)
<a id="10-troubleshooting-and-preferences"></a>
- [10. Troubleshooting and preferences](wiki/troubleshooting.md)

Continue with the [complete wiki index](wiki/README.md), or go directly to the [Developer Guide](developer-guide.md) for API and implementation contracts.
