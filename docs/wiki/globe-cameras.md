# Globe and Cameras

[Documentation](../README.md) › [Wiki index](README.md) › Globe and cameras

This page is the task guide for the **CesiumJS Earth view**: what the globe
draws for each part, which base maps and layers are available, how the
renderer falls back when WebGL is missing, and every camera mode and control
(Follow/orbit, FRM, ATC, FRZ, FIT, Iso/Top/Orbit, the NED widget). It is written
for trajectory, attitude, and assembly reviewers. For the message formats
behind the tracks, see the [trajectory deep dive](trajectory.md); for the TF
overlay's graph semantics, see the [TF tree deep dive](tf-tree.md).

## Contents

1. [What the globe draws](#1-what-the-globe-draws)
2. [Base maps, terrain, and graticule](#2-base-maps-terrain-and-graticule)
3. [OSM 3D buildings](#3-osm-3d-buildings)
4. [Info layers](#4-info-layers)
5. [TF overlay](#5-tf-overlay)
6. [Fallback renderers when WebGL is unavailable](#6-fallback-renderers-when-webgl-is-unavailable)
7. [Camera modes](#7-camera-modes)
8. [Camera controls at a glance](#8-camera-controls-at-a-glance)
9. [Anchor, look-at, fixed rotation, and offset capture](#9-anchor-look-at-fixed-rotation-and-offset-capture)
10. [NED / ENU / ECEF orientation widget](#10-ned--enu--ecef-orientation-widget)
11. [Framing: FIT, Iso home, Top view, Reset cameras](#11-framing-fit-iso-home-top-view-reset-cameras)
12. [Persistence](#12-persistence)
13. [Troubleshooting](#13-troubleshooting)

<a id="tracks-models-and-orientation"></a>
## 1. What the globe draws

The globe pane is implemented by `MapViewTool` in
`app/static/js/plotting_tools/mapview/view3d.js` on top of CesiumJS. For every
part that has a position topic, the pane builds:

| Element | Behavior |
|---|---|
| **Trajectory polyline** | One line per part in the part's color, sampled from its position topic inside the topic's `[t_start, t_end]` window. |
| **Track points** | Up to 150 sampled data points per part (stride = `ceil(samples/150)`), drawn as small dots with a light outline. They are also the targets of [color mapping](color-mapping.md) and period filtering. |
| **Current-position marker + label** | A larger dot with the part ID label, placed at the master-clock time. |
| **3D model** | A primitive model chosen by the part's `model.kind`: `rocket`, `fairing`, `satellite`, `boat`, or `building`. |
| **TF body axes** | Red/green/blue frame axes when frames are enabled (see [§5](#5-tf-overlay)). |

Position sampling prefers schema-2 `EphemerisSample` topics: ECEF samples are
used directly, ICRF and TEME samples are rotated into the Earth-fixed frame at
the sample time, and legacy `NavSatFix`-style topics fall back to
longitude/latitude/altitude. Sampling is **clamped to the topic's
`[t_start, t_end]`**, so a dead stage remains followable at its last sample
instead of disappearing mid-playback. See the
[trajectory guide](trajectory.md) for frames, units, and quaternion order.

Model orientation follows the same rule as the TF graph: schema-2 recordings
use the absolute ECEF orientation reconstructed from `RelativeState` edges;
legacy recordings compose the local ENU frame with the part's quaternion TF
topic. Rocket-like models are drawn at an exaggerated scale (`MODEL_SCALE =
100`) so they stay visible during close following; boats and buildings use
their recorded real-world dimensions. Rocket models include a nose cone,
engine nozzles that gimbal while a thrust topic is positive, grid fins, and
landing legs that appear below 8 km while descending.

Use the part row's **show-on-globe checkbox** to hide a part, its context menu
or inspector to toggle its **trace**, and hover a part row (or its globe
track) to cross-highlight the two. Selecting a period on the timeline filters
tracks and track points to that period.

![MissionViz main console with the Cesium globe showing recorded tracks, the timeline, and the settings panel](../images/ui-overview.png)

*The first-run tab in the real application: Cesium globe with recorded tracks,
the floating altitude profile, the timeline, and the status bar. Automated
captures block external imagery, so this globe uses the Bare ellipsoid; online
browsers can select OSM or satellite imagery (§2). Capture paused at T+480.2 s.*

![Globe track points colored by a scalar driver topic via the pane's color mapping](../images/ui-globe-color.png)

*Value-based colors on the globe: the sampled track points are recolored by
the driver topic's value at each point's recorded time (see
[Color mapping](color-mapping.md#10-where-the-colors-appear)). Track lines keep
their part colors. For this documentation close-up only, markers and models are
hidden and the camera fits the ascent tracks so the point colors stay legible;
in normal use those entities remain visible with their part colors.*

<a id="base-maps-and-layers"></a>
## 2. Base maps, terrain, and graticule

Base map and layer controls live in **Settings → General settings** and in the
**View** menu; they apply to every globe pane.

| Control | Behavior | Persisted as |
|---|---|---|
| **OSM map** | OpenStreetMap imagery (`tile.openstreetmap.org`). Token-free; needs internet. | `mviz-basemap` |
| **Satellite** | Esri World Imagery through a URL-template provider (max zoom level 19). Token-free; needs internet. | `mviz-basemap` |
| **Bare** | No imagery layer — the plain ellipsoid. The deliberate offline mode. | `mviz-basemap` |
| **Terrain (depth)** | ArcGIS World Elevation 3D terrain. On failure MissionViz falls back to the ellipsoid terrain provider and shows an alert. | session state |
| **Graticule** | Latitude/longitude grid lines on the globe. | General settings |

If an online base map fails to load, the first globe pane automatically
switches to **Bare**, persists that choice, and shows a hint — tile failure is
not a data-loss error. The light/night theme also tints the globe's base color
and the scene background.

![Bare globe with graticule and a translucent sun-elevation info-layer shell](../images/ui-globe-layers.png)

*Globe layers in the automated capture: the Bare ellipsoid, graticule, and one
sun-elevation info-layer shell (§4). The same General settings and View menu
control OSM/satellite base maps, terrain, and OSM buildings (§§2–3), but those
network-dependent layers are deliberately blocked from routine captures.*

## 3. OSM 3D buildings

**3D buildings (OSM)** extrudes OpenStreetMap building outlines around the
camera's current ground point. It is token-free and unrelated to Cesium ion's
OSM buildings tileset (no ion token is used anywhere). Details worth knowing:

- The query bounding box is clamped to roughly ±0.1° around the camera, so
  looking at the horizon does not produce an unbounded query.
- Several Overpass mirrors are tried with retries and backoff; XML/HTML error
  pages and HTTP 429/502/503/504 responses count as failures.
- After a failure, a **30 s cooldown** suppresses further attempts and hints.
- Buildings are re-queried as the camera moves (debounced, and skipped for
  moves smaller than ~0.004°); the area cache is written **only after a
  successful response**, so failed areas can be retried.
- Height comes from the `height` tag (fallback `building:levels × 3 m`, then
  8 m); color shades with height; at most 3000 building entities are created.

Persisted as `mviz-buildings`.

## 4. Info layers

**Info layers** are six **hardcoded** whole-ellipsoid tint shells — fixed in
the source, not user-defined — each driven by a scalar topic on the `earth`
part. Every enabled layer tints a shell slightly above the surface
(1.002 × WGS84 radii), with opacity computed from the topic's value at the
current playback time (clamped to 0–0.8):

| Layer key | Effect |
|---|---|
| `earth|sun/illumination` | Night-side shading |
| `earth|sun/elevation_deg` | Dusk glow |
| `earth|atmosphere/humidity` | Blue humidity tint |
| `earth|wind/speed` | Cyan wind tint |
| `earth|atmosphere/pressure` | Gray pressure tint |
| `earth|atmosphere/temperature` | Warm temperature tint |

Persisted as JSON in `mviz-layers`.

## 5. TF overlay

The RViz-style TF overlay draws a label and red/green/blue X/Y/Z axes with
arrowheads at every frame origin, plus glowing green parent-child links built
from `RelativeState` messages. Three synchronized gates control it: the
persisted **master switch** (General → Display or the View menu), the pane's
**Frames chip**, and each part's show-on-globe checkbox. Axis length (default
100 m) and link width (default 4 px) are adjustable in General settings.

![Globe pane with the TF tree overlay enabled, showing RGB frame axes and green parent-child links](../images/ui-globe-tf.png)

*The TF overlay on the globe: per-frame origin labels, red/green/blue X/Y/Z
axes with arrowheads, and glowing green parent-child links. The overlay is
built by the Cesium renderer only — fallback renderers do not draw it.*

The full graph semantics, kill-edge behavior at separation events, and the ATC
camera's use of the same graph are covered in the
[TF tree deep dive](tf-tree.md).

## 6. Fallback renderers when WebGL is unavailable

The Cesium renderer needs a working WebGL/WebGL2 context. If it cannot start,
the pane degrades in place instead of breaking the app:

1. **Leaflet tiled map** — a 2D map with recorded tracks and current part
   positions (pane title: **Map (fallback)**).
2. **Interactive 2D canvas globe** — drag to rotate, wheel to zoom,
   double-click to reset (pane title: **2D globe (fallback)**).
3. **Unavailable message** — an explanatory note; the timeline, plots, and
   settings remain usable (pane title: **3D view unavailable**).

The fallback renderers show tracks and positions but **not** TF axes/links,
3D models, or info-layer shells. If a pane says *Map (fallback)* or *2D globe
(fallback)*, check the browser's WebGL/graphics-acceleration settings and
reload. The globe pane's inspector shows a matching explanation instead of the
camera controls when a fallback is active.

<a id="camera-modes"></a>
## 7. Camera modes

Camera settings are **per globe pane**. Open them by clicking the pane header
(the inspector shows the pane's own camera section), or use the pane's
bottom-left **FIT / FRM / ATC / FRZ** buttons.

| Mode | Button | What it does |
|---|---|---|
| **Free** | — | Independent camera. Follow processing never reasserts it; Home and Top view use this mode so their framing is not immediately overridden. |
| **Follow / orbit** | (default) | The camera position tracks the anchor (the selection, or the explicit *follow* object) while mouse drag orbits around it. Engaging it frames the anchor: a single object at ~4 km range, several objects via a bounding-sphere fit. |
| **Frame (`FRM`)** | FRM | Camera rigidly attached to the anchor's local **ENU** frame, keeping its captured offset. Press again to return to Follow. |
| **Attach (`ATC`)** | ATC | Camera rigidly attached to the anchor's **body frame**. Schema-2 recordings use the absolute ECEF orientation from the TF graph; legacy recordings compose ENU with the TF quaternion. If the vehicle pitches, rolls, or tumbles, the camera turns with it. Press again to return to Follow. |
| **Frozen (`FRZ`)** | FRZ | Keeps the current camera pose instead of following. Rotation then pivots around the frozen frame. Press again to release the freeze and resume Follow. |
| **FIT** | FIT | Fits the current selection into the window (model-aware range for a single part, bounding sphere for several), or all tracks when there is no useful selection. Selecting `earth` frames the whole globe. |

While playing, every non-free, non-frozen pane re-applies its camera each
clock tick, so the view stays glued to the anchor across loop wraps and
teleports.

## 8. Camera controls at a glance

| Control | Location | Action |
|---|---|---|
| **FIT / FRM / ATC / FRZ** | Globe pane, bottom-left button cluster | Fit selection; toggle ENU-frame / body-frame / frozen modes (active modes are highlighted). |
| **Iso (home)** | Globe pane, bottom-center view tabs | Frames all tracks from a true isometric direction (45° heading, −35.264° pitch) and switches to **Free** mode. |
| **Top view** | Same tab row | Top-down view over the selection (3,000 km range), or the whole globe when nothing is selected; switches to **Free** mode. |
| **Orbit** | Same tab row | Returns to **Follow** mode on the current anchor. |
| **Labels / Traces / Points / Frames chips** | Same tab row, right of the tabs | Per-pane visibility toggles for part labels, trajectory polylines, track points, and TF frames. The Frames chip also reflects the master TF switch; clicking it while the master switch is off turns the master switch on everywhere. |
| **NED widget** | Globe pane corner | Orientation indicator; click opens the convention chooser (§10). |
| **Mode / follow / look at / fixed rot.** | Pane inspector (click the pane header) | The full camera model (§7, §9). |
| **Reset cameras** | Pane inspector | Returns every globe pane to Follow mode, clears look-at and fixed rotation, and re-fits all tracks. |

Home and Top release the camera first (Free mode, identity transform), so
their framing happens in world ECEF rather than inside a stale anchor frame
left behind by Follow/FRM/ATC.

## 9. Anchor, look-at, fixed rotation, and offset capture

The pane inspector's camera section exposes the full model:

- **mode** — free camera / orbit (follow) / fixed — ENU frame / fixed — body
  frame (turns with it) / frozen.
- **follow** (`camAttach`) — choose a specific anchor object instead of using
  the current selection. With no explicit pick, the anchor is the first
  selected part that has a position; a multi-part selection follows the
  **average position** of the selected parts.
- **look at** (`camLookAt`) — keeps the camera position on the anchor while
  aiming its orientation at a second object.
- **fixed rot.** (`camRot`) — heading/pitch/roll offsets in degrees, applied
  relative to the current view direction. It works on its own, without follow
  or look-at.
- **offset** — a readout of the captured camera distance from the anchor.

![Globe pane inspector showing the camera properties: mode, follow, look at, fixed rotation, and offset](../images/ui-camera-props.png)

*The globe pane's camera properties in the inspector: mode, follow anchor,
look-at target, fixed rotation, and the captured offset readout.*

For the rigid modes (FRM/ATC, or any look-at/fixed-rotation combination), the
camera's offset from the anchor is **captured once** when the mode engages (or
when the anchor changes), expressed as heading/pitch/range in the anchor
frame. The range is clamped to 500 m–8 km so engaging from a far globe view
pulls the camera in instead of locking it far away. The stored offset is then
kept across loop wraps and teleports. Changing the follow object re-captures
the offset.

The master **follow** toggle (part selection in the timeline) enables or
disables follow processing globally; selecting `earth` returns the camera to a
whole-globe view.

<a id="ned-enu-and-ecef-widget"></a>
## 10. NED / ENU / ECEF orientation widget

The small circular widget in the globe pane corner projects world axes through
the camera's view matrix, so you always know which way you are looking.
**Clicking the widget opens a chooser menu** listing the three conventions
(with a ✓ on the active one) — it does not cycle directly:

| Convention | Axes shown |
|---|---|
| **NED** (default) | North (red), East (green), Down (blue) |
| **ENU** | East (green), North (red), Up (blue) |
| **ECEF** | Earth-fixed X (red), Y (green), Z (blue) |

![NED orientation widget with its NED/ENU/ECEF chooser menu open](../images/ui-ned-menu.png)

*The orientation widget and its click-opened chooser: NED, ENU, or ECEF, with
the active convention marked. The real menu is positioned above the widget for
this capture so all three choices remain visible.*

An axis pointing directly at or away from the viewer collapses to a dot. The
choice is persisted as `mviz-ned` and applies to every globe pane; the widget
redraws whenever the camera changes.

## 11. Framing: FIT, Iso home, Top view, Reset cameras

All framing operations fit a **world-space bounding sphere** computed from the
track points — never a longitude/latitude rectangle. Recordings can cross the
dateline (the demo has orbital tracks), where a naive lon/lat rectangle
becomes degenerate and would put the camera almost on the surface. The
bounding-sphere fit is dateline-independent and also accounts for altitude.

- **FIT** fits the selection (or all tracks without one); a single part gets a
  model-aware range derived from its recorded dimensions.
- **Iso home** frames all tracks isometrically; with no tracks it falls back
  to a fixed whole-Earth view.
- **Top view** looks straight down at the selection's average position, or at
  the whole globe.
- **Reset cameras** (inspector) restores every globe pane to a broad
  all-tracks view in Follow mode.

## 12. Persistence

| Setting | Stored as |
|---|---|
| Camera mode, follow anchor, look-at target, fixed rotation, pane chips, color-by | View-tab configuration: `mviz-tabs` (local storage) and config-version-2 YAML via **File → Save view config** — every camera change re-saves the tab |
| NED/ENU/ECEF convention | `mviz-ned` |
| Base map | `mviz-basemap` |
| OSM buildings | `mviz-buildings` |
| Info layers | `mviz-layers` |
| TF master switch, axis length, link width | `mviz-tf-tree`, `mviz-tf-axis`, `mviz-tf-link-width` |

Two related toggles are deliberately **session-only**: each part's
show-on-globe visibility and its trace on/off state are not written to local
storage or the view configuration, so they reset on reload. All other
preferences above are browser-local; clearing site data restores defaults.
When a saved configuration is loaded and a referenced topic no longer exists,
the stale reference is dropped.

## 13. Troubleshooting

| Symptom | What to check |
|---|---|
| Pane says **Map (fallback)** / **2D globe (fallback)** / **3D view unavailable** | WebGL/WebGL2 is unavailable or blocked. Enable graphics acceleration, then reload. Timeline and plots keep working either way. |
| Globe is bare, or tiles/terrain/buildings are missing | Those layers need internet. Choose **Bare** deliberately for offline work; check tile/ArcGIS/Overpass connectivity otherwise. A failed base map auto-switches to Bare with a hint. |
| Buildings never appear | Overpass may be down (30 s cooldown after failures); pan/zoom to re-query. The bbox is clamped, so whole-Earth views query only a small area around the camera. |
| Camera will not follow the part | Check the master follow toggle, that the part has a position topic, and that the pane is not in Free or Frozen mode. A part whose samples ended stays followable at its last sample. |
| FRM/ATC seems to snap the camera far away | The offset is captured once on engage and clamped to 500 m–8 km; re-engage the mode from the view you want to keep. |
| Iso/Top framing looks wrong after using ATC | Home/Top release the camera to Free mode first; if a stale anchor frame persists, press **Reset cameras**. |
| Tracks vanish after selecting a period | Period selection filters globe tracks and track points to `[t0, t1]`; clear the selection on the timeline to restore them. |
| TF axes/links missing | See the [TF tree troubleshooting](tf-tree.md#13-troubleshooting) — check the master switch, the pane's Frames chip, and per-part visibility. Fallback renderers never draw the overlay. |
| Clicking the NED widget does not change the convention | It opens a chooser menu rather than cycling; pick NED, ENU, or ECEF from the menu. |
| Part visibility or trace resets on reload | Those two toggles are session-only by design (§12); re-apply them after a reload. |
| Settings reset | Preferences are browser-local `localStorage`; clearing site data resets them. |

---

← Previous: [Workspace and selection](workspace-selection.md) · [Wiki index](README.md) · Next: [2D plots](plot-2d.md) →
