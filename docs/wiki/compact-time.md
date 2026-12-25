# Compact Timeline & Time UX

[Docs home](../README.md) › [Wiki index](README.md) › **Compact timeline & time UX**

This guide covers the timeline's time-UX features: where the selection counter
and density control live, how crowded topic dots aggregate, the time-window
zoom gestures, the event-kind drag handle, and — most importantly —
**compact periods**. For the broader timeline tour (sticky rows, segments,
events, search, topic multi-selection, transport), see
[Timeline and playback](timeline-playback.md).

## Contents

1. [Overview](#1-overview)
2. [Selection counter in the bottom bar](#2-selection-counter-in-the-bottom-bar)
3. [Density control in the bottom bar](#3-density-control-in-the-bottom-bar)
4. [Crowded topic dots aggregate automatically](#4-crowded-topic-dots-aggregate-automatically)
5. [Ctrl+wheel / Ctrl+drag time-window zoom](#5-ctrlwheel--ctrldrag-time-window-zoom)
6. [Event-kind reorder via a dedicated drag handle](#6-event-kind-reorder-via-a-dedicated-drag-handle)
7. [Compact periods](#7-compact-periods)
8. [Controls at a glance](#8-controls-at-a-glance)
9. [Troubleshooting](#9-troubleshooting)

## 1. Overview

These features keep the bottom timeline readable when a recording has many
topics, and give you direct control over how much screen space the time axis
devotes to each period:

| Element | Where it lives | What it does |
|---|---|---|
| Selection counter | Bottom status bar, **left-most** | `X/Y selected` topic multi-selection count |
| Density pills | Bottom status bar, **right side** | Normal / Busy / Very busy dot stride |
| Crowded topic dots | Topic rows | Aggregate into a thicker, non-interactive bar; separate into clickable dots on zoom |
| Time-window zoom | Ctrl+wheel / Ctrl+drag over a lane | Bounded, fine-grained zoom response |
| Event-kind reorder | `⠿` handle on each event sublevel chip | Drag to reorder sublevels |
| Compact periods | Selected period on the time axis | Collapse a period to a fixed-width mapped span |

None of these change the underlying recording; they are view preferences and
interactions only.

## 2. Selection counter in the bottom bar

The **`X/Y selected`** counter — `X` topics in your multi-selection out of `Y`
total topics in the recording — lives at the **left-most position of the
bottom status bar**, beside the playback readouts. The TIME row's left column
is the **topic filter search bar**, and the counter stays visible even when
the timeline is in compact mode.

The Excel-style multi-selection itself is unchanged: click a topic's circle to
toggle it, Ctrl/Cmd+click to toggle while preserving the rest, Shift+click for
a range from the anchor.

## 3. Density control in the bottom bar

The **traffic density** control — which sets how many timeline data-point dots
are drawn — sits at the **right side of the bottom status bar** as three
pills:

| Pill | Value | Effect |
|---|---|---|
| **Normal** | 1 | Draw (nearly) every sample dot. |
| **Busy** | 5 | Draw roughly every 5th sample dot. |
| **Very busy** | 20 | Draw roughly every 20th sample dot. |

The choice is persisted as **`mviz-density`** in browser local storage, so it
survives reloads. It only changes how many dots are drawn — never the
underlying data — and it combines with the current window and lane width to
set the retained-sample stride ([§4](#4-crowded-topic-dots-aggregate-automatically)).

## 4. Crowded topic dots aggregate automatically

When a topic row has more data-point dots than fit legibly in the visible time
window, the dots **automatically aggregate into a single thicker,
non-interactive bar** for that stretch of the row, instead of drawing
overlapping dots.

![Timeline close-up with the time axis and playhead pill, segment and event rows with drag handles, and Earth topic rows whose crowded samples are drawn as solid orange aggregation bars](../images/ui-timeline.png)

*The timeline with the demo recording: crowded topic rows aggregate their
samples into solid bars (the orange runs on the Earth rows), each event kind
carries a `⠿` drag handle, and the playhead rides with its `T+…s` time pill.*

- The aggregated bar is **deliberately not interactive**: individual samples
  are no longer distinguishable there, so it is not a click or hover target.
- A retained sample becomes an individual **dot** only when it has enough
  horizontal room; retained samples closer than **8 px** merge into one bar.
- Dots represent the **loaded browser series** — the server-decimated samples
  (up to each topic's `max_points`) retained for the current window — not
  every raw message in the bag.
- A dot is a **click target, not a hover readout**: hovering it shows "Click
  to inspect this ROS message", and clicking fetches and opens the **exact
  full ROS message** at that sample's bag time in the single-message inspector
  (undecimated, with every nested field — see
  [Matrix and ROS inspection](data-inspection.md)). There are no per-dot value
  tooltips.
- The retained-sample stride is computed from samples **inside the current
  time window**, not from the whole recording. This is important: zooming in
  really does restore samples instead of keeping the old full-recording stride.
  The final visible sample is always retained so the right endpoint is not
  lost to stride rounding.
- **Zoom in** (Ctrl+wheel or Ctrl+drag over the time window) and the dots
  separate into individually clickable samples once there is enough horizontal
  room per sample.
- The density pills ([§3](#3-density-control-in-the-bottom-bar)) still apply on
  top of this: a sparser density setting can keep rows in bar form longer. DOM
  count is capped to roughly one retained sample per six lane pixels (with a
  floor of 20 dots per row).

![Timeline with a data dot selected and the single-message inspector showing one full raw ROS message](../images/ui-timeline-message.png)

*Clicking a timeline data dot opens the single-message inspector with the
exact ROS message at that sample's time — full text, copyable in whole or in
part.*

## 5. Ctrl+wheel / Ctrl+drag time-window zoom

Time-window zooming via **Ctrl/Cmd+wheel** (zoom around the cursor) and
**Ctrl/Cmd+drag** (zoom into the dragged region) uses a **bounded exponential
response**: a typical wheel notch (delta 100) changes the visible window by
about **1.10× out / 0.90× in**, without jumps. Ctrl+drag freezes the starting
view and lane geometry for the whole gesture and **commits exactly once** on
release, so the lane never rescales under the cursor mid-drag.

Plain wheel still scrubs the current time, plain drag still rubber-band
selects a period, and double-click focuses the selection (or resets to the
full range) — only the Ctrl-modified gestures zoom.

## 6. Event-kind reorder via a dedicated drag handle

Event sublevels (one per event `kind`) are reordered by dragging the
**dedicated `⠿` grip** on each sublevel's legend chip — a generous target
separate from the chip's click actions.

- **Drag the grip** to reorder sublevels vertically.
- **Click actions are preserved**: right-clicking the chip or a marker still
  opens the shape and color choices, and clicking a marker still seeks; the
  grip is purely for reordering (it does not open the shape/color menu).
- The order is persisted as **`mviz-evorder`** and per-kind styles as
  **`mviz-evstyle`** in browser local storage.

## 7. Compact periods

**Compact periods** let you collapse a selected time period into a small,
fixed-width span on the time axis, and restore it later — useful when one
short, interesting interval (e.g. staging) would otherwise be squeezed next to
long coasting arcs. This is a real piecewise time↔pixel mapping, not a
cosmetic tray: segments, events, topic lifetimes/dots, the selection, the
playhead, and mouse seeking all use the same transform.

![Timeline with compact period markers on the time axis and the compact menu open on a selected period](../images/ui-timeline-compact.png)

*Compact markers on the time axis with their menu: a selected period collapses
to a fixed-width span while its time bounds are preserved; the menu offers
Compact to 40 px / Expand period / Remove compact, and right-clicking the
period toggles compact ↔ expanded directly.*

### The gestures, exactly

1. **Select a period** on the timeline (plain drag across a lane, or click a
   segment) so it becomes the current selection (`timeSel`).
2. **Left-click the selected period** (a second click inside the selection,
   its axis handle, or a compact marker). A small menu opens:
   - **"Compact to 40 px"** — collapses the period to the requested 40 px
     width while preserving its time bounds.
   - **"Expand period"** — appears for an existing compact record and expands
     it without deleting the record (right-click also toggles).
   - **"Remove compact"** — deletes the record entirely. This is different
     from expanding: after removal, right-clicking the period starts a new
     compact record.
3. **Right-click the period** (or its handle/marker) to **toggle** directly
   between compact and expanded without opening the menu. Expanding retains
   the record with `collapsed: false`, so right-clicking again recompresses
   the same period.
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
another user loading the configuration sees the same compacted periods. See
[Tabs, layouts, and preferences](tabs-layouts-preferences.md) for the full
view-config format.

### Mapping and width rules

- Ordinary gaps share the lane width remaining after compact spans; each
  compact span maps its internal time linearly across its own pixel width.
- Requested widths default to **40 px** and are clamped to **8–200 px** per
  record. Overlapping/touching records are clamped, sorted, and merged
  deterministically (the maximum requested width wins).
- Requested compact widths are capped at 60% of the lane so ordinary time keeps
  at least 40%. Very narrow lanes or many records can therefore scale a 40 px
  request down proportionally. If compact records cover the *entire* recording,
  they use the whole lane because there is no ordinary time to preserve.
- Axis labels inside compact zones are suppressed and remaining labels are
  pixel-spaced; the compact marker's tooltip retains the exact time bounds.
- Compacting changes display geometry only; selection bounds and linked data
  filtering are unchanged. Opening a compact marker's menu does not create a
  new `timeSel` or alter the playback clock bounds.
- The map cache key includes the lane width, visible time window, and active
  tab's compact-record signature, so switching tabs or reloading cannot reuse
  stale playhead/lifetime geometry.
- **Playback continues through compact spans** — compacting never touches the
  clock or the playhead. What is suppressed is automatic visible-window
  **auto-recentering**: while the current or candidate window contains active
  compact geometry, the window stays pinned, and no delayed catch-up jump
  fires after the playhead leaves that frozen window across compact spans.
  Ordinary regions still center, and explicit seeks (timeline click,
  Start/End, skip buttons) may recenter intentionally.

## 8. Controls at a glance

| Control / gesture | Location | Action | Persisted as |
|---|---|---|---|
| `X/Y selected` counter | Bottom bar, left-most | Shows multi-selection size | — (derived from selection) |
| Density pills (Normal/Busy/Very busy) | Bottom bar, right side | Dot stride for topic rows | `mviz-density` |
| Ctrl+wheel over a lane | Timeline | Bounded zoom around cursor | — |
| Ctrl+drag over a lane | Timeline | Zoom into dragged region (commits once on release) | — |
| Event-kind `⠿` drag handle | Event sublevel chip | Reorder sublevels | `mviz-evorder` |
| Right-click event chip/marker | Timeline | Shape/color actions | `mviz-evstyle` |
| Click a timeline data dot | Topic row | Inspect that exact ROS message | — |
| Left-click selected period | Timeline | Compact menu (Compact to 40 px / Expand period / Remove compact) | view-tab/YAML config |
| Right-click period | Timeline | Toggle compact ↔ expanded | view-tab/YAML config |

## 9. Troubleshooting

| Symptom | What to check |
|---|---|
| Can't find the `X/Y selected` counter | It is at the **bottom status bar's left-most** position, beside the playback readouts. |
| Density pills missing from the sidebar | They live at the **bottom bar's right side** and persist as `mviz-density`. |
| A dense topic row shows a solid bar, not dots | Crowded runs aggregate into a non-interactive bar; **zoom in** until individual dots separate, then **click a dot** to inspect that exact ROS message. |
| Zoom feels too slow / too fast | Ctrl+wheel uses a bounded exponential response (about 1.10× out / 0.90× in for a typical delta of 100); Ctrl+drag commits once from the frozen starting view. |
| Dragging an event chip doesn't reorder | Grab the dedicated **`⠿` grip** on the chip, not the shape/name area (which keeps its click actions). |
| Left-clicking a period doesn't show the compact menu | Make sure the period is **currently selected** first (drag-select it or click its segment), then left-click the selected span. |
| Playhead drifted out of the visible window near a compact period | Expected: tick-driven auto-recentering is suppressed while compact geometry intersects the window (no catch-up jump), but **playback continues**. Click the timeline or use a transport button to recenter intentionally. |
| A colleague doesn't see my compacted periods | Compact state travels in the **view-tab/YAML configuration**; make sure you shared/saved the config (File → Save view config) and that they loaded it. |
| Compacted period looks wider/narrower than 40 px | Widths are clamped to 8–200 px and scale down on narrow lanes or when the 60% compact-width cap is reached; full-view compact records use the whole lane. The stored time bounds are authoritative. |

For the general timeline reference (segments, events, parts/topics rows,
playback), see [Timeline and playback](timeline-playback.md); for symptom-based
fixes across the whole application, see [Troubleshooting](troubleshooting.md).

---

[← Earth-view TF frame graph](tf-tree.md) · [Wiki index](README.md) · [Next: Timeline and playback (task page) →](timeline-playback.md)
