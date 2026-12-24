# View Tabs, Layouts & Preferences

[User Guide](../user-guide.md) › [Wiki index](README.md) › Tabs, layouts & preferences

This guide covers the view-tab bar, pane layouts, floating panes, the
single-target inspector, and exactly what MissionViz persists in browser
storage and in YAML view-config files — including what is deliberately *not*
stored. For pane interaction and selection gestures (selecting parts/topics,
drag-and-drop plotting, pins, HUD), see
[Workspace & selection](workspace-selection.md); this page focuses on layouts,
persistence, and view-config files.

## Contents

1. [View tabs](#1-view-tabs)
2. [Pane layouts](#2-pane-layouts)
3. [Floating panes](#3-floating-panes)
4. [Drag-and-drop plotting rules](#4-drag-and-drop-plotting-rules)
5. [Pane types](#5-pane-types)
6. [The single-target inspector](#6-the-single-target-inspector)
7. [Exact persistence](#7-exact-persistence)
8. [YAML view configs](#8-yaml-view-configs)
9. [Side panel and HUD](#9-side-panel-and-hud)
10. [Troubleshooting](#10-troubleshooting)

## 1. View tabs

The **tab bar** sits directly under the top bar. Each tab is an independent
workspace: its own pane array, name, color, and compact periods.

![View tab bar with several named, colored tabs plus the + button for a new empty tab](../images/ui-view-tabs.png)

*The view tab bar: each tab has its own name and color dot; **+** adds a new
empty tab.*

On **first run** (no saved layout), MissionViz opens one default tab
containing a **globe pane plus a floating altitude-profile plot** docked
bottom-left over the globe. Tabs created later with **+** are **empty**.

| Action | Result |
|---|---|
| Click a tab | Switch to it. The inspector switches to the **View tab** target (name/color editing) |
| **+** button | Create a new **empty** tab — deliberately no globe. Populate it via **View → Split vertically/horizontally** or by dragging topics onto the empty area |
| **✕** on a tab | Close it (only shown when more than one tab exists; the last tab cannot be closed) |
| Click the active tab / switch to it | Opens the tab's name and color editors in the Settings panel |

Internally, `state.panes` **is** the active tab's pane array — modules never
reassign it, they mutate it in place, and switching tabs simply re-points it.
Each tab's layout is saved automatically on every change.

## 2. Pane layouts

The center `#viewports` area holds the **docked** panes in a grid derived from
how many docked panes exist:

![Workspace with multiple docked panes arranged in a grid next to the globe](../images/ui-workspace.png)

*A multi-pane workspace: docked panes share the center grid while floating
panes hover above it.*

| Docked panes | Grid |
|---|---|
| 1 | 1 × 1 |
| 2 | 2 × 1 (side by side) |
| 3–4 | 2 × 2 |

- **View → Split vertically / Split horizontally** adds a new **globe** pane
  (up to **4 panes** maximum per tab) and grows the grid.
- **View → Single view** resets the tab to exactly one globe pane.
- A pane's **✕** button closes it — except the last pane in the tab, and
  except the **last remaining globe** ("Keep at least one 3D view open").
- An **empty tab** shows a placeholder that accepts topic drops; the first
  drop creates the first pane.
- When a pane **floats** (§3), the remaining docked panes re-expand to use the
  freed space.

## 3. Floating panes

Any non-globe pane can float above the globe:

- The **⤢ button** in the pane header (next to ✕) moves the pane into the
  floating layer. Globe panes do not offer this button.
- A floating pane has a **draggable header** (drag anywhere on the header
  except its buttons) and is **resizable** via CSS resize.
- Newly floated panes cascade at an offset position (default 430 × 270 px);
  positions are **clamped inside the available viewport** on every window
  resize so a pane cannot be lost off-screen.
- Press **⤢ again to dock** the pane back — it is re-inserted at its original
  grid index and the grid re-expands.
- The default **profile plot** (altitude of the first part with a position
  topic) starts floating at the bottom-left, above the FIT/FRM/ATC/FRZ button
  cluster and the NED widget.

Floating state and position (`floating`, `fpos`) are part of the pane's
persisted configuration, so they survive reloads and YAML round-trips.

## 4. Drag-and-drop plotting rules

Drag a topic row's label (or a multi-selection, see
[timeline-playback.md §6](timeline-playback.md#6-topic-multi-selection)) onto
a pane or the empty-tab placeholder:

| Drop | Result |
|---|---|
| 1 plottable topic | New 2D time-plot pane (or added as a curve to an existing plot) |
| 2 selected topics | X-vs-Y plot (first in recording order = X, second = Y) |
| 3 numeric topics | Pane converts to a **3D plot**; a dragged multi-selection maps axes in **recording/timeline order** (green/blue/red), while sequential individual drops use **drop order** |
| Shift-drop a numeric topic | Start or extend a 3D plot (drop order) |
| > 3 selected topics | Hint: automatic plotting supports one to three topics |
| Text / quaternion / relative-state / matrix topic | Rejected with an explanatory hint |

Details:

- A **position topic** contributes altitude, latitude, and longitude
  components; latitude/longitude start hidden so the usual first view is
  altitude.
- A curve whose type/units differ from the first curve is assigned to the
  **right-hand axis** (`y1`, displayed as `y2`); you can override this per
  curve in the inspector or by right-clicking the curve.
- A 3D axis must be a numeric scalar topic that is **not** binary (values
  contained in {0, 1}); a step signal such as thrust (0 / 2.2e6) is allowed.
- **Raw topic tabs are read-only** and reject drops.
- **View → New 3D plot pane** creates an empty 3D pane to drop topics onto.

## 5. Pane types

| Type | Tool | Notes |
|---|---|---|
| **globe** | `MapViewTool` (CesiumJS) | 3D Earth view with tracks, models, TF axes, camera modes (FIT/FRM/ATC/FRZ), Iso/Top/Orbit views, Labels/Traces/Points/Frames chips, NED widget. Falls back to a Leaflet map, then a 2D canvas globe, if WebGL is unavailable |
| **plot** | `Plot2DTool` (Chart.js) | Multi-curve time plots and X-vs-Y plots, dual Y axes, cursor + current-time markers |
| **plot3d** | `Plot3DTool` (custom canvas) | Three ordered numeric axes, matplotlib-style cube, drag-rotate / wheel-zoom, current-time ring; no WebGL needed |
| **raw** | `RawTopicTool` | Read-only tab with every undecimated ROS message as plain text; **Refresh** and **Download .txt** actions; opened via **Inspect topic** — reuses an existing tab for the same topic instead of duplicating it |

Clicking a **pane header** selects that pane and shows its own settings UI
(export buttons, curves/axes, limits, events, selection mode, color mapping,
camera) in the inspector.

## 6. The single-target inspector

The right Settings panel shows **exactly one target** at a time; selecting a
different target replaces the previous one:

| Inspector target | How to select it | What you can edit |
|---|---|---|
| **General** | **Settings → General settings** | Theme pills, base map, terrain, graticule, TF display, buildings, HUD topic picker, recording summary, pinned topics |
| **View tab** | Click a view tab | Tab name and color |
| **Time** | Click the TIME row | Compact mode, visible time window |
| **Part** | Click a part name | Color, globe visibility, trace, metadata |
| **Topic** | Click a topic row | Color, units, pin state, type/lifetime/value info, matrix table, **Inspect topic** |
| **ROS message** | Click one timeline data dot | The complete message as read-only plain text, copy actions, **Open full topic** |
| **Pane** | Click a pane header | The pane tool's own props: curves/axes, limits, events, selection mode, color-by, camera, export |

## 7. Exact persistence

Layouts and preferences live in **browser local storage** (per origin), not on
the server. Clearing site data resets them.

### 7.1 View tabs — `mviz-tabs`

A JSON array with one entry per tab:

```text
{ name, color, panes: [ <pane config>, … ], compactPeriods: [ <period>, … ] }
```

Each **pane config** stores exactly these fields (when set):

```text
type, series, axes, xy, mode, floating, fpos, opts,
camMode, camAttach, camLookAt, camRot,
showPoints, selMode, showEvents, limits, limits3, colorBy, rawTopic
```

Each **compact period** stores `{id, name, t0, t1, width, collapsed}`.

Persistence rules:

- Saved automatically on every layout change (split/close/float/dock/drop,
  tab switch, tab rename, chip toggles, compact-period edits, bag reloads).
- **Raw inspector tabs persist only `{partId, topicName}`** — the fetched
  message text is never stored in `mviz-tabs` or in YAML.
- On load (and on YAML import), references to **topics that no longer exist**
  in the active recording are dropped: missing series/axes entries are
  filtered out, an X-vs-Y pane whose topics vanished reverts to a plain pane,
  a color-by driver that vanished is cleared, and raw tabs whose topic
  vanished are removed.
- Compact-period bounds are clamped to the recording duration; widths are
  clamped to **8–200 px** on hydration.

### 7.2 All preference keys

Every key below is read back at startup and written on change — verified
against the source. Anything not listed here is **session-only** (see the list
after the table).

![General settings Display section with the System, Light, and Dark theme preference pills](../images/ui-theme-preference.png)

*The theme preference pills (System / Light / Dark) in General settings —
one of the persisted choices (`mviz-theme`).*

| Key | Contents | Default |
|---|---|---|
| `mviz-tabs` | Tab names, colors, panes, camera/plot options, compact periods, raw-topic identities | first run: one tab with a **globe + floating altitude-profile plot**; tabs added with **+** start empty |
| `mviz-theme` | `system` / `light` / `night` preference | `system` (follows the OS live) |
| `mviz-mode` | `loop` / `once` / `back` playback mode | `loop` |
| `mviz-pins` | Pinned topic keys | none |
| `mviz-props` | Color/unit overrides per part or topic | none |
| `mviz-collapsed` | Contracted part IDs | none |
| `mviz-compact` | Compact timeline mode | off |
| `mviz-density` | Timeline dot stride `1` / `5` / `20` | `1` (Normal) |
| `mviz-search` | Topic filter query | empty |
| `mviz-sidebar` | Settings panel visibility | shown |
| `mviz-basemap` | `osm` / `sat` / `bare` | `osm` |
| `mviz-buildings` | OSM 3D buildings on/off | off |
| `mviz-layers` | Info-layer switches — six hardcoded whole-ellipsoid tint shells (sun illumination, sun elevation, humidity, wind speed, pressure, temperature) | none |
| `mviz-tf-tree` | TF overlay master switch | off |
| `mviz-tf-axis` | TF axis length in metres (min 0.1) | `100` |
| `mviz-tf-link-width` | TF link width in px (min 1) | `4` |
| `mviz-evorder`, `mviz-evstyle` | Event sublevel order; per-kind shape/color | recording order; palette defaults |
| `mviz-ned` | NED widget convention `ned` / `enu` / `ecef` | `ned` |
| `mviz-autorefresh` | Auto in-place reload on bag change | off |
| `mviz-hud`, `mviz-hudpos`, `mviz-hudmin` | HUD topic picks, position, minimized state | empty |

**Session-only (never written to storage):** part show-on-globe visibility
(`partVis`) and per-part trace toggles, graticule and terrain switches, the
event-sublevel collapsed state, follow mode, the playback **rate** (resets to
20×), the current time, the visible time-window zoom, the selected period, and
the topic multi-selection.

## 8. YAML view configs

**File → Save view config — this tab (.yaml)** or **— all tabs (.yaml)**
exports the layout; **File → Open view config…** loads one back (YAML or JSON).

The document shape:

```yaml
app: missionviz
config_version: 2
saved: <ISO timestamp>
tabs:
  - name: Tab 1
    color: "#ff9500"
    panes:
      - type: globe
        camMode: follow
        opts: {labels: true, traces: true, points: true, frames: true}
      - type: plot
        series:
          - {partId: vehicle, topicName: position, comp: alt}
    compactPeriods:
      - {id: period-…, name: staging, t0: 152, t1: 160, width: 40, collapsed: true}
```

- One file can carry **all tabs** (one entry under `tabs:` each); the single-tab
  export names the file after the tab.
- Import validates `app: missionviz`, a non-empty `tabs:` list, and
  `config_version` ≤ 2 — anything else is rejected with an explicit error.
- Import hydrates through the **same code path** as `mviz-tabs`, so compact
  periods, floating positions, camera settings, and color-mapping
  configuration round-trip identically, and vanished-topic references are
  dropped the same way. This makes a saved config a portable way to share a
  workspace (including compacted periods) with another user or browser.

## 9. Side panel and HUD

- The **Settings panel** (right) minimizes via its **⟨** button to a slim rail;
  the rail's **▸** button (or **View → Settings panel**) brings it back.
  Persisted as `mviz-sidebar`.
- The **HUD overlay** (top-left of the 3D view) starts empty. Pick topics in
  **General settings → HUD overlay**, or click the HUD frame to jump to the
  picker. It is **draggable**, **minimizable to a pill** (– button; click the
  pill to restore), and each row **expands** to show all components of
  position/quaternion values. Topic picks, position, and minimized state
  persist as `mviz-hud`, `mviz-hudpos`, `mviz-hudmin`.
- **Pinned topics** (row context menu or topic inspector) show live values at
  the master-clock time in the side panel; pins persist as `mviz-pins`.

## 10. Troubleshooting

| Symptom | What to check |
|---|---|
| New tab shows no globe | By design — new tabs are **empty**. Use View → Split or drag topics onto the empty area. |
| A pane won't close | The last pane in a tab cannot be closed, and neither can the last remaining globe ("Keep at least one 3D view open"). |
| Layout looks different after reload | Layouts restore from `mviz-tabs`; if site data was cleared, defaults return. Pane references to topics missing from the current recording are dropped on load. |
| Floating pane is off-screen | Positions are clamped to the viewport on resize; drag it back by its header or dock it with ⤢. |
| A colleague's config lost my compacted periods | Compact periods travel inside the tab config — share the **File → Save view config** YAML, not just the .bag. |
| Raw tab is empty after reload | Raw tabs store only the topic identity; press **Refresh** to re-fetch the text. If the topic vanished from the bag, the tab is removed. |
| Settings reset | Preferences are browser-local `localStorage`; clearing site data resets them. They are not stored in the .bag or on the server. |

See also the general [troubleshooting guide](troubleshooting.md).

---

[← Previous: Data inspection](data-inspection.md) · [Wiki index](README.md) · [Next: Themes & exports →](themes-exports.md)
