# Compact Timeline & Time UX

This guide covers the timeline usability batch: where the selection counter
and density control now live, how crowded topic dots aggregate, the gentler
zoom gestures, the event-kind drag handle, and — most importantly — the new
**compact periods** feature. For the broader timeline tour, see the
[User Guide](../user-guide.md#6-timeline-and-timebar).

> **Verification status:** verified in headless Firefox through WebDriver BiDi
> (`browse`) against the running app. Real mouse drag/click/right-click gestures
> opened the compact menu, produced a 40 px span, expanded and recompressed it,
> and survived a full page reload. YAML import/export and malformed-YAML
> rejection were also exercised. The pure map/round-trip suites run in CI. A
> full demo window produced 54 crowd bars and 25 isolated dots; a five-second
> zoom restored separate hoverable samples.

## Contents

1. [Overview](#1-overview)
2. [Selection counter moves to the bottom bar](#2-selection-counter-moves-to-the-bottom-bar)
3. [Density control moves to the bottom-right](#3-density-control-moves-to-the-bottom-right)
4. [Crowded topic dots aggregate automatically](#4-crowded-topic-dots-aggregate-automatically)
5. [Gentler Ctrl+wheel / Ctrl+drag zoom](#5-gentler-ctrlwheel--ctrldrag-zoom)
6. [Event-kind reorder via a dedicated drag handle](#6-event-kind-reorder-via-a-dedicated-drag-handle)
7. [Compact periods](#7-compact-periods)
8. [Controls at a glance](#8-controls-at-a-glance)
9. [Troubleshooting](#9-troubleshooting)

## 1. Overview

The batch makes the bottom timeline calmer and more readable when a recording
has many topics, and gives you direct control over how much screen space the
time axis devotes to each period:

| Change | Before | Now |
|---|---|---|
| Selection counter | `X/Y selected` inside the TIME row | Bottom status bar, **left-most** position |
| Density control | Sidebar pills | **Bottom bar, right side**, Normal / Busy / Very busy |
| Crowded topic dots | Fixed stride thinning | Automatic aggregation into a thicker bar; per-dot values on zoom |
| Time-window zoom | Ctrl+wheel / Ctrl+drag (aggressive) | **Gentler** zoom response |
| Event-kind reorder | Small grip target | **Dedicated, generous drag handle** |
| Long/short periods | Always full width | **Compact periods** — collapse a selected period to a fixed-width mapped span |

None of these change the underlying recording; they are view preferences and
interactions only.

## 2. Selection counter moves to the bottom bar

The **`X/Y selected`** counter — `X` topics in your multi-selection out of `Y`
total topics in the recording — now lives at the **left-most position of the
bottom status bar**, next to the playback readouts, instead of inside the TIME
row. This frees the TIME row's left side for the topic filter and keeps the
counter visible even when the timeline is in compact mode.

The Excel-style multi-selection itself is unchanged: click a topic's circle to
toggle it, Ctrl/Cmd+click to toggle while preserving the rest, Shift+click for
a range from the anchor.

## 3. Density control moves to the bottom-right

The **traffic density** control — which sets how many timeline data-point dots
are drawn — now sits at the **right side of the bottom status bar** as three
pills:

| Pill | Value | Effect |
|---|---|---|
| **Normal** | 1 | Draw (nearly) every sample dot. |
| **Busy** | 5 | Draw roughly every 5th sample dot. |
| **Very busy** | 20 | Draw roughly every 20th sample dot. |

The choice is persisted as **`mviz-density`** in browser local storage, so it
survives reloads. It only changes how many dots are drawn — never the
underlying data. The same control also determines the maximum retained-sample
stride together with the current window and lane width.

## 4. Crowded topic dots aggregate automatically

When a topic row has more data-point dots than fit legibly in the visible time
window, the dots **automatically aggregate into a single thicker,
non-interactive bar** for that stretch of the row, instead of drawing
overlapping dots.

- The aggregated bar is **not interactive**: hovering it does not show
  per-dot tooltips, because individual dots are no longer distinguishable.
- The retained-sample stride is computed from samples **inside the current
  time window**, not from the whole recording. This is important: zooming in
  really does restore samples instead of keeping the old full-recording stride.
- **Zoom in** (Ctrl+wheel or Ctrl+drag over the time window) and the dots
  separate; **per-dot values return** (hover a dot for its time and value) once
  there is enough horizontal room per sample. The final visible sample is
  always retained so the right endpoint is not lost to stride rounding.
- The density pills ([§3](#3-density-control-moves-to-the-bottom-right)) still
  apply on top of this: a sparser density setting can keep rows in bar form
  longer. DOM count is capped to roughly one retained sample per six lane
  pixels; adjacent retained samples closer than 8 px become a thicker bar.

## 5. Gentler Ctrl+wheel / Ctrl+drag zoom

Time-window zooming via **Ctrl/Cmd+wheel** (zoom around the cursor) and
**Ctrl/Cmd+drag** (zoom into the dragged region) now uses a **gentler
response**: each wheel notch or drag changes the visible window by a smaller
factor than before, making fine-grained zooming easier to control. Plain wheel
still scrubs the current time, and plain drag still rubber-band selects a
period — only the Ctrl-modified zoom gestures are affected.

## 6. Event-kind reorder via a dedicated drag handle

Event sublevels (one per event `kind`) can be reordered by dragging a
**dedicated, generous drag handle** on each sublevel's legend chip — a larger,
easier-to-grab target than the previous small grip.

- **Drag the handle** to reorder sublevels vertically.
- **Click actions are preserved**: clicking the chip/marker still opens the
  shape and color choices (right-click) and seeks (click on a marker); the
  handle is purely for reordering.
- The order is persisted as **`mviz-evorder`** (and styles as `mviz-evstyle`),
  exactly as before — only the grab target changed.

## 7. Compact periods

**Compact periods** let you collapse a selected time period into a small,
fixed-width span on the time axis, and restore it later — useful when one
short, interesting interval (e.g. staging) would otherwise be squeezed next to
long coasting arcs. This is a real piecewise time↔pixel mapping, not a
cosmetic tray: segments, events, topic lifetimes/dots, the selection, the
playhead, and mouse seeking all use the same transform.

### The gestures, exactly

1. **Select a period** on the timeline (plain drag across a lane, or click a
   segment) so it becomes the current selection (`timeSel`).
2. **Left-click the selected period** (including its axis handle or a compact
   marker). A small menu opens:
   - **"Compact to 40 px"** — collapses the period to the requested 40 px
     width while preserving its time bounds.
   - **"Expand period"** — appears for an existing compact record and expands
     it without deleting the record.
   - **"Remove compact"** — deletes the record entirely. This is different
     from expanding: after removal, right-clicking the period starts a new
     compact record.
3. **Right-click the period** to **toggle** directly between compact and
   expanded without opening the menu. Expanding retains the record with
   `collapsed: false`, so right-clicking again recompresses the same period.
4. **Clicking a compacted period again** opens the menu with expand/remove
   actions. Clicking outside the current selection keeps the normal
   click-to-seek behavior.

In short:

| Gesture | Result |
|---|---|
| Left-click a selected, expanded period | Menu: **Compact to 40 px** |
| Left-click a compacted period | Menu: **Expand period** / **Remove compact** |
| Right-click a period | Toggle compact ↔ expanded, retaining the record |
| Compacted period on the axis | Normally 40 px wide; time bounds unchanged |

### What persists

Each active view tab stores `compactPeriods` entries with
`{id, name, t0, t1, width, collapsed}`. They are saved in `mviz-tabs` and in
config-version-2 YAML via **File → Save view config**; **File → Open view
config…** accepts that YAML (or JSON) and hydrates the same records. Thus
another user loading the configuration sees the same compacted periods.

### Mapping and width rules

- Ordinary gaps share the lane width remaining after compact spans; each
  compact span maps its internal time linearly across its own pixel width.
- Overlapping/touching records are clamped, sorted, and merged deterministically.
- Requested compact widths are capped at 60% of the lane so ordinary time keeps
  at least 40%. Very narrow lanes or many records can therefore scale a 40 px
  request down proportionally. If compact records cover the *entire* recording,
  they use the whole lane because there is no ordinary time to preserve.
- Axis labels inside compact zones are suppressed and remaining labels are
  pixel-spaced; the marker tooltip retains exact bounds. Hover values on topic
  dots still use the underlying sample time.
- Compacting changes display geometry only; selection bounds and linked data
  filtering are unchanged. Opening a compact marker's menu does not create a
  new `timeSel` or alter the playback clock bounds.
- The map cache key includes the lane width, visible time window, and active
  tab's compact-record signature, so switching tabs or reloading cannot reuse
  stale playhead/lifetime geometry.
- During playback, auto-centering yields when the current or candidate window
  contains compact geometry. It also refuses a delayed catch-up jump after the
  playhead leaves that frozen window across compact spans. Ordinary regions
  still center, and explicit seeks may recenter intentionally.

## 8. Controls at a glance

| Control / gesture | Location | Action | Persisted as |
|---|---|---|---|
| `X/Y selected` counter | Bottom bar, left-most | Shows multi-selection size | — (derived from selection) |
| Density pills (Normal/Busy/Very busy) | Bottom bar, right side | Dot stride for topic rows | `mviz-density` |
| Ctrl+wheel over a lane | Timeline | Gentler zoom around cursor | — |
| Ctrl+drag over a lane | Timeline | Gentler zoom into dragged region | — |
| Event-kind drag handle | Event sublevel chip | Reorder sublevels | `mviz-evorder` |
| Right-click event chip/marker | Timeline | Shape/color actions (unchanged) | `mviz-evstyle` |
| Left-click selected period | Timeline | Compact menu (Compact to 40 px / Remove compact) | view-tab/YAML config |
| Right-click period | Timeline | Toggle compact ↔ expanded | view-tab/YAML config |

## 9. Troubleshooting

| Symptom | What to check |
|---|---|
| Can't find the `X/Y selected` counter | It moved to the **bottom status bar's left-most** position, beside the playback readouts. |
| Density pills missing from the sidebar | They moved to the **bottom bar's right side** and persist as `mviz-density`. |
| Hovering a dense topic row shows no per-dot values | The dots have aggregated into a non-interactive bar; **zoom in** until individual dots separate. |
| Zoom feels too slow / too fast | Ctrl+wheel uses a bounded exponential response (about 1.10× out / 0.90× in for a typical delta of 100); Ctrl+drag commits once from the frozen starting view. |
| Dragging an event chip doesn't reorder | Grab the **dedicated drag handle** on the chip, not the shape/name area (which keeps its click actions). |
| Left-clicking a period doesn't show the compact menu | Make sure the period is **currently selected** first (drag-select it or click its segment), then left-click the selected span. |
| A colleague doesn't see my compacted periods | Compact state travels in the **view-tab/YAML configuration**; make sure you shared/saved the config (File → Save view config) and that they loaded it. |
| Compacted period looks wider/narrower than 40 px | Widths scale down on narrow lanes or when the 60% compact-width cap is reached; full-view compact records use the whole lane. The stored time bounds are authoritative. |

For the general timeline reference (segments, events, parts/topics rows,
playback), see the [User Guide](../user-guide.md#6-timeline-and-timebar).
