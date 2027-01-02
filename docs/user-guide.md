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
- **Recording producer:** [Recordings and watch mode](wiki/recordings-watch.md) → [Matrix and ROS inspection](wiki/data-inspection.md) → [Recording format](recording-format.md) → [Developer Guide](developer-guide.md).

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
.venv/bin/uvicorn backend.main:app --port 8000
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

Recordings use the object-based **schema 3.0-bag** format.

- **Objects** are defined by a time series of snapshots on the reserved topic `/mviz/objects`, written only when a non-position field changes (born, label, `parent`, state, geometry). Each object has an id, a display label, a `parent`, a state, and optional geometry — position is not part of the Object message.
- **Object tree ≠ position/TF tree.** The `parent` field builds the object tree shown in the timeline; positions and the TF frame tree come from the position data (`EphemerisSample`/`RelativeState`) and can reference different parents. In the demo, the antenna's object parent is `electronics_bay` and the satellite's is `kick_stage`, while their TF references stay `vehicle`.
- **Abstract vs real objects.** Abstract objects (e.g. the demo's `telecom_net` and `electrical_grid`) carry no main TF (a single empty-address `TFRef` record) and are never drawn on the globe; real objects carry position in module-generated stored **main-TF** topics under `/mviz/tf/<id>` (one per position segment), declared in `/mviz/meta` and linked from the object via `TFRef` records on `/mviz/objects/<id>/tf`; the reader serves them like any data topic.
- **Sub-TF frames.** Frames with no object of their own — sensors, attachment points — live at `/mviz/tf/<name>` (global namespace) and connect to objects through their topics lists. On the globe they appear as small owner-colored markers with name labels at the frame origin, resolved through the TF graph and hidden while the owner is idle or dead. Declared in the `missionviz` module with `MissionObject.add_tf(name, samples, ...)` (see the generator docs for a worked heatshield example).
- **Active / deactivated.** A snapshot with `state = deactivated` ends the object's life; a later active snapshot reactivates it. In the demo the booster deactivates at T+481 s, the fairing halves at T+431.5 s, and the kick stage at T+6000 s.
- **Idle (alive but not drawn).** A snapshot with `state = idle` starts an idle period that ends at the next active/deactivated snapshot: the object stays alive and its position topic keeps emitting, but the globe hides its track/marker/model/label and the timeline dims its row while the playhead is inside the period. In the demo the satellite is idle while riding onboard (T+0..520 s) and becomes active at separation.
- **Shared topics.** Topic membership comes from the reserved per-object subtopic `/mviz/objects/<id>/topics`, not from the topic path. One topic path can be connected to several objects (e.g. `/telecom/link_quality` in the demo), so it appears as a row under each of them in the timeline; the series itself is fetched once per path.
- **Geometry markers.** An object's 3D shape is an RViz-style `visualization_msgs/Marker` in its snapshots: CUBE/SPHERE/CYLINDER primitives (scale + color + pose offset) or a MESH_RESOURCE file address (glTF/GLB renders directly; STL/DAE need external conversion). Displayed dimensions are exaggerated ×100 so objects stay visible on the globe.
- **Console tab.** User errors found in the bag (unknown parents, parent cycles, connections to undeclared topics, reserved-namespace topics, invalid state/position values, unsupported geometry, …) are never corrected silently: each is listed as a plain-text line in the permanent rightmost **Console** view tab, which carries an error-count badge; the offending information is ignored.

See [Recording format](recording-format.md) for the normative format.

## Deep dives and references

The task pages above are the user path. These references go deeper without replacing it:

- [Trajectory messages](wiki/trajectory.md) — absolute `EphemerisSample` and relative `RelativeState` fields, frames, units, and examples.
- [Earth-view TF frame graph](wiki/tf-tree.md) — the functional frame graph behind relative-object positions and camera attach: graph semantics, separation events, and troubleshooting.
- [Compact timeline and time UX](wiki/compact-time.md) — compact-period mapping, density/crowding, persistence, and playback edge cases.
- [Recording format](recording-format.md) — the normative recording format (object-based schema 3.0-bag).
- [Developer Guide](developer-guide.md) — architecture, HTTP API, binary envelopes, frontend modules, testing, CI, and screenshot regeneration.
- [Documentation home](README.md) — every audience and reference document in one place.

<a id="9-system-images-and-ui-screenshots"></a>
## UI screenshots

The guide includes **28 real application captures**, not mock canvases or hand-edited images. They are generated from the committed demo by `scripts/make_doc_images.py` using headless Chromium and deterministic states in `frontend/js/docshots.js`. External tile/terrain/Overpass requests are blocked for routine captures. The Doc images workflow runs on pushes to `master`/`main` and on manual dispatch, then auto-commits changed images with `[skip ci]`.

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

Continue with the [complete wiki index](wiki/README.md), or go directly to the [Developer Guide](developer-guide.md) for API and implementation contracts.
