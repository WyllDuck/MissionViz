# 2D Plots

[Documentation](../README.md) › [Wiki index](README.md) › 2D plots

This page is the task guide for the **2D multi-curve plot pane** (`Plot2DTool`,
Chart.js line charts): the canonical drop rules, multi-curve and dual-axis
behavior, X-vs-Y plots, the current-time cursor and markers, limits, event
overlays, and period filtering/highlighting. It is written for telemetry
reviewers. Value-based point colors and the scalar bar are covered in
[Color mapping](color-mapping.md); 3D plots in [3D plots](plot-3d.md).

## Contents

1. [Canonical drop rules](#1-canonical-drop-rules)
2. [Multi-curve time plots](#2-multi-curve-time-plots)
3. [Dual Y axes](#3-dual-y-axes)
4. [X-vs-Y plots](#4-x-vs-y-plots)
5. [Cursor, current-time markers, and click-to-seek](#5-cursor-current-time-markers-and-click-to-seek)
6. [Period selection: filter vs highlight](#6-period-selection-filter-vs-highlight)
7. [Event overlays](#7-event-overlays)
8. [Axis limits, points, and step rendering](#8-axis-limits-points-and-step-rendering)
9. [The pane inspector](#9-the-pane-inspector)
10. [Export](#10-export)
11. [Persistence](#11-persistence)
12. [Troubleshooting](#12-troubleshooting)

<a id="creating-and-editing-curves"></a>
## 1. Canonical drop rules

Plots are created by dragging topics from the timeline onto a pane. The number
of **usable** (plottable) topics in the drop decides the result:

| Drop | Result |
|---|---|
| **1 topic** | A time plot (topic vs `t`). Dropping on empty space or a globe pane opens a new plot pane (workspace permitting). |
| **2 topics** (multi-selection drag) | An **X-vs-Y plot**: the first topic supplies X, the second supplies Y (§4). |
| **3 numeric topics** | The pane **converts to a 3D plot**, axes in order — see [3D plots](plot-3d.md). The same conversion happens when a third numeric topic is dropped onto an existing two-curve numeric plot. |
| **More than 3** | A hint explains that auto-plot supports one to three topics; nothing is created. |

**Order matters, and it has two different sources:**

- A **multi-selection drag** (dragging one of several circle-selected topics)
  carries the whole selection in the topics' **recording/timeline order** —
  not the order the selection circles were clicked.
- **Sequential individual drops** (dropping topics one at a time) use **drop
  order**: the first dropped topic is the first curve/axis, and so on.

Additional rules:

- **Shift-drop** a numeric topic to start or extend a **3D plot** instead
  (on a globe pane, an existing 3D pane is extended first).
- **Non-plottable topics** — text, quaternion, relative-state, and matrix
  topics — are rejected with a hint; in a multi-selection they are skipped
  with a count. Use **Inspect topic** for their raw content (see the
  [trajectory guide](trajectory.md) for why these types are not scalar
  curves).
- **Raw topic tabs are read-only** and refuse drops.
- The workspace holds **at most four panes**; when all four exist, a drop
  converts the target pane instead of opening a new one.
- A **position topic** contributes three components: altitude (visible
  initially), latitude and longitude (added but hidden, so the usual first
  view is altitude). Enable them in the inspector or legend.

## 2. Multi-curve time plots

Dropping additional topics onto an existing 2D plot appends curves. Each
curve:

- is drawn as a line (`borderWidth 1.5`, slight `tension 0.1`) with data
  points at every loaded sample (radius 2.5, hover radius 5);
- takes its color from the topic's assigned color (editable per curve in the
  inspector; overrides persist in `mviz-props`);
- renders as a **step line** (`stepped: "before"`) when the topic is sparse /
  sample-on-change (`interp: "step"`) or constant;
- is labeled `part/topic (units)` — position components appear as
  `part/topic:alt (m)`, `:lat (deg)`, `:lon (deg)`.

Only scalar topics with all-numeric values become ordinary curves; position
topics contribute their component arrays. Note that plots work on the
**loaded browser samples**, which may be decimated for large topics — the raw
topic tab (**Inspect topic**) is the undecimated record.

## 3. Dual Y axes

When a newly added curve has a **different type or units** from the first
curve, it is assigned to the **right-hand axis** (internally `y1`, displayed
as **y2**). Curves with the same type and compatible units stay on the left
`y` axis. The right axis only appears while at least one curve uses it, and
its grid lines are kept off the chart area.

You can override the assignment at any time:

- **Right-click near a curve** in the plot → *Move to left axis (y)* / *Move
  to right axis (y2)*, or *Remove curve*. The lookup is a manual
  pixel-nearest search (within ~30 px vertically at the clicked time), not a
  Chart.js mode lookup.
- **Pane inspector** → each curve row has a *left y / right y2* selector, a
  color picker, and a ✕ remove button.

![2D multi-curve plot pane with altitude on the left Y axis and speed on the right Y axis, with the red current-time cursor and ringed current-data markers](../images/ui-plot2d-pane.png)

*Altitude (m, left axis) and speed (m/s, right `y2` axis) of the demo vehicle
plotted together, paused at T+480.2 s. The red vertical cursor and the ringed
current-data markers show the shared playback time (§5). Real capture from the
application.*

<a id="x-vs-y-plots"></a>
## 4. X-vs-Y plots

Select **exactly two** plottable topics (circle indicators on the topic rows)
and drag the selection onto a pane:

- The **first topic supplies the X values and the time grid**; the second
  supplies Y values **sampled at the X topic's timestamps**. For a
  multi-selection drag, "first" means **first in recording/timeline order**
  (§1) — not the order the circles were clicked.
- Every point keeps its original time `t`, so **clicking near a point seeks
  the master clock to that point's recorded time** (the nearest point in X is
  found across all datasets).
- The X axis is titled with the X topic, the Y axis with the Y topic; the
  curve label reads `Y vs X`; the curve takes the Y topic's color.
- There is **no time axis**: the current-time marker becomes a ring on the
  nearest point (§5), and event markers become rings on the nearest plotted
  point (§7).
- Right-clicking the curve offers *Close this X-vs-Y plot*.

![X-vs-Y plot of one topic against another, with the current-time marker ringed on the nearest point](../images/ui-plot2d-xy.png)

*An X-vs-Y plot: one topic's values against another's, sampled on the X
topic's time grid. Clicking near a point seeks to that point's recorded time.*

This is useful for phase plots, thrust-versus-speed, or
altitude-versus-range inspections. Period selection still applies: *filter*
mode drops out-of-period points (matched on each point's `t`).

<a id="cursor-current-time-and-period-selection"></a>
## 5. Cursor, current-time markers, and click-to-seek

A custom Chart.js plugin draws the shared-clock indicators after every render:

- **Time plots:** a red vertical line at the current master-clock time, plus a
  **current-data marker on every visible curve** — the sample nearest the
  current time, drawn as a filled dot in the curve color with a contrasting
  ring.
- **X-vs-Y plots:** no vertical line; instead each dataset gets a ringed marker
  on the point whose recorded time is nearest the current time.

Interaction on the plot canvas:

- **Click a time plot** → seek to the clicked time.
- **Click an X-vs-Y plot** → seek to the nearest point's recorded time.
- Hovering the plot uses Chart.js index-mode interaction (no intersect
  requirement), so the plot's own tooltips track the nearest samples across
  curves.

The plot redraws on clock ticks (throttled to changes > 0.05 s), so the cursor
and markers move smoothly during playback without rebuilding the pane.

## 6. Period selection: filter vs highlight

Rubber-band period selection happens **on the timeline**; the 2D plot responds
through the pane's **selection mode** (pane inspector → *Data & selection*):

| Mode | Result |
|---|---|
| **Filter to selection** (default) | Only data inside `[t0, t1]` is drawn, and in time plots the X axis itself is restricted to the selected bounds (unless fixed limits override it). |
| **Show all + highlight** | All data stays visible; the selected period is shaded (translucent accent fill with a dashed border), and the **segment name** is drawn when the selection came from a segment. Not applied in X-vs-Y mode. |

Selection changes re-filter and re-color the data **in place** (no pane
rebuild), and the right axis shows/hides itself as curves come and go.

## 7. Event overlays

Enable **events** in the pane inspector to draw recording events on the plot:

- **Time plots:** a thin vertical line at each event time in the event kind's
  color, with the event name stacked near the top (names cycle through four
  rows to reduce collisions). Events outside the visible area are skipped.
- **X-vs-Y plots:** a colored **ring on the plotted point nearest each event
  time**, per dataset.

Event shapes/colors come from the timeline's event-kind styling (right-click an
event marker or legend chip there to change them).

## 8. Axis limits, points, and step rendering

- **Limits:** the inspector provides *auto* or fixed min/max for **x**, **y**,
  and **y2** independently. Fixed values apply only when both min and max are
  set; in filter mode the X axis follows the selected period unless fixed.
- **Points:** the *points* checkbox toggles data-point markers on all curves.
  Enabling [color mapping](color-mapping.md) keeps points visible even when
  this toggle is off — each point is then colored by the driver value at its
  time, and a scalar bar can be shown in the plot's right margin.
- **Step rendering:** sparse/step or constant topics draw as step lines
  automatically (§2).

![2D plot with value-based point colors from a scalar driver and the scalar bar in the right margin](../images/ui-plot2d-color.png)

*Value-based colors on a 2D plot: points colored through the ParaView-style
transfer function, with the scalar bar in the reserved right margin. See
[Color mapping](color-mapping.md).*

## 9. The pane inspector

Click the **pane header** to open the plot's own settings in the right panel:

- the pane title (curve list, or `Y vs X` for X-vs-Y plots);
- one row per curve: **color picker**, **axis selector** (left y / right y2),
  **✕ remove**, and the full `part/topic:component` path;
- **points** toggle;
- **Export** buttons (§10);
- **Data & selection**: selection mode (§6) and events toggle (§7);
- **Color mapping (ParaView)** — see [Color mapping](color-mapping.md);
- **Axis limits** (§8).

![2D plot pane inspector showing curve rows with color, axis assignment, and removal, plus export, selection, events, color mapping, and limit sections](../images/ui-plot2d-props.png)

*The 2D plot pane's inspector: per-curve color/axis/remove rows and the shared
export, selection, events, color-mapping, and limit sections.*

## 10. Export

The inspector's Export row offers **PNG**, **JPG**, **CSV**, and **SVG**:

- **PNG/JPG** capture the current chart with light-theme colors composited on
  an opaque white background, even while the UI is dark.
- **CSV** exports the plotted rows; multi-curve time plots sample the other
  curves on the **first curve's time grid**, and X-vs-Y plots export
  `t, x, y` columns.
- **SVG** exports a **fixed 900×560 lightweight vector line/scatter chart**
  with a transparent background. It is **not WYSIWYG**: it uses a single
  Y scale (no dual axes) and omits the cursor and current-time markers, event
  overlays, selection shading, step rendering, ParaView point colors, and the
  scalar bar. For an exact vector copy of what you see, use the 3D plot's SVG
  export ([3D plots](plot-3d.md#10-export-csv-pngjpg-and-exact-current-view-svg)).

**Data fidelity:** CSV and the 2D SVG export the **loaded browser samples**,
which may be decimated for large topics. Only the raw topic tab's **TXT**
download (Inspect topic → Download .txt) is the complete, undecimated record.
PNG/JPG are raster captures of the current canvas; of the vector formats, only
SVG omits a background (PNG/JPG are always light-on-white).

See [Themes and exports](themes-exports.md) for the exact fidelity and
background rules.

## 11. Persistence

Curve list, axis assignments, hidden components, limits, selection mode,
events toggle, points toggle, and the color-mapping configuration are stored
in the pane's view-tab configuration: `mviz-tabs` (local storage) and
config-version-2 YAML via **File → Save view config**. Curve color overrides
persist separately in `mviz-props`. When a saved configuration is loaded and a
referenced topic no longer exists, the stale curve is dropped.

## 12. Troubleshooting

| Symptom | What to check |
|---|---|
| A drop does nothing / shows a hint | Count the **usable** topics: 1 → time plot, 2 → X-vs-Y, 3 numeric → 3D, more than 3 → not auto-plotted. Text/quaternion/relative-state/matrix topics are rejected. |
| X-vs-Y or 3D axes are in an unexpected order | Multi-selection drags use **recording/timeline order**, not circle-click order; sequential individual drops use drop order (§1). |
| Expected a new pane but the old one changed | With four panes open, drops convert the target pane; close a pane first. |
| Second curve ended up on the right axis | That is the dual-axis rule: different type or units than the first curve → right `y2`. Move it back via right-click or the inspector. |
| Right axis (y2) disappeared | It only displays while at least one curve is assigned to it. |
| Clicking the plot does not seek | Time plots seek to the clicked time; X-vs-Y plots seek to the nearest point's recorded time — click close to a point. |
| No red cursor / markers | The cursor follows the master clock; press Play or scrub the timeline. Markers are drawn per visible curve at the nearest sample. |
| Selected period seems ignored | Check the pane's selection mode: *filter* restricts data (and the X axis), *highlight* shades instead. Selection is made on the timeline, not on the plot canvas. |
| Latitude/longitude curves missing after dropping a position topic | They are added **hidden** by default; enable them in the legend or inspector. |
| Exported CSV/SVG has fewer points than expected | Exports use the loaded, possibly decimated browser samples; use the raw topic tab's TXT download for every recorded message. |
| Exported 2D SVG looks plainer than the screen | By design: it is a fixed 900×560 single-scale vector chart without cursor, events, selection, step, color-mapping, or scalar-bar geometry (§10). |
| Chart area says "Chart.js failed to load" | The Chart.js library did not load (vendored copy or pinned CDN fallback); check the network/console. |

---

← Previous: [Globe and cameras](globe-cameras.md) · [Wiki index](README.md) · Next: [3D plots](plot-3d.md) →
