# 3D Plots

[Documentation](../README.md) › [Wiki index](README.md) › 3D plots

This page is the task guide for the **3D plot pane** (`Plot3DTool`): building a
plot from three ordered numeric topics, axis validation, the matplotlib-style
cube with labels/units/ticks, mouse interaction, event and selection behavior,
and the exact-current-view SVG export. It is written for phase-space
reviewers. Value-based point colors and the scalar bar are covered in
[Color mapping](color-mapping.md); ordinary time plots in
[2D plots](plot-2d.md).

## Contents

1. [What the renderer is](#1-what-the-renderer-is)
2. [Building a 3D plot](#2-building-a-3d-plot)
3. [Axis validation](#3-axis-validation)
4. [The matplotlib-style cube](#4-the-matplotlib-style-cube)
5. [Labels, units, ticks, and legend](#5-labels-units-ticks-and-legend)
6. [Interaction](#6-interaction)
7. [Current-time ring, events, and selection](#7-current-time-ring-events-and-selection)
8. [Axis limits](#8-axis-limits)
9. [Color mapping and the scalar bar](#9-color-mapping-and-the-scalar-bar)
10. [Export: CSV, PNG/JPG, and exact-current-view SVG](#10-export-csv-pngjpg-and-exact-current-view-svg)
11. [Persistence](#11-persistence)
12. [Troubleshooting](#12-troubleshooting)

## 1. What the renderer is

The 3D plot is a **custom 2D-canvas renderer with a retained 3D scene**. It
does not need WebGL and does not use Matplotlib — the matplotlib resemblance
is in the *look* (a cube around the data with boundary axes), not the
dependency. The scene is built once per draw as a list of renderer-independent
primitives; the same list feeds the on-screen canvas **and** the SVG export,
which is why the exported vector file matches the current view exactly (§10).

<a id="building-a-3d-plot"></a>
## 2. Building a 3D plot

Three ways in:

1. **Drop three numeric topics** (single or multi-selection). By default the
   third numeric topic converts the pane to a 3D plot — including dropping a
   third numeric topic onto an existing two-curve 2D plot.
2. **Shift-drop** numeric topics to start or extend a 3D plot (on a globe
   pane, an existing 3D pane is extended first).
3. **View → New 3D plot pane (drop 3 numeric topics in order)**, then drop
   topics onto the empty pane. The pane shows a hint telling you how many more
   topics it needs.

**Order determines the axes:**

| Order | Axis | Color |
|---|---|---|
| First topic | Axis 1 / X | Green `#32d74b` |
| Second topic | Axis 2 / Y | Blue `#448aff` |
| Third topic | Axis 3 / Z | Red `#ff5252` |

The order has two sources, as with [2D plots](plot-2d.md#1-canonical-drop-rules):

- A **multi-selection drag** carries the topics in their **recording/timeline
  order** — not the order the selection circles were clicked.
- **Sequential individual drops** (including Shift-drops) use **drop order**.

A pane holds **at most three axes** (a fourth drop shows a hint suggesting
right-click removal), duplicate topics are ignored, and the workspace holds at
most four panes. The pane title reads `3D plot (n/3 axes)`.

Points are sampled on the **first axis topic's time grid**; the other axes are
sampled at those same times. Samples where any axis is missing or non-finite
are skipped. A line connects the points in time order, and scatter points are
painted far-to-near for correct depth ordering. Like all plots, this works on
the **loaded browser samples**, which may be decimated.

## 3. Axis validation

A 3D axis must be a **numeric, non-binary scalar topic**:

- type `scalar`, with at least one sample and **all values finite numbers**;
- **not binary/bool-like** — topics whose distinct values are a subset of
  `{0, 1}` are rejected.

Text, quaternion, relative-state, matrix, and unknown topics are rejected
earlier in the drop chain with an explanatory hint. A step signal (for
example `0 / 2.2e6`) **is** allowed, because its values are numeric and not
merely 0/1. Rejections never destroy an existing plot; they show a hint such
as *"3D axis rejected — needs a numeric, non-binary scalar topic"*.

<a id="reading-and-interacting-with-the-plot"></a>
## 4. The matplotlib-style cube

The renderer draws a cube **around** the data, not axes through its center:

- Data limits get a **5 % margin** per axis (Matplotlib's default behavior),
  keeping trajectories off the cube walls; fixed limits (§8) bypass this.
- The **three back panes** (the far face of each opposite pair) are shaded and
  carry **grid lines** at the tick values of their two varying directions.
- All **twelve cube edges** are drawn; the **three emphasized boundary axes**
  (one per data axis, in the axis colors) are chosen on the **projected outer
  hull** of the cube — near/lower edges for X and Y, near outer vertical edges
  for Z, similar to Matplotlib's `mplot3d` box — so they stay on the outside
  of the box as the camera moves.
- Projection is a simple rotate-then-perspective camera (focal length 3.2)
  fitted to the pane; the same camera math projects canvas and SVG geometry.

## 5. Labels, units, ticks, and legend

- **Axis titles** sit just outside their boundary edge and include the
  **topic name and units** (including unit overrides), e.g.
  `speed [m/s]`. Title text shrinks or flips anchor instead of overflowing
  the pane.
- **Ticks** use "nice" steps (1/2/2.5/5/10 × a power of ten, ~5 per axis).
  Every tick mark is drawn, but **labels thin out on nearly edge-on axes**
  (one label per ~36 px of spacing) to avoid collisions. Large or tiny values
  switch to exponential notation.
- A compact **legend in the top-left corner** keeps the full
  `part/topic [units]` paths (numbered `1·`, `2·`, `3·` in the axis colors),
  so concise cube titles never lose information.

![3D plot pane with green, blue, and red cube-boundary axes, axis labels with units, tick labels, the trajectory, and the current-time ring](../images/ui-plot3d-pane.png)

*Three numeric topics of the demo vehicle as green/blue/red axes in drop order
(`alt`, `speed`, `stage2/thrust`), with the matplotlib-style cube, tick labels,
and the red current-time ring at T+480.2 s. Real capture from the application.*

## 6. Interaction

| Gesture | Action |
|---|---|
| **Drag** (left button) | Rotate the view (pointer capture keeps the drag inside the canvas; pitch is clamped to ±1.45 rad). |
| **Mouse wheel** | Zoom (×1.1 per notch up, ×0.9 down; scale clamped to 0.35–4). |
| **Double-click** | Reset to the default view (rx −0.55, ry 0.65, scale 1). |
| **Right-click** | Menu: remove one axis (listed by name), **Reset 3D view**, or **Clear all axes**. |

The view redraws on resize (ResizeObserver) and on clock ticks (throttled to
changes > 0.05 s), so the current-time ring tracks playback.

## 7. Current-time ring, events, and selection

- **Current-time ring:** the point nearest the master-clock time gets a red
  ring plus a center dot.
- **Events** (inspector *events* toggle): the point nearest each event time
  gets a colored ring in the event kind's color, with the **event name** drawn
  beside it.
- **Selection modes** (inspector *Data & selection*): **filter** removes
  out-of-period points entirely; **highlight** keeps all points and **dims**
  those outside the selected period (and shows the segment name at the
  bottom-left when the selection came from a segment).

## 8. Axis limits

The inspector provides **automatic or fixed min/max per axis** (color-coded
rows, one per axis, with the full `part/topic [units]` label and a ✕ remove
button in the axes list above them). Fixed limits require both bounds with
max > min (validated in the input); automatic limits use the data range plus
the 5 % margin (§4).

![3D plot pane inspector showing the axes list in drop order and the per-axis limit controls](../images/ui-plot3d-props.png)

*The 3D plot pane's inspector: the axes list in order with remove buttons, the
shared export/selection/events/color-mapping sections, and the per-axis limit
controls.*

## 9. Color mapping and the scalar bar

Enabling a color driver (see [Color mapping](color-mapping.md)) colors each
point by the driver topic's value **at that point's time**. When the scalar
bar is enabled, it is drawn in a reserved right margin (the plot's camera and
labels shrink to make room), using the same vector primitives as the 2D plot
and the SVG export. Points stay visible even when ordinary point display is
off.

![3D plot with points colored by a scalar driver and the scalar bar in the right margin](../images/ui-plot3d-color.png)

*Value-based colors on a 3D plot: scatter points colored through the transfer
function, with the scalar bar in the reserved right margin.*

## 10. Export: CSV, PNG/JPG, and exact-current-view SVG

The inspector's Export row offers **PNG**, **JPG**, **CSV**, and **SVG**:

- **CSV** exports `t` plus one column per axis (`axis1:part/topic`, …) for the
  currently plotted points.
- **PNG/JPG** capture the canvas with light-theme colors on an opaque white
  background, even while the UI is dark.
- **SVG** is the distinctive one: MissionViz forces light-theme colors,
  **synchronously rebuilds the retained scene**, and serializes the **exact
  current camera view** — cube, back panes, grids, boundary axes, ticks,
  labels, legend, trajectory, points, event rings, the current-time ring, and
  the scalar bar — as **absolute vector geometry**. Every vertex already
  includes the current rotation, perspective divide, and zoom; the file
  contains **no raster image and no substitute 2D transform**. The background
  is transparent (no background rectangle), and your theme is restored in the
  same JavaScript turn, so the export never changes your saved preference.
  Unlike the [2D plot's SVG](plot-2d.md#10-export), this export **is**
  WYSIWYG — it is the same retained scene the canvas draws.

**Data fidelity:** CSV exports the **loaded browser samples**, which may be
decimated for large topics; the raw topic tab's **TXT** download (Inspect
topic → Download .txt) is the complete, undecimated record. PNG/JPG are
raster captures composited on white; only SVG omits a background.

See [Themes and exports](themes-exports.md) for the shared fidelity rules.

## 11. Persistence

Axes (in order), per-axis limits, selection mode, events toggle, and the
color-mapping configuration are stored in the pane's view-tab configuration:
`mviz-tabs` (local storage) and config-version-2 YAML via **File → Save view
config**. When a saved configuration is loaded and a referenced topic no
longer exists, the stale axis is dropped.

## 12. Troubleshooting

| Symptom | What to check |
|---|---|
| Drop was rejected with a hint | The axis must be a numeric scalar topic, all finite, and not binary `{0,1}`. Text/quaternion/relative-state/matrix topics cannot be axes. |
| Pane did not convert to 3D on the third topic | Conversion needs three **numeric** topics; a non-numeric third topic is added as a 2D curve or rejected instead. Use Shift-drop or View → New 3D plot pane. |
| Axes are in an unexpected order | Multi-selection drags use **recording/timeline order**, not circle-click order; sequential drops use drop order (§2). |
| "3D plot already has 3 axes" | Right-click the view → *Remove axis …* first; a pane holds at most three. |
| "no data points in the current time selection" | The period filter removed everything, or the axes have no overlapping finite samples; widen the selection or check the topics. |
| Axis labels overlap or vanish | Labels thin automatically on edge-on axes; rotate slightly or widen the pane. Titles shrink rather than overflow. |
| SVG looks different from the screen | It should not: the export rebuilds the same retained scene with the same camera. If colors differ, note that exports always use light-theme geometry on a transparent background. |
| Exported CSV has fewer points than expected | CSV uses the loaded, possibly decimated browser samples; use the raw topic tab's TXT download for every recorded message. |
| Points are all one color | No color driver is selected; see [Color mapping](color-mapping.md). |

---

← Previous: [2D plots](plot-2d.md) · [Wiki index](README.md) · Next: [Color mapping](color-mapping.md) →
