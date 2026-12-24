# Themes & Exports

[User Guide](../user-guide.md) › [Wiki index](README.md) › Themes & exports

This guide covers the System/Light/Dark theme system and every export format
MissionViz offers — PNG, JPG, CSV, SVG, raw-text .txt, YAML view configs, and
the .bag recording itself — including exactly how faithful each export is and
where its limits are.

## Contents

1. [The theme system: preference vs effective theme](#1-the-theme-system-preference-vs-effective-theme)
2. [Changing the theme](#2-changing-the-theme)
3. [Export formats at a glance](#3-export-formats-at-a-glance)
4. [PNG and JPG image export](#4-png-and-jpg-image-export)
5. [CSV data export](#5-csv-data-export)
6. [SVG vector export](#6-svg-vector-export)
7. [Raw topic text and recording download](#7-raw-topic-text-and-recording-download)
8. [YAML view-config export](#8-yaml-view-config-export)
9. [Fidelity limits summary](#9-fidelity-limits-summary)
10. [Troubleshooting](#10-troubleshooting)

<a id="system-light-and-dark"></a>
## 1. The theme system: preference vs effective theme

MissionViz separates two things:

- **Preference** (`state.themePref`): your choice — **`system`** (default),
  **`light`**, or **`night`** (the dark theme). Persisted as `mviz-theme`.
- **Effective theme** (`state.theme`): what all renderers actually use —
  `light` or `night`. Every renderer branches on this: the CSS
  (`<html data-theme="…">`), the Cesium globe, Chart.js 2D plots, and the
  custom 3D plot.

![MissionViz UI in the dark (night) theme with the globe, plots, and timeline rendered in dark colors](../images/ui-theme-night.png)

*The effective dark (`night`) theme applied across the whole UI.*

Behavior of each preference:

| Preference | Behavior |
|---|---|
| **System** (default) | Follows the OS `prefers-color-scheme` setting and **updates live** when the OS preference changes. A missing or unrecognized stored value also means System. |
| **Light** | Always light, regardless of the OS. |
| **Dark** | Always dark (`night`), regardless of the OS. |

Once you pick Light or Dark explicitly, live OS changes no longer apply;
choosing **System** again resumes following the OS. Checkboxes and all other
controls use custom theme-aware styling (saturated blue with a clear checkmark
in light; brighter blue with a dark checkmark in dark), including hover,
keyboard-focus, disabled, and forced-colors states.

## 2. Changing the theme

Three synchronized controls exist:

![System, Light, and Dark theme preference pills in the General settings Display section](../images/ui-theme-preference.png)

*The System / Light / Dark preference pills in General settings → Display.*

| Control | Location | Notes |
|---|---|---|
| **Settings → Theme: System (follow device) / Light / Dark** | Top menu | Checkmark follows the stored **preference**, so exactly one of the three is marked even while System resolves to the opposite effective theme |
| **System / Light / Dark pills** | Settings panel → General settings → Display | Same three choices; the active pill reflects the preference |
| **Sun/moon button** | Bottom status bar | Flips the **effective** theme and pins it as an explicit Light/Dark choice — thereby **leaving System**: from System it lands on the opposite of what the OS currently shows (matching the icon). To return to following the OS, choose System in the menu or pills |

<a id="export-formats-and-fidelity"></a>
## 3. Export formats at a glance

Select a **pane header** and use the **Export** buttons in its inspector
(PNG/JPG for every pane; CSV/SVG additionally for plot panes):

![Pane inspector showing the Export row with PNG, JPG, CSV, and SVG buttons](../images/ui-export-props.png)

*The pane inspector's Export buttons (PNG/JPG always; CSV/SVG on plot panes).*

| Format | Available for | Background | Fidelity |
|---|---|---|---|
| **PNG** | Globe, 2D plot, 3D plot | Opaque **white** | Raster capture of the current canvas at its current pixel size, rendered with **light-theme colors** even when the UI is dark |
| **JPG** | Globe, 2D plot, 3D plot | Opaque **white** (JPEG has no alpha) | Same light rendering as PNG; quality 0.92 |
| **CSV** | 2D and 3D plots | — | The plotted rows as data (see §5 for the exact sampling rules) |
| **SVG** | 2D and 3D plots | **Transparent** (no background rectangle) | Light-geometry vector output; 2D is a lightweight redrawn chart, 3D is the **exact current camera view** (see §6) |
| **.txt** | Raw ROS topic tab | — | Every undecimated message as deterministic plain text |
| **YAML** | View tabs | — | Full layout/configuration export via the File menu (§8) |
| **.bag** | Recording | — | **File → Download recording (.bag)** — the original ROS1 recording |

**Exports never change your saved theme preference.** Image and 3D-SVG export
temporarily switch only the *effective* theme to light, capture synchronously,
and restore your theme in the **same JavaScript turn** (try/finally), before
any asynchronous image encoding — so there is no visible flicker and no race.

## 4. PNG and JPG image export

- The pane re-renders under a forced **light** theme and the pixels are
  composited **synchronously** onto an independent canvas filled with opaque
  **white** — for both PNG and JPG (only SVG exports stay transparent).
- **Globe panes**: the current frame is rendered first (Cesium runs with
  `preserveDrawingBuffer: true` so the canvas can be read). During the capture
  only, the sky box and sky atmosphere are **hidden** and the background color
  is set to white — otherwise Cesium's default sky/stars would stay black in a
  "light" export. All of this is restored exactly immediately after the capture.
- The 2D fallback globe re-renders synchronously in the export theme as well.
- File names: `<recording>-<pane type>.png` / `.jpg` (e.g.
  `invented-ascent-multipart-globe.png`).

**Limits:** the output is a raster of the canvas **as currently sized and
zoomed** on screen — resize the pane first if you need more pixels. Globe
exports capture the WebGL canvas only (no HTML overlay such as the NED widget
or pane buttons).

## 5. CSV data export

CSV exports the pane's **plotted rows**, with a header row and RFC-style
quoting for cells containing commas, quotes, or newlines:

| Pane kind | Columns | Row sampling |
|---|---|---|
| Time plot (multi-curve) | `t`, then one `part/topic[:component]` column per curve | Rows are built on the **first curve's time grid**; every other curve is **sampled at those times** (nearest/step-aware lookup). A curve with no sample at a time gets an empty cell |
| X-vs-Y plot | `t`, `x:<topic>`, `y:<topic>` | Each point keeps its original recorded time |
| 3D plot | `t`, `axis1:<topic>`, `axis2:<topic>`, `axis3:<topic>` | Points on the first axis topic's time grid, other axes sampled at those times |

File name: `<recording>-<pane type>.csv`.

**Limits:** CSV contains the data **as loaded for display** (the browser's
series, which the server decimates to `max_points` per request window) — not
necessarily every recorded message. For full-fidelity raw data use **Inspect
topic** → **Download .txt** (§7). Globe panes have no CSV export.

## 6. SVG vector export

### 2D plots — lightweight vector chart

A clean, minimal **fixed 900 × 560** vector chart is generated from the same
loaded (potentially decimated) rows as CSV: title (recording name + pane
type), axis lines with six tick positions per axis, one polyline per curve in
its topic color, and a legend. The background is **transparent** (SVG supports
alpha; no background rectangle is emitted).

**Limits:** this is a **redrawn** lightweight chart, **not WYSIWYG** — a
single shared Y scale and the exporter's own ticks, fonts, and layout. It
deliberately omits the interactive view's extras: **dual Y axes, the
current-time cursor and markers, event overlays, selection
filtering/highlighting, step rendering, ParaView color mapping, and the scalar
bar** are all absent. Use PNG when you need the exact on-screen appearance.

### 3D plots — exact current-scene vector SVG

The 3D export is fundamentally different and **not** a substitute flat chart:

1. The effective theme is forced to light and the pane **synchronously
   rebuilds its retained scene** (`_draw3d()`), so every primitive — back
   panes, grids, cube edges, boundary ticks, axis titles, trajectory,
   depth-sorted points, event rings and names, the current-time ring, and the
   scalar bar — is generated with light-theme colors.
2. The scene is serialized to SVG as **absolute vector geometry** with the
   **current camera rotation, perspective, and zoom already applied** to every
   vertex. There is no embedded raster image and no root 2D transform standing
   in for the 3D projection.
3. The background is removed for a **transparent** result; the user's theme is
   restored in the same turn.

**Limits:** the SVG captures the view **as currently rotated/zoomed** — rotate
the plot first if you want a different angle. Text is exported as SVG text
elements, so fonts depend on the viewer.

## 7. Raw topic text and recording download

- **Inspect topic** (topic inspector or row context menu) opens a read-only
  raw tab containing **every recorded message without plot decimation**,
  including nested fields and matrix layout metadata, formatted as
  deterministic rostopic-echo-like plain text. **Download .txt** saves the
  complete text; **Refresh** re-fetches after an in-place bag reload.
- **File → Download recording (.bag)** downloads the active ROS1 recording
  unchanged.

## 8. YAML view-config export

**File → Save view config — this tab (.yaml)** / **— all tabs (.yaml)** exports
the workspace as a versioned YAML document (JSON is also accepted on import):

```yaml
app: missionviz
config_version: 2
saved: <ISO timestamp>
tabs:
  - name: <tab name>
    color: "#ff9500"
    panes: [ … ]
    compactPeriods: [ … ]
```

Each pane entry carries its configuration fields — `type`, `series`, `axes`,
`xy`, `mode`, `floating`, `fpos`, `opts`, `camMode`, `camAttach`, `camLookAt`,
`camRot`, `showPoints`, `selMode`, `showEvents`, `limits`, `limits3`,
`colorBy` (including custom ParaView transfer-function control points), and
`rawTopic`. Compact periods carry `{id, name, t0, t1, width, collapsed}`.

**Fidelity limits:**

- Raw inspector tabs export **only the topic identity** `{partId, topicName}`
  — never the fetched message text.
- Topic references are **identities, not data**: importing a config into a
  browser whose recording lacks those topics drops the affected series/axes
  (the pane survives without them).
- `config_version` greater than 2 is rejected; documents without
  `app: missionviz` or with an empty `tabs:` list are rejected with an
  explicit error.

See [tabs-layouts-preferences.md §8](tabs-layouts-preferences.md#8-yaml-view-configs)
for the persistence and hydration rules in detail.

## 9. Fidelity limits summary

| Export | What you get | What you don't get |
|---|---|---|
| PNG/JPG | Exact current canvas pixels, light theme, white background | Resolution beyond the on-screen canvas size; HTML overlays (NED widget, buttons); dark-theme appearance |
| CSV | Plotted rows on the first curve's/axis's time grid | Undecimated raw messages; empty cells where a curve has no sample at a grid time |
| SVG (2D) | Fixed 900×560 transparent vector chart, one polyline per curve, single shared Y scale | Not WYSIWYG: no dual axes, cursor/current-time markers, events, selection shading, step rendering, ParaView colors, or scalar bar; own ticks/fonts/layout; loaded (potentially decimated) data |
| SVG (3D) | Exact current-camera vector scene, transparent background | Other camera angles than the current one; guaranteed font metrics across viewers |
| .txt | Every undecimated ROS message as plain text | — (this is the full-fidelity data export) |
| YAML | Full layout/config, portable across browsers | Recorded data itself; raw-tab text content |
| .bag | The complete original recording | — |

## 10. Troubleshooting

| Symptom | What to check |
|---|---|
| Export looks light while the UI is dark | By design — all image/SVG exports render with light-theme colors; your saved preference is never changed. |
| PNG/JPG has a white background | By design — raster exports are composited onto opaque white; only SVG keeps transparency. |
| SVG opens with a transparent/white background | By design — no background rectangle is emitted; place it on your own background. |
| Globe export shows no sky/stars | By design — sky box/atmosphere are suppressed during capture so the light export is not black. |
| CSV has empty cells | The other curves had no sample at the first curve's time-grid points; this is expected sampling behavior. |
| CSV doesn't contain every recorded message | Browser series are server-decimated per request window; use Inspect topic → Download .txt for full fidelity. |
| 2D SVG looks different from the screen plot | The 2D SVG is a fixed 900×560 lightweight redraw (single Y scale, no dual axes/cursor/events/selection/step/ParaView colors/scalar bar), not a screenshot — use PNG for exact appearance. |
| UI theme changed when my OS theme changed | The preference is **System**, which follows the OS live. Pin an explicit choice with **Settings → Theme: Light/Dark** or the General pills; the bottom-bar sun/moon button also pins an explicit choice (and leaves System). |
| Importing a view config fails | The file must be a MissionViz document (`app: missionviz`, non-empty `tabs:`, `config_version` ≤ 2); the error message names the reason. |

See also the general [troubleshooting guide](troubleshooting.md).

---

[← Previous: Tabs, layouts & preferences](tabs-layouts-preferences.md) · [Wiki index](README.md) · [Next: Troubleshooting →](troubleshooting.md)
