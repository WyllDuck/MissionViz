# Data Inspection

[User Guide](../user-guide.md) › [Wiki index](README.md) › Data inspection

This guide covers the right-hand **settings/inspector panel** and the levels
of data inspection MissionViz offers: the **topic inspector** (metadata, value
at the cursor, matrix tables), the **raw topic tab** (every message,
undecimated), and **single-message inspection** (exactly one timeline sample,
copyable as plain text) — plus the fidelity differences between raw bag text
and the loaded browser series. For the workspace the panel edits, see
[Workspace & selection](workspace-selection.md).

## Contents

1. [The inspector is a single-target dispatcher](#the-inspector-is-a-single-target-dispatcher)
2. [The topic inspector](#the-topic-inspector)
3. [Matrix tables](#matrix-tables)
4. [Raw topic tabs: every message, undecimated](#raw-topic-tabs-every-message-undecimated)
5. [Exactly-one-message inspection and copy](#exactly-one-message-inspection-and-copy)
6. [Download and export fidelity](#download-and-export-fidelity)
7. [Troubleshooting](#troubleshooting)

## The inspector is a single-target dispatcher

The right panel shows **exactly one target at a time**. Clicking something in
the app sets `state.inspector` to one of seven kinds, and the dispatcher
(`settings.js renderProperties()`) delegates to the module that owns that
target's UI:

| Inspector target | How to select it | What you can edit/see |
|---|---|---|
| **General** | **Settings → General settings** (also un-minimizes the panel) | Theme (System/Light/Dark), base map, terrain, graticule, TF tree, buildings, HUD topic picker, recording summary, pinned topics |
| **View tab** | Click a view tab | Tab name and color; layout persists in `mviz-tabs` / YAML |
| **Time** | Click the TIME row | Compact mode and the visible time window |
| **Part** | Click a part name in the timeline | Color, globe visibility, trace, metadata |
| **Topic** | Click a topic row | Color, units, pin state, type/lifetime/value info, matrix table, **Inspect topic** |
| **ROS message** | Click one timeline **data dot** | The complete selected message as read-only, copyable plain text (see [Exactly-one-message inspection and copy](#exactly-one-message-inspection-and-copy)) |
| **Pane** | Click a pane header | The plot tool's own props: curves/axes, limits, events, selection mode, color mapping, camera, raw-text actions, export |

Two consequences of the single-target model are worth knowing:

- **Selecting a different target clears the message selection.** Choosing any
  inspector kind other than *message* drops the selected ROS message.
- The **General** sections are visible only when *general* is the target;
  **Settings → General settings** is the way back.

## The topic inspector

Clicking a topic row (not its selection circle) opens the topic inspector:

- **Identity:** `part/topic` key, full ROS path, ROS type, display kind, and
  dtype (e.g. `float`, `int`, `float ×3 (lat,lon,alt)`, `float ×4 (w,x,y,z)`,
  `float ×3 ECEF + float ×3 velocity` for ephemerides, `float ×N×M` for
  matrices).
- **Coverage:** point count, first/last sample times, and the declared
  lifetime `[T+t_start, T+t_end]`.
- **Value at cursor:** the topic's value at the current master-clock time —
  or, for matrix topics, the **matrix table** (see [Matrix tables](#matrix-tables)).
- **Actions and overrides:** **Inspect topic** button (see
  [Raw topic tabs](#raw-topic-tabs-every-message-undecimated)), color picker,
  units field, and a **pinned** checkbox. Color/unit overrides persist as
  `mviz-props` and never modify the `.bag` file.

The same information is available without opening the panel: right-click a
topic row for a context menu with the info lines (type, dtype, units, points,
first/last emission, lifetime, value at the cursor) plus **Pin topic**,
**Inspect topic (full ROS text)**, **Plot in new pane**, and **Copy topic
path**.

## Matrix tables

![A matrix topic's labeled table in the topic inspector: units in the corner cell, row and column labels, and the dimensions footer](../images/ui-matrix-table.png)

*Figure 1 — a matrix topic's labeled table in the topic inspector, evaluated
at the current playback time.*

Matrix-valued constants use the standard ROS **`std_msgs/Float64MultiArray`**
message with optional row/column labels. Selecting a matrix topic shows a
**labeled HTML table at the current playback time** instead of a scalar value:

- The **corner cell** shows the units; the header row and header column show
  the recorded **column/row labels** (falling back to `col N` / `row N`).
- A footer line states the dimensions, e.g. `3 × 3 · row-major
  Float64MultiArray`; values are formatted to at most six decimals.
- **Constant/step matrices hold their latest sample**; time-varying matrices
  select whole samples during decimation so values and labels stay aligned.
- Matrix topics are deliberately **excluded from ordinary scalar and 3D
  plots** — use the table or the raw tab instead.

The demo's examples are **`/mviz/vehicle/aero/Cd`** and
**`/mviz/vehicle/aero/Cm`**, labeled 3×3 body-frame coefficient tables (rows
and columns `x`/`y`/`z`). Both retain `frame="body"` in the catalog even though
`Float64MultiArray` has no ROS header. If no sample exists at the cursor time,
the panel says so ("No matrix sample at this time").

## Raw topic tabs: every message, undecimated

![A raw topic tab showing every undecimated ROS message as plain text, with Refresh and Download .txt actions](../images/ui-raw-topic.png)

*Figure 2 — a raw topic tab: the topic's complete message text with **Refresh**
and **Download .txt** actions in the pane header area.*

**Inspect topic** — from the topic inspector button or the topic row's
right-click menu — opens a dedicated **view tab named after the topic**
containing one raw pane:

- **Content:** every recorded message on the topic, **without plot
  decimation**, formatted as deterministic rostopic-echo-like plain text —
  including nested fields and matrix layout metadata. Each message carries
  `# topic`, `# ros_type`, `# t`, and `# bag_timestamp_ns` header comments.
  The data comes from `GET /api/topic-text/<path>`, which is deliberately
  separate from the decimated series the plots use.
- **Actions:** **Refresh** re-fetches the text (use it after an in-place bag
  reload); **Download .txt** saves the complete text as
  `<part>_<topic>-ros-messages.txt`.
- **No duplicates:** if a raw tab for the same topic already exists,
  MissionViz switches to it instead of creating another.
- **Read-only:** raw tabs do not accept topic drops, and stale asynchronous
  responses are discarded after a rebuild or newer refresh.
- **Persistence:** view configs (`mviz-tabs` and YAML) store only the topic
  identity `{partId, topicName}` — never the potentially large fetched text —
  so the tab can be reopened after a reload. Raw tabs whose topics disappeared
  in a reload are removed.

The demo's **`/mviz/electronics_bay/status`** topic makes the fidelity difference
easy to see: it contains **six** String messages, but its `max_points=4` loads
only four timeline samples. The raw tab still shows all six. Zooming separates
the four loaded samples into clickable dots (crowded samples may first appear as
a bar); clicking one fetches that exact complete message from the bag.

## Exactly-one-message inspection and copy

![Exactly one ROS message selected: the highlighted timeline data dot and the read-only full-message text in the inspector with Copy full message and Open full topic actions](../images/ui-timeline-message.png)

*Figure 3 — single-message inspection: the selected timeline dot (highlighted)
and the complete message as read-only, copyable plain text in the inspector.*

For one individual sample, click its **data dot in the timeline** (see the
[timeline figure](recordings-watch.md#what-a-recording-is) for where the
dots live) rather than the topic row:

- **Dots are loaded browser samples, not every raw message.** Each dot is one
  retained sample of the topic's loaded series — the server decimates long
  topics to a per-topic cap (`max_points`, default 2000) — so some raw
  messages have no dot. For *every* raw message, use the
  [raw topic tab](#raw-topic-tabs-every-message-undecimated).
- **Exactly one message is selected at a time.** Clicking a dot inspects
  exactly that one ROS message; clicking another dot replaces the selection
  and moves the highlight (`.message-sel`) — multiple messages cannot be
  selected simultaneously. Selecting a different inspector target clears the
  message selection.
- The panel then shows the **complete message** — fetched from
  `GET /api/topic-message/<path>?t=<s>` (404 if no message matches that
  exact timestamp) — in a **read-only plain-text area**, with the sample time
  and ROS type above it.
- **Copy full message** copies the entire sample to the clipboard. If the
  browser denies clipboard permission, the text is selected instead and the
  button reads "Selected — press Ctrl/Cmd+C".
- **Partial copy:** select any portion of the text and use the browser's
  normal copy shortcut to copy just that part.
- **Open full topic** jumps to the undecimated raw tab for the same topic.
- **No value-hover tooltip on dots.** A dot's tooltip reads "Click to inspect
  this ROS message"; per-sample values are seen in the topic inspector's
  *value at cursor*, the context menu's info lines, pins, or the HUD — not by
  hovering dots.
- **Crowd bars are noninteractive.** When dots aggregate into a thick bar on
  a dense row, zoom in (Ctrl+wheel/Ctrl+drag) until individual **clickable
  dots** separate — zoom restores click targets, not hover values. See the
  [compact timeline guide](compact-time.md#4-crowded-topic-dots-aggregate-automatically).
- **After a bag reload**, the selected message survives only if the same
  topic **and** its exact sample time are still present in the **reloaded
  browser series** — which may be decimated differently than before.
  Otherwise the selection is dropped (and the inspector returns to General)
  so no stale message stays on screen.

## Download and export fidelity

Not every output contains the same data — know which representation you are
looking at:

| Output | Data source | Fidelity |
|---|---|---|
| **Raw topic tab / Download .txt** | Straight from the bag (`/api/topic-text`) | **Undecimated** — every raw message, nested fields included |
| **Single-message text** | Straight from the bag (`/api/topic-message`) | The complete raw message at the exact bag timestamp |
| **Timeline dots, plots, CSV export, 2D SVG export** | The loaded browser series | **Potentially decimated** — server-capped to `max_points` (default 2000) per topic |
| **PNG / JPG pane export** | The current pane rendering | Light-theme colors composited onto an **opaque white** background (JPEG has no alpha; PNG is deliberately opaque white too) |
| **2D SVG export** | The loaded browser series | **Transparent** background (no background rect); a **fixed 900×560 lightweight single-scale** vector chart — **not WYSIWYG**: no dual axes, time cursor, events, selection shading, step rendering, ParaView colors, or scalar bar |
| **3D SVG export** | The retained 3D scene | **Transparent** background; serializes the **exact current view** (cube, grids, ticks, labels, trajectory, points, events, current-time ring, scalar bar) as vector geometry |
| **File → Download recording (.bag)** | The active bag file | The recording itself — see [Open and download](recordings-watch.md#open-and-download) |

## Troubleshooting

| Symptom | What to check |
|---|---|
| Clicking a dot seeks instead of inspecting | Click precisely on the dot; dots stop the timeline's seek/rubber-band gestures, but crowd bars are not interactive — zoom in first. |
| Some raw messages have no dot | Dots are the loaded, decimated browser samples (`max_points`, default 2000); use the raw tab for every message. |
| The message panel says the topic no longer exists | The active recording changed (upload/reload); re-select a dot on a current topic. |
| A selected message vanished after reload | Its exact sample time is no longer present in the reloaded (possibly re-decimated) browser series; click a current dot to select again. |
| Copy full message does not copy | Clipboard permission was denied; the text is selected for you — press Ctrl/Cmd+C. |
| A raw tab is gone after reload | Its topic vanished from the new recording; raw tabs are removed with their topics. |
| A matrix topic will not plot | Matrix topics are excluded from scalar and 3D plots by design; read the table or the raw tab. |
| The 2D SVG looks nothing like the pane | It is a fixed 900×560 lightweight single-scale chart, not a WYSIWYG capture; use PNG/JPG for a faithful image or 3D SVG for an exact 3D view. |
| The inspector shows something unexpected | It shows exactly one target — click the row/header/tab you actually want; choosing a new target clears any selected message. |

---

[← Previous: Timeline & playback](timeline-playback.md) · [Wiki index](README.md) · [Next: Tabs, layouts & preferences →](tabs-layouts-preferences.md)
