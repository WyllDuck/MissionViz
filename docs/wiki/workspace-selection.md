# Workspace & Selection

[User Guide](../user-guide.md) › [Wiki index](README.md) › Workspace & selection

This guide covers the center workspace — **panes** and **view tabs** — and
everything you select inside it: parts, topics (including the Excel-style
multi-selection and drag-and-drop plotting), time periods, **pinned** live
values, overrides, and the **HUD** overlay. For the recording file workflows,
see [Recordings & watch mode](recordings-watch.md); for the inspector panel
that edits the selected target, see [Data inspection](data-inspection.md).

## Contents

1. [Workspace panes](#workspace-panes)
2. [View tabs](#view-tabs)
3. [Selecting parts](#selecting-parts)
4. [Selecting topics and drag-and-drop plotting](#selecting-topics-and-drag-and-drop-plotting)
5. [Selecting a time period](#selecting-a-time-period)
6. [Pinned live values](#pinned-live-values)
7. [Overrides and HUD](#overrides-and-hud)
   - [Color and unit overrides](#color-and-unit-overrides)
   - [The HUD overlay](#the-hud-overlay)
8. [Troubleshooting](#troubleshooting)

## Workspace panes

![The center workspace: a view tab's pane grid with pane headers carrying float and close buttons](../images/ui-workspace.png)

*Figure 1 — the center workspace: one view tab's pane grid. Each pane header
carries a **⤢ float** button (non-globe panes) and a **✕ close** button;
clicking the header makes the pane the inspector target.*

The center `#viewports` area holds a grid of **panes**. Four pane types
exist, each implemented by its own plot tool:

| Pane type | Renderer | Created by |
|---|---|---|
| **Globe** | CesiumJS (`MapViewTool`) | Default pane; **View → Split vertically / Split horizontally** add globe panes |
| **2D plot** | Chart.js (`Plot2DTool`) | Drop a topic (time plot); sequential drops add curves; drop a 2-topic selection for X-vs-Y |
| **3D plot** | Custom 2D canvas (`Plot3DTool`) | Drop 3 numeric topics, Shift-drop, or **View → New 3D plot pane** |
| **Raw topic** | Plain text (`RawTopicTool`) | **Inspect topic** — see [Data inspection](data-inspection.md#raw-topic-tabs-every-message-undecimated) |

Rules and gestures:

- **At most four panes** per tab; the split actions simply do nothing beyond
  that. **View → Single view** returns to one pane.
- The **⤢ float** button (non-globe panes) moves the pane into a draggable,
  resizable overlay layer — press again to **dock** it back at its grid
  index. The grid layout is derived from docked panes only, so floating panes
  free their grid cells.
- **Click a pane header** to make that pane the inspector target: the right
  panel then shows the tool's own settings (curves/axes, limits, events,
  selection mode, color mapping, camera, export).
- The **first-run tab** is a **globe plus a floating altitude-profile plot**
  bottom-left over the globe; **new tabs are empty** (see
  [View tabs](#view-tabs)).
- Visualization panes share the master clock: seeking or playing updates
  every pane's cursor together.

## View tabs

![The view tab bar with the active tab, further tabs, and the + button for adding an empty tab](../images/ui-view-tabs.png)

*Figure 2 — the view tab bar below the top bar. The `+` button adds a new,
empty tab; clicking a tab makes it the inspector target, where its name and
color are editable.*

The **tab bar** switches between independent pane layouts:

- **`+` creates a new, empty tab** — deliberately no silent globe; split a
  view or drag topics onto the empty area to populate it.
- Each tab has its own **name and color**, editable when the tab is the
  inspector target (click the tab), and its own pane array, camera settings,
  and compact periods.
- Layouts persist in browser storage as **`mviz-tabs`** and travel between
  machines via **File → Save view config — this tab / all tabs (.yaml)**
  (`app: missionviz`, `config_version: 2`) and **File → Open view config…**
  (YAML or JSON). Raw inspector tabs persist only their topic identity, never
  fetched text.

## Selecting parts

Part rows live in the timeline's parts/topics list:

| Gesture | Result |
|---|---|
| Click the part name | Select and **follow** the part (camera orbits it) |
| Shift-click additional parts | Multi-part selection; the camera follows their **average position** |
| Part row checkbox | Show/hide the part on the globe |
| Right-click the row | Info, selection, zoom, visibility, and trace toggles |
| Contract chevron | Collapse/expand the part's topic rows |

Selecting a part also makes it the **inspector target** (part properties:
color, globe visibility, trace, metadata). **Edit → Clear selection** and
**Edit → Select all parts** are the menu shortcuts.

> **Session-only state:** per-part globe **visibility** (the checkbox) and
> **trace** toggles last for the session only — they reset when the page
> reloads. Color and unit **overrides**, by contrast, persist (see
> [Color and unit overrides](#color-and-unit-overrides)).

## Selecting topics and drag-and-drop plotting

Topic rows support an **Excel-style multi-selection** (the `X/Y selected`
counter sits at the **left-most position of the bottom status bar**):

| Gesture | Selection behavior |
|---|---|
| Click the **circle** at the left of a topic row | Toggle that topic in/out of the multi-selection |
| Click the topic **row** | Select only that topic and make it the anchor; also opens the topic inspector |
| Ctrl/Cmd + click | Toggle the topic while preserving the rest |
| Shift + click | Select the range from the anchor to the clicked topic |

**Order matters for plots, and it has two different sources.** Dragging one
of several selected topics carries the **whole selection** onto a pane **in
recording/timeline order** (the order topics appear in the timeline) — not in
the order you circle-clicked them. Dropping topics **one at a time** instead
appends them in **drop order**. The drop result depends on how many usable
(plottable) topics arrive:

| Usable topics | Result |
|---|---|
| 1 | Ordinary topic-versus-time plot |
| 2 (as a selection drag) | **X-vs-Y plot** — the first topic in timeline order supplies X and the time grid; clicking a point seeks to its recorded time |
| 3 numeric scalar topics | **3D plot** — axes assigned **green / blue / red** in timeline order for a selection drag, or in drop order for sequential individual drops |
| More than 3 | A hint explains that automatic plotting supports one to three topics |

Non-plottable selections are skipped with an explanatory hint. Text,
quaternion, relative-state, and matrix topics are not ordinary scalar curves;
a 3D axis additionally rejects **binary `{0,1}`** signals and non-finite or
non-numeric data. A single topic can also be plotted via its right-click menu
(**Plot in new pane**), and the row's context menu offers **Pin topic**,
**Inspect topic (full ROS text)**, and **Copy topic path**.

![2D plot pane plotting vehicle altitude on the left axis in metres and speed on the right-hand axis in metres per second, with the red current-time cursor and ringed current-data markers](../images/ui-plot2d-pane.png)

*Figure 3 — a 2D multi-curve pane built by dropping topics one at a time:
vehicle altitude (m, left axis) and speed (m/s, right `y2` axis) with the red
cursor and ringed current-time markers. Curves with different units are
assigned to the right-hand axis automatically; right-click a curve to remove
it or move it between axes.*

![3D plot pane with three numeric topics assigned to green, blue, and red cube-boundary axes, with axis names, units, tick labels, and the current-time ring](../images/ui-plot3d-pane.png)

*Figure 4 — a 3D plot pane: three numeric topics (`vehicle/alt`,
`vehicle/speed`, `vehicle/stage2/thrust`) assigned to the green, blue, and
red axes. The matplotlib-style cube surrounds the data; drag to rotate, wheel
to zoom, double-click to reset.*

## Selecting a time period

A **period selection** (`timeSel`) is the time-domain counterpart of topic
selection:

- **Plain drag** across a timeline lane rubber-band selects a period; clicking
  a **segment** selects its named period. Exact bounds are editable in the
  bottom bar's `t0 – t1` inputs.
- Linked views respond per pane: **filter to selection** draws only data
  inside `[t0, t1]`; **show all + highlight** keeps everything and shades the
  period (with the segment name when the selection came from one). Globe
  tracks, 2D/3D plots, event markers, topic dots, and lifetime lines all
  highlight together.
- **Playback loops inside the selection**; the transport **Start/End** buttons
  jump to its bounds (or the recording bounds when nothing is selected).
- **Double-click** inside the selection zooms to it; double-click elsewhere
  resets to the full recording.
- **Compact periods** change only the time↔pixel **mapping** — the clock and
  playhead keep running. What pauses is the *automatic visible-window
  recentering* around active compact geometry (with no delayed catch-up jump
  afterwards); explicit seeks still recenter. Left-click a selected period
  for the compact actions, right-click to toggle compact ↔ expanded — see the
  [compact timeline guide](compact-time.md).

## Pinned live values

![Live values at the master-clock time: the pinned-topics list in the right settings panel and the HUD overlay floating over the viewports](../images/ui-pins-hud.png)

*Figure 5 — two live-value surfaces that update at the master-clock time: the
**pinned topics** list in the right settings panel and the **HUD overlay**
floating over the viewports. Globe markers, labels, and track sample dots are hidden in this
UI-focused capture so coincident demo parts do not obscure the panels; track polylines remain.*

**Pins** keep chosen topics visible in the right side panel with values that
update at the master-clock time:

- Pin from a topic row's **right-click menu** (**Pin topic**) or the topic
  inspector's **pinned** checkbox; unpin with the row's **✕**, the context
  menu, or the checkbox. **Edit → Unpin all topics** clears the list.
- Complex values get component-aware formatting (position, quaternion,
  ephemeris, relative state); matrices show their dimensions and row values.
- Pins persist as **`mviz-pins`**; pins whose topics vanish after a bag
  reload are dropped automatically.

## Overrides and HUD

### Color and unit overrides

Part/topic **color** and **unit** overrides are edited in the part/topic
inspector and persist as **`mviz-props`**. They restyle timeline rows, plots,
and globe entities — never the `.bag` file. (Per-part visibility and trace
toggles are different: they are session-only, see
[Selecting parts](#selecting-parts).)

### The HUD overlay

The **HUD** is a dark translucent table (name · value · unit) floating at the
top-left of the viewports area:

- It **starts empty** — only topics you pick appear. Pick them in **Settings →
  General settings → HUD** checkboxes, or **click the HUD frame** (a plain
  click without dragging) to reach the picker.
- **Drag** it anywhere; **minimize** it to a pill with the `–` button (the
  pill restores it); **click a row** to expand all components of
  position/quaternion-class values.
- The current `T+` time and playback rate live in the **bottom status bar**,
  not in the HUD.
- Persisted as **`mviz-hud`** (topic picks), **`mviz-hudpos`** (position),
  and **`mviz-hudmin`** (minimized state); picks whose topics vanish after a
  reload are dropped.

## Troubleshooting

| Symptom | What to check |
|---|---|
| A drop does not create the expected plot | One topic → time plot, two (selection drag) → X-vs-Y, three numeric → 3D; more than three are not auto-plotted. Non-plottable topics (text, quaternion, relative-state, matrix) are skipped with a hint. |
| 3D axes are in an unexpected order | A selection drag assigns axes in **recording/timeline order**, not circle-click order; sequential individual drops use drop order. |
| A 3D drop is rejected | 3D axes must be scalar, finite, numeric, and **not** binary `{0,1}`. |
| Split buttons do nothing | The tab already holds **four panes** (the maximum); close one or use Single view. |
| A floating pane will not dock | Press **⤢** again; only non-globe panes float. |
| The `X/Y selected` counter is missing | It lives at the **bottom status bar's left-most** position, not in the TIME row. |
| Part visibility/trace toggles reset | They are **session-only** by design; only overrides, pins, and the other `mviz-*` preferences persist. |
| Pinned/HUD values stopped updating | Their topics may have vanished in a bag reload; re-pin after checking the topic list. |
| A new tab looks broken/empty | New tabs are **intentionally empty**; split a view or drag topics onto the area. |

---

[← Previous: Recordings & watch mode](recordings-watch.md) · [Wiki index](README.md) · [Next: Globe & cameras →](globe-cameras.md)
