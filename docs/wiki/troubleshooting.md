# Troubleshooting

[User Guide](../user-guide.md) › [Wiki index](README.md) › Troubleshooting

A symptom-based guide: find what you see, then check what's listed. Each entry
cross-links to the deep-dive page for that area. The main window regions are
shown below for orientation.

![MissionViz main console with Cesium globe, settings panel, timeline, and status bar](../images/ui-overview.png)

*The main console: top menu and transport (top), view tab bar, center panes,
right Settings panel, bottom timeline, and the 28 px status bar with the
selection counter (left) and density/theme/bag/reload controls (right).*

## Contents

1. [Startup and connection](#1-startup-and-connection)
2. [Globe and 3D view](#2-globe-and-3d-view)
3. [Timeline and playback](#3-timeline-and-playback)
4. [Plots and drag-and-drop](#4-plots-and-drag-and-drop)
5. [Tabs, panes, and layouts](#5-tabs-panes-and-layouts)
6. [Data loading, reload, and watch mode](#6-data-loading-reload-and-watch-mode)
7. [Message inspection and clipboard](#7-message-inspection-and-clipboard)
8. [Themes and exports](#8-themes-and-exports)
9. [Preferences and storage](#9-preferences-and-storage)

## 1. Startup and connection

| Symptom | What to check |
|---|---|
| `localhost` does not connect | Use **http://127.0.0.1:8000** — `localhost` is IPv6-flaky with podman/pasta port forwarding on Linux. |
| Page loads but Cesium/Chart.js are missing | The vendored libraries are built into the container image; a dev server without them falls back to pinned CDN copies, which **needs internet access**. Use the container image for a self-contained setup. |
| File → Open recording… fails | The filename must end in `.bag` and the body must be a valid MissionViz ROS1 bag; the server answers 400 on invalid uploads and the browser shows the error. |

## 2. Globe and 3D view

| Symptom | What to check |
|---|---|
| Pane says **Map (fallback)** or **2D globe (fallback)** | WebGL/WebGL2 is unavailable or blocked. Enable graphics acceleration/WebGL in the browser, then reload. MissionViz tries a Leaflet map first, then a 2D canvas globe; timeline and plots remain usable either way. Fallback renderers do **not** draw the TF overlay. |
| Globe is bare; tiles, terrain, or buildings missing | Those layers need internet (OSM tiles, Esri satellite, ArcGIS terrain, Overpass buildings). Select **Bare** for deliberate offline use. Online failure is not data loss — MissionViz falls back to the ellipsoid and shows a hint. |
| 3D buildings never appear | Overpass is flaky under load: MissionViz tries ≥4 mirrors with retries, detects error pages returned with HTTP 200, applies a 30 s failure cooldown, and caches a bounding box only after success. Wait and pan/zoom to retrigger; check network connectivity. |
| TF axes/links invisible | Check all three gates: the **master switch** (General → Display → TF tree, or View → TF tree), the pane's **Frames chip**, and each **part's show-on-globe checkbox**. At whole-Earth zoom the default 100 m axes are tiny — zoom in or raise **Axis length (m)**. Links additionally require the current time to be inside the edge's active window and before any link-kill event. See [tf-tree.md §13](tf-tree.md#13-troubleshooting). |
| A part has no track or model | The part needs a position/ephemeris topic (or a TF parent edge for TF-only frames). Parts with `model: null` and no absolute/legacy position are timeline-only. |
| Camera won't follow a dead stage | Expected behavior is that following **survives** past the last sample (sampling clamps to the topic's `[t_start, t_end]`). If the part vanishes entirely, check its visibility checkbox and trace toggle. |

Deep dives: [Globe and cameras §13](globe-cameras.md#13-troubleshooting) and
[tf-tree.md §13](tf-tree.md#13-troubleshooting).

## 3. Timeline and playback

| Symptom | What to check |
|---|---|
| Space doesn't toggle Play/Pause | Focus is inside an input, textarea, select, button, link, or editable content — Space keeps its native behavior there. Click a neutral area (e.g. the globe background) first. |
| Previous/Next skip button is disabled | There is no earlier/later **event time or segment boundary** relative to the current time; the tooltip says which. |
| Playhead doesn't auto-center the window | Centering is intentionally suspended mid-drag and while active **compact-period** geometry intersects the current/candidate window (to avoid piecewise-map jumps), throttled to 250 ms, and clamped at T+0/T+end. **Playback itself never freezes** — the clock and playhead keep running; only the automatic recentering is suppressed, with no delayed catch-up jump. Explicit seeks still recenter. |
| Playback won't leave a period | A selected period becomes the clock bounds — playback loops/clamps inside it. Click outside the selection on the timeline to clear it (a plain click seeks and clears). |
| Data dots aren't clickable | Crowded samples aggregate into a **non-interactive crowd bar** (no click, no tooltip). Zoom in (Ctrl+wheel or Ctrl+drag) until individual clickable dots separate again; stride is computed from the visible window, so zooming truly restores samples. |
| Can't find the `X/Y selected` counter or density pills | The counter is the **left-most bottom-bar item**; the Normal/Busy/Very busy density pills are on the **bottom bar's right side**. |
| Left-clicking a period shows no compact menu | The period must be **currently selected** first (drag-select it or click its segment), then left-click the selected span or its axis handle. |
| Compacted period isn't 40 px wide | Requested widths scale down on narrow lanes and under the **60 % lane cap** (ordinary time keeps ≥ 40 %); hydration clamps widths to 8–200 px. The stored time bounds are authoritative. |
| Wheel scrolls time instead of the topic list | Wheel over the **lanes** scrubs time; wheel over the **left label column** scrolls the list natively. That split is intentional. |
| Rate reset to 20× after reload | The rate is deliberately **not persisted** (only the Loop/Once/Backwards mode is, as `mviz-mode`). |

Deep dive: [timeline-playback.md](timeline-playback.md) and
[compact-time.md §9](compact-time.md#9-troubleshooting).

## 4. Plots and drag-and-drop

| Symptom | What to check |
|---|---|
| A topic cannot be plotted | Text, quaternion, relative-state, and matrix topics are not ordinary scalar curves — use **Inspect topic** or the matrix table. Position topics plot as altitude (lat/lon components start hidden). |
| A 3D axis is rejected | 3D axes must be **numeric scalar** topics, all finite, and **not binary** (values contained in {0, 1}). A step signal like thrust (0 / 2.2e6) is allowed. |
| A drop doesn't create the expected plot | One topic → time plot; two selected → X-vs-Y; three numeric → 3D. A dragged **multi-selection** maps axes in **recording/timeline order** (green/blue/red); **sequential individual drops** use drop order. More than three selected topics are not auto-plotted. The workspace holds at most **four panes** per tab — when full, a drop converts the target pane instead of opening a new one. |
| Second curve got its own right-hand axis | Expected when its type/units differ from the first curve (`y1`, displayed as `y2`). Reassign per curve in the inspector or by right-clicking the curve. |
| Selected period seems to hide data | The pane's **selection mode** is **filter to selection** (only in-period data drawn) versus **show all + highlight** (all data, shaded period) — switch it in the pane inspector. |
| Plot colors don't match a value mapping | Check the **Color mapping (ParaView)** driver topic, range mode (clamp/grow/never), and special-value colors in the pane inspector. |

Deep dive: [2D plots §12](plot-2d.md#12-troubleshooting).

## 5. Tabs, panes, and layouts

| Symptom | What to check |
|---|---|
| New tab has no 3D view | By design — the **+** button creates an **empty** tab. Use View → Split vertically/horizontally or drag topics onto the empty area. |
| A pane won't close | The last pane in a tab cannot be closed, and neither can the **last remaining globe** ("Keep at least one 3D view open"). |
| Floating pane is off-screen or tiny | Floating positions are clamped inside the viewport on every resize; drag the pane back by its header or press ⤢ to dock it. |
| Layout changed after opening a different recording | Pane configs reference topics by identity; references to topics missing from the new recording are **dropped on load** (series/axes filtered, X-vs-Y reverted, raw tabs removed). |
| Raw topic tab rejects drops / is read-only | Raw tabs are inspection views by design. Open a plot tab for dropping topics. |
| Tab name/color edits don't stick | They save to `mviz-tabs` immediately; if they vanish after a reload, site data may have been cleared (see §9). |

Deep dive: [tabs-layouts-preferences.md](tabs-layouts-preferences.md).

## 6. Data loading, reload, and watch mode

| Symptom | What to check |
|---|---|
| A regenerated bag does not appear | If the **active** .bag was replaced **atomically** on disk (temp file + rename), no restart is needed: click the bottom-bar **⟳** or enable **Auto** — the watcher polls the file every 2 s and the server re-opens it from disk. Restart the server only when it must open a *different* file (e.g. `MVIZ_BAG` changed) or failed to open the bag at startup. See [Recordings & watch mode](recordings-watch.md#atomic-reload-and-watch-mode). |
| Bag pill shows **Bag changed** and ⟳ has a badge | The .bag changed on disk (the watcher polls md5/mtime/size every 2 s) and auto-refresh is off. Click ⟳ to reload in place, or enable **Auto** (`mviz-autorefresh`). |
| Bag pill shows **Bag error** | The displayed data could not be verified against the bag — click the pill/⟳ for the error message; check that the file on disk is complete (producers must write atomically: temp file + rename). |
| Selections/pins disappeared after a reload | In-place reload keeps layout, plots, theme, and selections **whose topics still exist**; references to vanished topics are dropped deliberately. A selected ROS message survives only if the exact sample time still exists. |
| ⟳ vs File → Reload | ⟳ re-reads data from disk and swaps it **in place** (no page reload); **File → Reload** reloads the whole page; uploading a recording also reloads the page after success. |
| Watch mode never fires | The producer must replace the bag **atomically** (the supplied `Rosbag` builder writes `<name>.bag.tmp` then renames) so the watcher never reads a half-written file; the container must see the file via the `./data/recordings` volume or `MVIZ_BAG`. |

## 7. Message inspection and clipboard

| Symptom | What to check |
|---|---|
| Clicking a dot doesn't show a message | Dense runs are **crowd bars**, which are not interactive — zoom in until individual dots separate, then click one. |
| The message panel is empty or says the topic no longer exists | The topic (or that exact sample) vanished from the current recording; reselect a dot in the new data. |
| **Copy full message** says "Selected — press Ctrl/Cmd+C" | Browser clipboard permission was denied; the full text is already selected — just press Ctrl/Cmd+C. Partial copies work by selecting any portion of the read-only text. |
| Message selection cleared unexpectedly | Exactly **one** message is selected globally; clicking another dot replaces it, and selecting a different inspector target (part, topic row, tab, pane) clears it. |
| Raw tab is stale after a bag reload | Press **Refresh** in the raw tab; raw tabs store only the topic identity and re-fetch on demand. |

Deep dive: [Data inspection troubleshooting](data-inspection.md#troubleshooting).

## 8. Themes and exports

| Symptom | What to check |
|---|---|
| Exported PNG/JPG/SVG looks light while the UI is dark | By design — exports render with **light-theme colors**; PNG/JPG are composited onto **white**, SVG keeps a **transparent** background. Your saved preference is never modified. |
| Globe export has no sky or stars | By design — sky box/atmosphere are suppressed only for the capture and restored immediately after. |
| 2D SVG looks different from the on-screen plot | The 2D SVG is a fixed 900×560 lightweight redraw with a single shared Y scale — no dual axes, cursor, events, selection shading, step rendering, ParaView colors, or scalar bar. Use **PNG** for the exact current appearance; the **3D** SVG, by contrast, is the exact current camera view. |
| CSV has empty cells or fewer rows than expected | Multi-curve CSVs sample other curves on the **first curve's time grid** (empty cell when no sample exists), and browser series are server-decimated per window. Use Inspect topic → **Download .txt** for full fidelity. |
| UI theme changed when my OS theme changed | The preference is **System**, which follows the OS live. Pin an explicit choice via **Settings → Theme: Light/Dark** or the General pills; the bottom-bar sun/moon button also pins an explicit choice (and leaves System). Check the active pill in General settings — it shows the stored preference. |
| View-config import fails | The file must contain `app: missionviz`, a non-empty `tabs:` list, and `config_version` ≤ 2; the error message names the exact reason. |

Deep dive: [themes-exports.md](themes-exports.md).

## 9. Preferences and storage

| Symptom | What to check |
|---|---|
| All settings reset | Preferences are browser-local `localStorage` for the MissionViz origin — **not** server-side and **not** inside the .bag. Clearing site data restores every default. |
| A colleague doesn't see my layout/compacted periods | Layouts live in `mviz-tabs` in *your* browser. Share them via **File → Save view config (.yaml)** and have them use **File → Open view config…**. |
| Something looks different on another machine | Theme, density, pins, tabs, TF settings, NED convention, HUD, and similar are all per-browser. Compare the [preference key table](tabs-layouts-preferences.md#72-all-preference-keys). |

---

If none of the above matches, note the recording's schema version
(`GET /api/meta`), the browser and version, and the exact gesture sequence, and
report it on the
[MissionViz issue tracker](https://github.com/WyllDuck/MissionViz/issues).

[← Previous: Themes & exports](themes-exports.md) · [Wiki index](README.md) · [Next: Getting started →](getting-started.md)
