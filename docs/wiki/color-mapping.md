# Color Mapping

[Documentation](../README.md) › [Wiki index](README.md) › Color mapping

This page is the task guide for **value-based colors** — the per-pane
**Color mapping (ParaView)** inspector that maps a scalar driver topic's
values to point colors on [2D plots](plot-2d.md), [3D plots](plot-3d.md), and
[globe](globe-cameras.md) track points. It covers presets and transfer-function
control points, RGB/HSV/Lab interpolation, linear/log mapping, range modes,
special values, discrete colors, and scalar bars. It is written for users
comparing scalar values across a recording.

The model follows the ParaView color-mapping reference: <https://docs.paraview.org/en/latest/ReferenceManual/colorMapping.html>.

## Contents

1. [What color mapping does](#1-what-color-mapping-does)
2. [Choosing a driver topic](#2-choosing-a-driver-topic)
3. [Presets](#3-presets)
4. [Transfer-function control points](#4-transfer-function-control-points)
5. [Interpolation spaces](#5-interpolation-spaces)
6. [Mapping: linear, log, invert, discrete colors](#6-mapping-linear-log-invert-discrete-colors)
7. [Range modes](#7-range-modes)
8. [Special values: below range, above range, NaN](#8-special-values-below-range-above-range-nan)
9. [Scalar bars](#9-scalar-bars)
10. [Where the colors appear](#10-where-the-colors-appear)
11. [Persistence](#11-persistence)
12. [Troubleshooting](#12-troubleshooting)

## 1. What color mapping does

Each pane (2D plot, 3D plot, globe) has its own optional `colorBy`
configuration. When enabled, a **driver** scalar topic is sampled at each
plotted point's time, and the value is mapped through a **transfer function**
(a sorted list of color control points) to a color:

```text
driver value at time t → normalize into [min, max] → transfer function → CSS color
```

The configuration lives in the pane inspector: click a **pane header**, then
scroll to **Color mapping (ParaView)**. A gradient preview strip redraws live
as you edit.

## 2. Choosing a driver topic

The **driver** dropdown lists every scalar topic that has at least one finite
numeric value, shown as `part/topic`. Choosing *— off —* removes color mapping
from the pane. A fresh configuration starts with the Rainbow preset, RGB
interpolation, linear mapping, range mode *clamp to data*, smooth colors, and
the scalar bar enabled.

The driver is independent of the plotted curves: you can color an
altitude-versus-time plot by, say, thrust or temperature.

## 3. Presets

Six ParaView-style presets are built in:

| Preset | Control points (fraction → color) |
|---|---|
| **Rainbow** (default) | 0.00 `#0000ff` · 0.25 `#00ffff` · 0.50 `#00ff00` · 0.75 `#ffff00` · 1.00 `#ff0000` |
| **Grayscale** | 0.00 `#000000` · 1.00 `#ffffff` |
| **Heat** | 0.00 `#000000` · 0.35 `#ff0000` · 0.70 `#ffff00` · 1.00 `#ffffff` |
| **Cool to Warm** | 0.00 `#3b4cc0` · 0.50 `#f7f7f7` · 1.00 `#b40426` |
| **Viridis** | 0.00 `#440154` · 0.25 `#3b528b` · 0.50 `#21918c` · 0.75 `#5ec962` · 1.00 `#fde725` |
| **Magma** | 0.00 `#000004` · 0.33 `#51127c` · 0.66 `#b73779` · 1.00 `#fcfdbf` |

Switching presets discards custom control points and resets inversion.

## 4. Transfer-function control points

Below the preview, the **Transfer function control points** list shows one row
per point: a **data value** field, a **color** picker, and a delete button.

- Control points are stored as normalized positions (0–1) plus a hex color;
  the data-value fields show the corresponding value in the current range
  (log-aware when log mapping is on).
- The **end points are pinned to the range bounds** — their value fields are
  disabled, because the ends define the range. Editing the range (or pressing
  **Rescale**) rescales the whole function, like ParaView's rescale buttons.
- **Interior points** can be moved (their fraction is clamped between their
  neighbors) and recolored, or deleted.
- **+ point** inserts a new control point in the **largest gap**, at the gap
  midpoint, with the color sampled from the current function.
- **Reset preset** discards custom points and reloads the preset.

Invalid stored points (bad fractions or colors) are filtered out on load; an
empty or single-point list falls back to a valid rainbow function.

## 5. Interpolation spaces

The **interpolate** selector chooses the color space used *between* control
points:

| Space | Behavior |
|---|---|
| **RGB** (default) | Per-channel linear interpolation in sRGB. |
| **HSV** | Interpolates hue along the **shortest hue path**, plus saturation and value. |
| **CIE Lab** | Interpolates in CIE Lab (via linearized sRGB, D65), giving perceptually smoother gradients. |

## 6. Mapping: linear, log, invert, discrete colors

- **Linear** (default): values map linearly between min and max.
- **Log scale**: maps `log10(value)` between `log10(min)` and `log10(max)`.
  Only **positive** values participate: non-positive values count as
  below-range, and the range itself is forced positive (falling back to the
  positive data range, then `[1, 10]`). Enabling log forces the range mode to
  *clamp to data*.
- **Invert**: reverses the transfer function (fraction `f` becomes `1 − f`).
- **Colors** (discrete steps): `0` leaves a smooth gradient; values of **2 or
  more** (up to 256) quantize the fraction into that many discrete colors.

## 7. Range modes

The **range** selector controls how `[min, max]` is determined:

| Mode | Behavior |
|---|---|
| **Clamp to data** (default) | The exact finite data range of the driver (log mode ignores non-positive values). |
| **Grow only** | The range can expand to cover new data but never shrinks; the current bounds are written back into the configuration. |
| **Never (manual)** | Uses your entered **min / max** (validated: max must be greater than min). |

**Rescale** restores *clamp to data* and clears manual bounds. Degenerate
ranges (min = max) are padded slightly so the function stays well-defined.
Without special-value colors (§8), out-of-range values simply clamp to the
end colors.

## 8. Special values: below range, above range, NaN

Three optional override colors handle values the transfer function cannot
represent:

| Special value | Trigger | Default color when enabled |
|---|---|---|
| **Below range** | Value < min (including non-positive values under log mapping) | `#3b4cc0` |
| **Above range** | Value > max | `#b40426` |
| **NaN** | Non-finite driver sample | `#808080` |

Each has a *use* checkbox and a color picker. When enabled, the swatches also
appear in the scalar bar (§9). Without an override, below/above values clamp
to the nearest end color and NaN falls back to gray.

## 9. Scalar bars

2D and 3D plots can show a **scalar bar** — a vertical gradient legend drawn
in a reserved right margin — toggled by **scalar bar on plot** (globe panes
have no scalar bar). It contains:

- the **driver name with units** as the title (`part/topic [units]`, wrapped
  to at most three short lines);
- the gradient itself (64 stripes sampled through the exact current transfer
  function, including log mapping, inversion, and discrete steps);
- **five range ticks** with monospace value labels (exponential notation for
  very large or very small magnitudes);
- **special-value swatches** ("below" / "above" / "NaN") for each enabled
  override color.

The bar is built from shared vector primitives, so it appears identically on
the 2D canvas, the 3D canvas, and in **SVG exports** (where it stays vector
geometry). Enabling color mapping also keeps data points visible even when the
plot's ordinary *points* toggle is off.

![2D plot with value-based point colors and the scalar bar in the reserved right margin](../images/ui-plot2d-color.png)

*The scalar bar on a 2D plot: driver name with units, the gradient through the
current transfer function, range ticks, and any enabled special-value
swatches — drawn in the pane's reserved right margin.*

## 10. Where the colors appear

| View | Behavior |
|---|---|
| **2D plots** | Every curve's data points are colored by the driver value at each point's time (X-vs-Y points use their recorded time). Line colors are unchanged. |
| **3D plots** | Each scatter point is colored by the driver value at its time; the trajectory line keeps its neutral color. |
| **Globe** | The sampled **track points** along each part's trajectory are recolored by the driver value at each point's recorded time (points fall back to the part color when the driver has no value then). Markers, tracks, and models are unchanged. |

![3D plot with points colored by the driver topic and its scalar bar](../images/ui-plot3d-color.png)

*The same driver on a 3D plot: each scatter point takes the transfer-function
color of the driver value at its time, with the scalar bar alongside.*

![Globe track points recolored by the driver topic's value at each point's time](../images/ui-globe-color.png)

*And on the globe: the sampled track points along each trajectory are
recolored by the driver value at each point's recorded time, while track lines
keep their part colors. Markers and models are hidden only in this documentation
close-up; normal globe rendering keeps them visible with their part colors.*

## 11. Persistence

The complete configuration — driver, preset, **custom control points**,
interpolation, log/invert/steps, range mode and manual bounds, special-value
colors, and scalar-bar toggle — is stored in the pane's view-tab
configuration: `mviz-tabs` (local storage) and config-version-2 YAML via
**File → Save view config** (this tab or all tabs). Unknown fields are ignored
on load for backward compatibility. If the driver topic no longer exists in
the recording, the color mapping is dropped when the configuration is loaded.

## 12. Troubleshooting

| Symptom | What to check |
|---|---|
| Driver dropdown is empty | Only scalar topics with at least one finite numeric value qualify; text/quaternion/matrix topics cannot drive colors. |
| Points did not change color | Pick a driver (the default is *— off —*); check that the driver has samples at the plotted times. |
| Colors look wrong after log scale | Log mapping uses positive values only; non-positive samples become below-range. Check the range mode and special-value colors. |
| Manual min/max rejected | Max must be greater than min; the field validates and refuses invalid input. |
| Range keeps changing as data reloads | *Clamp to data* follows the data exactly; use *grow only* or *never (manual)* for a stable range. |
| No scalar bar on the plot | The bar shows only when a driver is selected **and** *scalar bar on plot* is enabled; globe panes never show one. |
| Scalar bar missing from SVG | It is included when enabled — the SVG serializes the same vector primitives as the canvas. (The 2D plot's lightweight SVG export is the exception: it omits the scalar bar along with cursor/events/colors — see [2D plots](plot-2d.md#10-export).) |
| A colleague's config lost my custom points | Custom points travel in the view-tab/YAML configuration; share the config file, not just the recording. |
| Colors disappeared after loading a config | The driver topic may no longer exist in the recording; stale color mappings are dropped on load. |

---

← Previous: [3D plots](plot-3d.md) · [Wiki index](README.md) · Next: [Timeline and playback](timeline-playback.md) →
