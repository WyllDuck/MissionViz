# MissionViz User Guide

MissionViz is an open-source **post-processing workbench for Earth-vehicle recordings**. It turns one recording file into an interactive flight-console webapp: a CesiumJS Earth view, linked 2D and 3D plots, a parts/topics timeline, events, and a synchronized playback clock.

This guide describes the current MissionViz webapp and the ROS1 `.bag` recording format. For implementation details, see the [Developer Guide](developer-guide.md) and the current [schema 2.0-bag recording format](schema-v2-bag.md) (with the [legacy 1.0 reference](schema-v1-bag.md)).

**Detailed new-addition guides:** [Trajectory messages](wiki/trajectory.md) · [TF tree visualization](wiki/tf-tree.md) · [Compact time and timeline UX](wiki/compact-time.md) · [Wiki index](wiki/README.md).

> **Scope:** MissionViz is for reviewing recordings after they have been produced. It does not run simulations, accept live telemetry streams, or send commands to vehicles.

## Contents

1. [Introduction](#1-introduction)
2. [Getting started](#2-getting-started)
3. [Earth and 3D globe view](#3-earth-and-3d-globe-view)
4. [2D multi-curve plots](#4-2d-multi-curve-plots)
5. [3D plots](#5-3d-plots)
6. [Timeline and timebar](#6-timeline-and-timebar)
7. [Inspector and side panel](#7-inspector-and-side-panel)
8. [Export, view configs, and watch mode](#8-export-view-configs-and-watch-mode)
9. [System images and UI screenshots](#9-system-images-and-ui-screenshots)
10. [Troubleshooting and preferences](#10-troubleshooting-and-preferences)

## 1. Introduction

The basic data flow is:

```text
one ROS1 .bag recording → FastAPI server → browser ES modules → linked views
```

A recording contains:

- **Parts** — vehicles, stages, payloads, ground objects, or other objects. Parts can form a parent/child tree and have birth/death times.
- **Topics** — typed time series belonging to parts, such as absolute ephemerides, relative TF transforms, legacy position/attitude, scalar telemetry, text, constants, and matrix-valued constants such as drag-coefficient tables. See the [trajectory message guide](wiki/trajectory.md) for fields, frames, units, wire encoding, and producer examples, and [Matrix constants and raw ROS inspection](#74-matrix-constants-and-raw-ros-inspection) for matrix and full-message workflows.
- **Segments** — named mission phases, which may overlap.
- **Events** — discrete markers with a time, name, kind, and optional JSON payload.

The browser fetches the catalog first and then fetches each topic's series. All views share one master clock: seeking or playing updates the globe, plots, timeline playhead, pinned values, HUD, and camera followers together.

The included demo is an invented multipart ascent followed by orbital coast. It is useful for learning the interface before opening your own recording. The schema-2 demo catalog has 10 parts, 63 topics, and a 6,000-second duration; use **File → Download recording (.bag)** or the API catalog to inspect the exact contents of your recording.

### Main window regions

| Region | Purpose |
|---|---|
| Top menu bar | File, Edit, View, Settings, and Help actions |
| View tab bar | Switch between independent pane layouts; add a new empty tab with `+` |
| Center viewports | Globe, 2D plot, 3D plot, and raw ROS topic inspector panes; visualization panes can be split, floated, or closed |
| Right settings panel | General display controls, recording information, pinned values, HUD picks, matrix tables, single-message text, and the context-sensitive inspector |
| Bottom timeline | Time axis, segments, events, parts, topics, topic/message selection, and time-window controls |
| Transport and status bars | Top transport with play/pause, previous/next marker, reset, rate, and loop mode; bottom status with time/rate, theme, bag reload, and auto-refresh |

Times in the UI are seconds relative to the recording epoch and are shown as `T+…s`.

## 2. Getting started

### 2.1 Run with Docker or Podman

From the repository root:

```bash
# Docker Compose (builds the image and mounts ./data/recordings)
docker compose up --build

# Plain Docker
docker build -t missionviz-mvp .
docker run --rm -p 8000:8000 missionviz-mvp

# Rootless Podman
podman build -t missionviz-mvp .
podman run -d --name missionviz -p 8000:8000 localhost/missionviz-mvp
```

Open **http://127.0.0.1:8000**. Using `127.0.0.1` rather than `localhost` avoids IPv6/port-forwarding problems on some Linux container setups.

The image builds with Python 3.14 and vendors CesiumJS 1.148.1, Chart.js 4.6.3, and Leaflet 1.9.4. No Cesium ion token is required. The container itself can serve the application without internet access, but online imagery, terrain, and Overpass buildings still require network access; see [Base maps and layers](#31-base-maps-and-layers).

To use a different recording with Compose, set `MVIZ_BAG` or place the file in `./data/recordings`. The Compose file mounts that directory at `/app/data/recordings` so a notebook on the host can replace the bag while the server is running.

### 2.2 Run a development server

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
git submodule update --init examples         # fetch the demo generator
.venv/bin/python examples/make_bag.py       # regenerate the demo .bag
.venv/bin/uvicorn app.main:app --port 8000
```

Then open `http://127.0.0.1:8000`.

The bag is opened at server startup. After regenerating or replacing the default bag, **restart the server**. To select another file without changing the default:

```bash
MVIZ_BAG=/absolute/path/to/recording.bag .venv/bin/uvicorn app.main:app --port 8000
```

For local development without the vendored web libraries, `index.html` can fall back to pinned CDN copies of Cesium, Chart.js, and Leaflet. That fallback needs internet access. The container image is the reproducible, self-contained option.

### 2.3 Open, download, and regenerate recordings

- **File → Open recording…** uploads a raw ROS1 `.bag` through `POST /api/recording`. The filename must end in `.bag`, and the body must be a valid MissionViz bag. A successful upload replaces the active in-memory recording and reloads the page.
- **File → Download recording (.bag)** downloads the active file through `GET /api/recording/bag`.
- **`git submodule update --init examples && python examples/make_bag.py`** regenerates `data/recordings/invented-ascent-multipart.bag` from `examples/write_demo_bag.py`. The generator lives in [MissionViz-examples](https://github.com/WyllDuck/MissionViz-examples) and uses the app's core `missionviz_msgs` package; the prebuilt bag stays in the app.
- **File → Reload** reloads the browser page. This is different from the bottom status bar **⟳** button, which re-reads data from disk without a full page reload; see [Watch mode](#82-automated-disk-reloading-watch-mode).

### 2.4 A first five-minute tour

1. Press **Play** in the top-bar transport (or press **Space** outside a form control). Watch the playhead, pinned values, plots, and part markers move together. Press **Space** again to pause.
2. Click a part name in the timeline to select/follow it. Shift-click additional parts to follow their average position.
3. Drag one numeric topic onto a pane for a time plot. Drag a second topic onto the same plot for another curve.
4. Select two topics with the circle indicators and drag the selection onto a pane for an X-vs-Y plot. Select three numeric topics for a 3D plot.
5. Drag across the timeline to select a period. The selected period filters or highlights linked data and becomes the playback loop bounds.
6. Click a pane header to open its own export, axis, event, and selection settings in the inspector.
7. Select the demo's `vehicle/aero/Cd` topic to see its labeled 3×3 matrix. Click **Inspect topic** for every raw ROS message, or click an individual timeline data dot to select one complete message and copy its text.

## 3. Earth and 3D globe view

The normal globe pane is implemented by **`MapViewTool`** in `app/static/js/plotting_tools/mapview/view3d.js`, using CesiumJS. A working WebGL/WebGL2 context is required for the Cesium renderer.

If Cesium cannot start, MissionViz keeps the rest of the application usable. It tries a **Leaflet tiled map** first, then an interactive **2D canvas globe**, and finally displays an explanatory unavailable message. The fallback map still shows recorded tracks and current part positions; it is not a Cesium 3D scene. If a pane says **Map (fallback)** or **2D globe (fallback)**, check the browser's WebGL/graphics-acceleration settings.

### 3.1 Base maps and layers

The general settings panel (**Settings → General settings**) and the View menu expose the following controls.

| Control | Behavior |
|---|---|
| **OSM map** | Uses the token-free OpenStreetMap imagery provider. Requires internet access for tiles. |
| **Satellite** | Uses Esri World Imagery through a URL-template provider. Requires internet access; no ion token is used. |
| **Bare** | Removes the imagery layer and shows the plain ellipsoid. This is the useful offline/stripped-down mode. |
| **Terrain (depth)** | Attempts to use ArcGIS World Elevation 3D terrain. If unavailable, MissionViz falls back to the ellipsoid terrain provider. |
| **Graticule** | Draws latitude/longitude grid lines. |
| **TF tree (axes + links)** | Shows RViz-style coordinate frames with red/green/blue axes, frame names, and glowing green parent-child links from `RelativeState` topics. Axis length and link width are adjustable and persisted. |
| **3D buildings (OSM)** | Queries OpenStreetMap building ways through Overpass and extrudes their polygons by height. This is token-free and distinct from Cesium's ion-based OSM buildings tileset. |
| **Info layers** | Optional translucent Earth shells driven by topics such as sun illumination/elevation, humidity, wind speed, pressure, and temperature. |

Online tile or terrain failure is not a data-loss error. MissionViz can switch to the bare ellipsoid and show a hint. Overpass buildings use multiple mirrors, retries, error-page detection, a failure cooldown, and a bounding-box cache only after a successful response. Buildings are loaded for the current camera area and are capped to avoid unbounded entity creation.

### 3.2 Tracks, models, orientation, and selection

For each part with a position topic, the globe can show:

- a **trajectory polyline** and sampled track points;
- a current-position **marker and label**;
- a primitive **3D model** appropriate to the part's `model.kind` (rocket, fairing, satellite, boat, or building);
- **TF body axes** — X red, Y green, Z blue — when frames are enabled;
- hover cross-highlighting between the timeline and globe.

Rocket-like models use an exaggerated `MODEL_SCALE` of 100 so they remain visible during close following. Boats and buildings use their recorded real-world dimensions. Schema-2 globes prefer absolute `EphemerisSample` trajectories (ECEF, ICRF, or TEME) and reconstruct orientation through `RelativeState` parent-child transforms. Legacy recordings use local ENU composed with the part's `QuaternionStamped` TF topic. Parts with no position or TF representation remain timeline-only objects.

#### TF tree and relative transforms

Enable **General → Display → TF tree (axes + links)**, **View → TF tree**, or a globe's **Frames** chip. Every available frame gets an origin label and X/Y/Z axes (red/green/blue). Active `RelativeState` edges are drawn as bright green parent-child segments with a soft glow. The general settings also expose axis length in metres and link width in pixels; the master switch and dimensions persist in local storage.

The links use the messages' `reference_id` and `target_id`, not just the static part metadata. TF-only frames such as `electronics_bay` inherit their origin through their parent transform. At staging, fairing separation, and SECO, the demo's `frame_edges_killed` events hide the corresponding link while the recorded relative measurement remains available for pose reconstruction. The Frames chip is a per-pane filter; the General/View switch is the persisted master control. See the dedicated [TF tree guide](wiki/tf-tree.md) for the transform math, controls, demo offsets, and troubleshooting.

Use the part row checkbox to show/hide a part on the globe, and its context menu or inspector to toggle its trace. Selecting a period on the timeline filters globe tracks and track points to that period. Hovering a part row highlights its globe track.

### 3.3 KSP-style camera modes

Camera settings are per globe pane. Select the pane header to open them in the inspector, or use the pane's **FIT / FRM / ATC / FRZ** buttons.

| Mode | What it does |
|---|---|
| **Free** | Leaves the camera independent of the selection and follow processing. Home and Top view use this mode so their framing is not immediately overridden. |
| **Follow / orbit** | Tracks the selected object, or the explicit **follow** object, while allowing mouse orbiting around it. |
| **Frame (`FRM`)** | Keeps the camera rigidly attached to the anchor's local **ENU** frame. |
| **Attach (`ATC`)** | Keeps the camera rigidly attached to the anchor's **body frame** (`ENU ∘ TF`). If the vehicle pitches, rolls, or tumbles, the camera turns with it. |
| **Frozen (`FRZ`)** | Keeps the current camera pose instead of following the anchor. Press again to release the freeze. |
| **FIT** | Fits the current selection, or all tracks when there is no useful selection. |

Additional camera controls:

- **Follow object** (`camAttach`) chooses a specific anchor instead of using the current selection.
- **Look at** (`camLookAt`) keeps the camera position on the anchor while aiming its orientation at a second object.
- **Fixed rotation** (`camRot`) applies heading/pitch/roll offsets relative to the view direction. It can be used independently of follow and look-at.
- Position and attitude sampling is clamped to a topic's `[t_start, t_end]`. A dead stage therefore remains followable at its last sample instead of disappearing when playback continues.
- The bottom-center **house / Iso** button frames all tracks from a true isometric direction (45° heading, −35.264° pitch) and enters **Free** camera mode. **Top view** and **Orbit** remain beside it, along with the **Labels / Traces / Points / Frames** chips.
- **Reset cameras** returns globe cameras to a broad track view.

Camera mode, anchor, look-at target, fixed rotation, pane options, and color-by settings are included in saved view-tab configuration and YAML export.

### 3.4 NED widget

The small circular widget in the globe pane shows the camera's orientation using the camera **view matrix**. Click it to cycle through:

- **NED** — North/East/Down;
- **ENU** — East/North/Up;
- **ECEF** — Earth-centered, Earth-fixed X/Y/Z.

The selected convention is persisted as `mviz-ned`.

## 4. 2D multi-curve plots

**`Plot2DTool`** uses Chart.js line charts. It supports ordinary time plots and two-topic X-vs-Y plots.

### 4.1 Creating and editing curves

- Drag a plottable topic onto a pane to create a time plot.
- Drop additional topics onto the same pane to add curves.
- A position topic contributes altitude, latitude, and longitude components; latitude/longitude are initially hidden so the usual first view is altitude.
- Text and quaternion topics are not plottable as ordinary scalar curves.
- Click a pane header to edit curve colors, left/right axis assignment, point visibility, and removal in the inspector.
- Right-click near a curve to remove it or move it to the other Y axis.

When a newly added curve has a different type or units from the first curve, it is assigned to the **right-hand axis** (`y1`, displayed as `y2`). Curves with the same type and compatible units stay on the left `y` axis. You can override the assignment manually.

### 4.2 X-vs-Y plots

Select exactly two plottable topics and drag the selection onto a pane. The first topic supplies X values and its time grid; the second supplies Y values sampled at those times. Each point retains its original time, so clicking near a point seeks the master clock to that time. This is useful for phase plots, thrust-versus-speed, or altitude-versus-range inspections.

### 4.3 Cursor, current-time markers, and selection

- A red vertical cursor marks the current master-clock time on time plots.
- Every visible curve gets a current-data marker at the nearest sample. The marker is drawn as a filled point with a contrasting ring.
- In X-vs-Y mode, the current-time marker is placed on the nearest point instead of drawing a time axis.
- Clicking a time plot seeks to the clicked time. Clicking an X-vs-Y plot seeks to the nearest point's recorded time.
- **Rubber-band period selection is performed on the timeline**. The linked 2D plot responds to that selection; the plot canvas itself is primarily click-to-seek and right-click-to-edit.

The pane inspector provides two selection modes:

| Mode | Result |
|---|---|
| **Filter to selection** | Only data inside `state.timeSel` is drawn; the X axis can be restricted to the selected bounds. |
| **Show all + highlight** | All data remains visible, the selected period is shaded, and a segment name is shown when the selection came from a segment. |

Other plot options include automatic or fixed X/Y/Y1 limits, event overlays, data-point visibility, and step rendering for sparse/`interp: "step"` or constant topics.

### 4.4 Value-based colors (ParaView transfer functions)

The shared **Color mapping (ParaView)** inspector chooses a scalar driver topic and maps its values to point colors on 2D plots, 3D plots, and globe track points. It follows the transfer-function model in the [ParaView color-mapping reference](https://docs.paraview.org/en/latest/ReferenceManual/colorMapping.html):

- **Presets:** Rainbow, Grayscale, Heat, Cool to Warm, Viridis, and Magma.
- **Transfer-function control points:** edit colors and intermediate data values, add points in the largest gap, delete interior points, or reset the preset. End points define the range; rescaling adjusts the whole function.
- **Interpolation:** RGB, HSV (shortest hue path), or CIE Lab.
- **Mapping:** linear or positive-value log scale, optional inversion, and smooth or a fixed number of discrete colors.
- **Range:** clamp to the driver data, grow without shrinking, or never rescale automatically and enter a manual minimum/maximum. **Rescale** restores the data range.
- **Special values:** optional below-range, above-range, and NaN colors.
- **Scalar bar:** 2D and 3D plots can show a vector gradient legend with the driver name, units, range ticks, and enabled special-value swatches. Enabling color mapping keeps points visible even when ordinary point display is off.

The complete configuration, including custom control points, is saved in the pane's view-tab configuration and YAML export.

## 5. 3D plots

**`Plot3DTool`** is a custom **2D-canvas renderer with a retained 3D scene**. It does not require WebGL and does not depend on Matplotlib. A matplotlib-style cube surrounds the data: shaded back panes and grids, twelve cube edges, three emphasized boundary axes, nice tick values, and axis titles with topic names and units. Rotation and perspective projection are shared by the canvas and SVG export.

### 5.1 Building a 3D plot

There are three ways to create one:

1. Select and drag **three numeric scalar topics** onto a pane. The default drop behavior converts the pane to a 3D plot.
2. **Shift-drop** numeric topics to start or extend a 3D plot.
3. Choose **View → New 3D plot pane**, then drop topics onto the empty 3D pane.

Drop order determines the axes:

| Order | Color | Meaning |
|---|---|---|
| First topic | Green | Axis 1 / X |
| Second topic | Blue | Axis 2 / Y |
| Third topic | Red | Axis 3 / Z |

A 3D axis must be a scalar topic with finite numeric samples and must not be binary/bool-like (values contained in `{0, 1}`). Text, quaternion, unknown, and binary topics are rejected with a hint. A step signal such as thrust is allowed when its values are numeric and not merely 0/1. A pane holds at most three axes; the workspace holds at most four panes.

### 5.2 Reading and interacting with the plot

- Points are sampled on the first axis topic's time grid; the other axes are sampled at those times.
- A line connects points in time order, and scatter points are drawn with depth ordering.
- The renderer draws a cube **around** the data, not axes through its center. Emphasized X/Y/Z edges stay on the projected outer box as the camera moves; tick labels thin out on nearly edge-on axes to avoid collisions.
- Axis titles include the topic name and units (including unit overrides), while the compact legend retains full `part/topic` paths.
- **Drag** to rotate; use the **mouse wheel** to zoom; **double-click** to reset the view.
- **Right-click** to reset the view, remove one axis, or clear all axes.
- A red ring marks the point nearest the current master-clock time.
- When events are enabled, the point nearest each event receives a colored ring and the **event name** is drawn beside it.
- Selection **filter** mode removes out-of-period points. **Highlight** mode keeps all points and dims those outside the selected period; a segment name can be shown.
- The inspector provides automatic/fixed limits for each of the three axes, axis removal, event and selection options, value-based coloring, and export buttons.

## 6. Timeline and timebar

The timeline is implemented in `app/static/js/timebar.js`. It is both a time controller and the parts/topics browser. For the bottom-bar counter/density controls, automatic crowd aggregation, gentler zoom, event drag handles, and persisted 40 px compact periods, see the dedicated [compact time and timeline UX guide](wiki/compact-time.md).

### 6.1 Sticky rows, segments, and events

The **time**, **segments**, and **events** rows remain sticky while the parts/topics list scrolls. The time axis uses a pixel-aware label step so labels do not overlap on narrow windows.

- **Segments** are named intervals. Overlapping segments are packed into stacked lanes. Click a segment to select its period; double-click to zoom the time window to it.
- **Events** are grouped into one sublevel per event `kind`. Each sublevel has a shape and color. Click an event marker or name to seek to it.
- Event names that collide fade; hovering reveals the full name.
- Collapsed event display, including compact timeline mode, shows only the top four sublevels when more than four exist.

The eight available event shapes are:

```text
circle · square · triangle · diamond · star · cross · pentagon · hexagon
```

Right-click an event marker or its legend/sublevel chip to choose a shape and color. Drag the legend chips to reorder sublevels. Event order and styles are persisted.

### 6.2 Parts and topics

**Part rows** provide:

- a contract/expand chevron;
- a show-on-globe checkbox;
- a color swatch and part name;
- click to select/follow, Shift-click for multi-part selection and average-position following;
- right-click actions for information, selection, zoom, visibility, and trace toggling;
- a contracted density summary of active topics over time.

**Topic rows** provide:

- a selection circle, type icon, topic name, and right-aligned italic units;
- a lifetime line and data-point dots (hover a dot for its time and value; click a dot to select exactly one complete ROS message for inspection/copying);
- a gray zebra treatment and `const` tag for constant topics;
- drag-and-drop plotting and a right-click menu with details, pin/unpin, plot in a new pane, and copy path.

The **Traffic density** pills (Normal/Busy/Very busy) are on the **bottom bar's right side** and control the timeline dot stride. They do not change the underlying recording. Crowded adjacent samples automatically become a thicker non-interactive bar; zooming restores individual dots and their hover values because stride is computed from the visible window.

### 6.3 Excel-style topic multi-selection

| Action | Selection behavior |
|---|---|
| Click the circle at the left of a topic row | Toggle that topic in/out of the multi-selection |
| Click the topic row | Select only that topic and make it the anchor |
| Ctrl/Cmd + click | Toggle the topic while preserving the rest of the selection |
| Shift + click | Select the range from the anchor to the clicked topic |

The **left-most bottom-bar item** shows **`X/Y selected`**, where `Y` is the total number of topics in the recording. Dragging one of several selected topics carries the whole selection using the `application/x-mviz-topics` drag payload.

Drop behavior for a multi-selection is:

| Usable selected topics | Result |
|---|---|
| 1 | Ordinary topic-versus-time plot |
| 2 | X-vs-Y plot (`pane.mode = "xy"`) |
| 3 numeric scalar topics | 3D plot, in selection/drop order |
| More than 3 | A hint explains that automatic plotting supports one to three topics |

Non-plottable selected topics are skipped with an explanatory hint.

### 6.4 Search filter

The left side of the TIME row contains only the **filter topics…** search box. The filter matches part ID, part label, topic name, and full topic path. Multiple whitespace-separated words must all match. The query is persisted as `mviz-search`; the selection counter remains visible separately in the bottom bar.

### 6.5 Time-window and playback controls

| Gesture or control | Action |
|---|---|
| Wheel/trackpad over a timeline lane | Scrub the current time |
| Wheel over the left label column | Scroll the parts/topics list natively |
| Ctrl/Cmd + wheel | Zoom the visible time window around the cursor |
| Ctrl/Cmd + drag | Zoom into the dragged time region |
| Plain drag across a lane | Rubber-band select a period (`state.timeSel`) |
| Plain click outside a selection | Seek to that time and clear the period selection |
| Left-click inside a selected period | Open Compact / Expand / Remove actions without clearing the selection |
| Right-click a selected period or compact marker | Toggle compact ↔ expanded |
| Double-click inside a selection | Focus/zoom to the selected period |
| Double-click elsewhere | Reset to the full recording window |
| **Start / End** (outer transport buttons) | Jump to the selected period's bounds, or to the recording start/end when no period is selected |
| **Previous / Next** beside Play | Jump to the previous/next event time or segment boundary |
| **Play/Pause** | Start or pause the synchronized playback clock |
| **Space** | Toggle Play/Pause when focus is outside inputs, selectors, buttons, links, and editable content; focused controls keep their native keyboard behavior |
| **Loop** | Toggle Loop/Once; the Mode selector also provides Backwards playback |
| Playhead `T+…s` pill | Shows the exact current time and stays clamped inside the lane |
| **Rate / Mode** selectors in the top bar | Rates: 1×, 10×, 20×, 60×, 100×, 200×, 240×, 600×; modes: Loop/Once/Backwards |

The transport and both selectors are in the **top bar**. The **28 px bottom status bar** keeps Playing/Paused, `T+…`, the current rate, and mode on the left, with theme and recording controls on the right. The bright bag pill reads **Bag current**, **Bag changed**, **Bag error**, or **Reloading**; its text ellipsizes on narrow screens and collapses to the status dot below 800 px. The reload arrow becomes a **square** while pressed and while a reload is running. Pause state survives pane rebuilds, settings changes, and bag reloads. While playing or seeking in ordinary regions, the visible time window auto-centers on the playhead, clamped at the recording boundaries. When compact geometry intersects the current or candidate window, auto-centering pauses to avoid piecewise-map jumps and does not make a delayed catch-up jump after the playhead leaves the frozen window. Explicit seeks may still recenter from outside an ordinary window. If a period is selected, playback is clamped/looped inside that period. Selection also updates linked globe tracks, 2D/3D plots, event markers, topic dots, and lifetime-line highlighting.

### 6.6 Compact mode

Use the **▾/▸** chip in the TIME row, the Time bar inspector, or **View → Compact timeline**. Compact mode hides part/topic rows, keeps time/segments/events visible, collapses event sublevels to the top four when necessary, and frees the timeline grid row so the viewports can grow.

### 6.7 Compact periods

Select a period by dragging or clicking a segment. **Left-click the selected period** for **Compact to 40 px**, **Expand period**, and **Remove compact** actions as applicable. **Right-click** toggles compact/expanded while retaining the record, so a second right-click recompresses it. Compact spans use the same piecewise time↔pixel map for every row, the playhead, and mouse seeking; their bounds and collapsed state persist per view tab and in config-v2 YAML. Opening the compact menu does not create a playback selection or change the clock bounds. During playback, auto-centering yields around compact geometry so the playhead cannot jump backward; ordinary regions continue to center, and explicit seeks remain available. See the [compact time guide](wiki/compact-time.md) for width-cap, persistence, zoom, and troubleshooting details.

## 7. Inspector and side panel

The right panel is a **single-target inspector**. `settings.js` dispatches the current target to the module that owns its UI; it does not duplicate all feature UI itself.

| Inspector target | How to select it | What you can edit |
|---|---|---|
| **General** | **Settings → General settings** | System/Light/Dark theme, base map, terrain, graticule, TF display, buildings, HUD topic picker, recording summary, pinned topics |
| **View tab** | Click a view tab | Tab name and color; tab layout, raw-topic references, and compact periods are persisted |
| **Time** | Click the TIME row | Compact mode and visible time window |
| **Part** | Click a part name | Color, globe visibility, trace, metadata |
| **Topic** | Click a topic row | Color, units, pin state, type/lifetime/value information, matrix table, and **Inspect topic** |
| **ROS message** | Click one timeline data dot | The complete selected message as read-only plain text, with full copy and **Open full topic** |
| **Pane** | Click a pane header | The selected tool's own props: curves/axes, limits, events, selection mode, color-by, camera, raw-text actions, and export |

Checkboxes use the same custom control throughout the app: a saturated blue fill and clear checkmark in the light theme, with a brighter blue fill and dark checkmark in the dark theme. Hover, keyboard-focus, disabled, and forced-colors states are also styled.

### 7.1 Pinned live values

Pin a topic from its row context menu or topic inspector. Pinned topics appear in the side panel and update at the master-clock time. Complex values such as position and quaternion have component-aware formatting; matrices show their dimensions and row values. Unpin with the row's `✕`, the context menu, or the inspector checkbox. Pins are stored in `mviz-pins`.

### 7.2 Overrides and HUD

Part/topic color and unit overrides are stored in `mviz-props`; visibility, trace, collapsed parts, layers, and other preferences have their own keys. Overrides affect timeline rows, plots, and globe entities without changing the `.bag` file.

The **HUD overlay** starts empty. Pick topics in the General settings or click the HUD frame to reach the picker. The HUD is draggable, minimizable to a pill, and expandable per row to show all components of position/quaternion values. Its position and minimized state are persisted.

### 7.3 View tabs

The `+` button creates a new **empty** tab; it does not silently add a globe. Use View → Split or drag topics onto the empty area to populate it. Tabs have independent pane arrays, names, and colors. `state.panes` always refers to the active tab's array, and layouts are saved in `mviz-tabs`.

Use **File → Save view config — this tab (.yaml)** or **all tabs (.yaml)** to export the layout. The YAML document includes `app: missionviz`, `config_version: 2`, a save timestamp, and a `tabs:` list containing pane types, series/axes, camera settings, selection options, limits, color-by configuration, compact periods, and raw-topic identities. Raw inspector tabs persist only `{partId, topicName}` so they can be reopened after reload; their fetched text is never stored in the configuration.

### 7.4 Matrix constants and raw ROS inspection

Matrix-valued constants use the standard ROS `std_msgs/Float64MultiArray` message. Select a matrix topic row to see a table at the current playback time, including its dimensions, units, and optional row/column labels. The demo's `vehicle/aero/Cd` is a labeled 3×3 body-axis table. Constant/step matrices hold their latest sample; time-varying matrices select whole samples during decimation, keeping values and labels aligned. Matrix topics are deliberately excluded from ordinary scalar and 3D plots.

**Inspect topic** in the topic inspector opens a view tab named after that topic. If the same raw tab already exists, MissionViz switches to it instead of creating a duplicate. The tab contains every recorded message without plot decimation, including nested fields and matrix layout metadata, formatted as deterministic rostopic-echo-like plain text. Use **Refresh** after an in-place bag reload or **Download .txt** to save the complete text. Raw tabs are read-only and do not accept topic drops. View configs preserve only the topic identity, not the potentially large fetched text.

For one individual sample, click its **data dot in the timeline** rather than the topic row. This replaces the single global message selection; multiple messages cannot be selected simultaneously. The Settings panel then shows the complete message in a read-only plain-text area:

- **Copy full message** copies the entire sample to the clipboard. If browser permission is denied, the text is selected so you can press Ctrl/Cmd+C.
- Select any portion of the text and use the browser's normal copy shortcut to copy only that part.
- **Open full topic** opens the undecimated raw tab described above.
- Clicking another dot replaces the current message and moves the highlight. Selecting a different inspector target clears the message selection.

After a bag reload, the selected message remains only if the same topic and exact sample still exist. Raw tabs whose topics disappeared are removed, and stale asynchronous responses are ignored.

### 7.5 Theme preference

A fresh profile defaults to **System**, following the operating system's light/dark preference and updating live when that preference changes. Choose **Settings → Theme: Light** or **Theme: Dark** for an explicit persistent override; choose **Theme: System (follow device)** to resume following the OS. The General settings pills show the same three choices. The selected preference is stored as `mviz-theme`; the effective renderer theme is separate so exports can temporarily use light colors without changing your choice.

## 8. Export, view configs, and watch mode

### 8.1 Exporting

Select a pane header and use the **Export** buttons in its inspector.

| Format | Available for | Notes |
|---|---|---|
| **PNG** | Globe, 2D plot, 3D plot | Captures the current canvas/frame with light-theme colors composited onto an opaque white background, even when the UI is dark |
| **JPG** | Globe, 2D plot, 3D plot | Uses the same light rendering; JPEG has no alpha, so the image is composited onto white |
| **CSV** | 2D and 3D plots | Exports plotted rows; multi-curve time plots sample other curves on the first curve's time grid |
| **SVG** | 2D and 3D plots | Uses light geometry with a transparent background. 2D uses a lightweight vector line/scatter chart. 3D forces a redraw and serializes the **exact current camera view**—cube, grids, boundary ticks, labels, trajectory, points, events, current-time ring, and scalar bar—as absolute vector geometry, with no raster image or substitute 2D transform |
| **`.txt`** | Raw ROS topic tab | Downloads every undecimated message as plain text |
| **YAML** | View tabs | Exports this tab or all tabs through the File menu |
| **`.bag`** | Recording | File → Download recording (.bag) |

Cesium globe rendering uses `preserveDrawingBuffer: true` so image export can read the current frame. Export buttons are also wired through the shared `PlottingTool` options. Image and 3D SVG export temporarily apply light rendering and restore your effective theme in the same JavaScript turn, before asynchronous image encoding; your saved System/Light/Dark preference is never changed. Cesium sky/atmosphere visibility is suppressed only for the capture and then restored exactly. SVG has no background rectangle, so transparency is preserved; PNG/JPG use white because they need an opaque raster background.

### 8.2 Automated disk reloading (watch mode)

MissionViz supports a notebook/recompute workflow:

1. A producer writes a new ROS1 `.bag` atomically (temporary file plus `os.replace`).
2. `app/watcher.py` polls the active file's MD5, size, and mtime every two seconds.
3. On a change, the server re-opens the bag, computes a diff, and broadcasts an SSE **`event: bag`** on `GET /api/watch`.
4. The browser either reloads data automatically or changes the bottom bag pill to **Bag changed** and adds a badge to **⟳**.

The diff reports added/removed topics, per-topic old/new time ranges and message counts, duration, event count, and bag identity. With **auto-refresh** enabled (`mviz-autorefresh`), `reloadData()` fetches the new catalog and all series before swapping `state.rec`, then rebuilds the timeline, panels, and viewports **in place**. Pane layout, plots, selections, pins, theme, and HUD picks are preserved where their topics still exist; references to vanished topics are dropped. A toast summarizes the diff. With auto-refresh off, the ⟳ button receives a badge and you choose when to reload.

The bottom status bar **⟳** calls `POST /api/reload` and then performs the same in-place data refresh. **File → Reload** is a full browser page reload. Uploading a new recording also reloads the page after the upload succeeds.

For reliable watching, producers should never expose a half-written bag. The supplied `Rosbag` builder writes to `<name>.bag.tmp` and atomically renames it only after a successful close.

## 9. System images and UI screenshots

The following images are bundled with the project documentation and use the included demo recording. They are real UI captures, not mockups, and are **regenerated automatically on every push** by `scripts/make_doc_images.py` in `.github/workflows/doc-images.yml`. Captures use fixed viewport sizes, the light theme, paused playback times, and blocked external tile/terrain/Overpass requests for reproducibility; the overview therefore shows the real Cesium globe on the **Bare** ellipsoid. See [Automated documentation images](developer-guide.md#65-automated-documentation-images) for local regeneration and CI details.

### Figure 1 — Main console and Cesium globe

![MissionViz main console with Cesium globe](images/ui-overview.png)

The capture shows the top menu and six-action transport with Rate/Mode selectors, the view tab, Cesium globe pane with recorded tracks, right settings panel, bottom timeline, and the 28 px status bar with its left-aligned `T+`/rate readout. External imagery is blocked for the automated capture, so the globe uses the Bare base map; online browsers can select OSM map or Satellite as described above.

### Figure 2 — 2D multi-curve plot with dual Y axes

![2D multi-curve plot with left and right Y axes](images/ui-plot2d-pane.png)

Altitude and speed are plotted together. The left axis carries altitude in metres and the right `y2` axis (the internal `y1` scale) carries speed in m/s. The red cursor and ringed current-data markers show the shared playback time.

### Figure 3 — Timeline, segments, events, and topic rows

![MissionViz timeline with segments events and topic rows](images/ui-timeline.png)

The TIME row contains the topic filter; the `X/Y selected` counter is at the bottom bar's left and density pills at its right. Below the filter are overlapping segment lanes, event sublevels with shapes/colors, the red playhead and `T+…s` pill, and part/topic rows with lifetime lines and data-point dots or automatic crowd bars.

### Figure 4 — 3D plot axes, labels, ticks, and current-time ring

![3D plot with colored axes labels and tick markers](images/ui-plot3d-pane.png)

Three numeric topics form the green/blue/red axes in drop order. The custom canvas renderer draws the trajectory, scatter points, axis framework, labels, minimum/middle/maximum tick labels, and the current-time marker. Drag to rotate and use the wheel to zoom in the live app.

## 10. Troubleshooting and preferences

### Common issues

| Symptom | What to check |
|---|---|
| **Map (fallback)** or **2D globe (fallback)** | WebGL/WebGL2 is unavailable or blocked. Enable graphics acceleration/WebGL in the browser, then reload. Timeline and plots remain usable without it. |
| Globe is bare or tiles/buildings/terrain are missing | Those layers need internet. Select **Bare** for deliberate offline use; check tile/Overpass/ArcGIS connectivity for online layers. |
| A regenerated bag does not appear | Restart the development server after running `examples/make_bag.py`, or use the bottom status bar ⟳/auto-refresh workflow for an atomically replaced active bag. |
| A topic cannot be plotted | Text, quaternion, relative-state, and matrix topics are not ordinary scalar curves. Use **Inspect topic** for their full ROS content or the matrix table. A 3D axis also rejects binary `{0,1}` and non-finite/non-numeric data. |
| A drop does not create the expected plot | One topic makes a time plot, two make X-vs-Y, and three numeric topics make 3D. More than three selected topics are not auto-plotted. The workspace supports four panes. |
| `localhost` does not connect | Try `http://127.0.0.1:8000`, especially with container port forwarding on Linux. |
| Settings seem to reset | Preferences are browser-local `localStorage`, not server-side recording data. Clearing site data resets them. |

### Useful preference keys

These keys are stored in the browser's local storage for the MissionViz origin:

| Key | Purpose |
|---|---|
| `mviz-theme`, `mviz-mode` | System/Light/Dark theme preference and Loop/Once/Backwards playback mode |
| `mviz-tabs` | View-tab names, colors, panes, camera/plot options, compact periods, and raw-topic identities (never fetched raw text) |
| `mviz-pins`, `mviz-props` | Pinned topics and color/unit overrides |
| `mviz-basemap`, `mviz-buildings`, `mviz-layers` | Base map, OSM buildings, and info-layer choices |
| `mviz-compact`, `mviz-density`, `mviz-search` | Compact timeline, dot density, and topic filter |
| `mviz-collapsed`, `mviz-sidebar` | Contracted parts and sidebar visibility |
| `mviz-evorder`, `mviz-evstyle` | Event sublevel order, shapes, and colors |
| `mviz-ned` | NED/ENU/ECEF widget convention |
| `mviz-autorefresh` | Automatic in-place reload on bag-change SSE events |
| `mviz-hud`, `mviz-hudpos`, `mviz-hudmin` | HUD topic picks, position, and minimized state |

For the wire format, message definitions, module responsibilities, and CI commands, continue with the [Developer Guide](developer-guide.md).
