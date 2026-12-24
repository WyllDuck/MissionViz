# Timeline, Transport & Message Selection

[User Guide](../user-guide.md) › [Wiki index](README.md) › Timeline & playback

This guide is the deep reference for the bottom timeline and everything that
drives time in MissionViz: the row anatomy, every mouse/keyboard gesture, the
top transport bar, the playback clock, topic multi-selection, single-message
inspection, compact mode, and compact periods. For the compact-period mapping
math, width caps, and zoom/density behavior in full detail, see the dedicated
[compact time and timeline UX guide](compact-time.md).

## Contents

1. [Timeline anatomy](#1-timeline-anatomy)
2. [Time-window gestures](#2-time-window-gestures)
3. [The transport bar](#3-the-transport-bar)
4. [Playback clock behavior](#4-playback-clock-behavior)
5. [The bottom status bar](#5-the-bottom-status-bar)
6. [Topic multi-selection](#6-topic-multi-selection)
7. [Single-message selection](#7-single-message-selection)
8. [Compact mode](#8-compact-mode)
9. [Compact periods](#9-compact-periods)
10. [Topic filter search](#10-topic-filter-search)
11. [Segments and events](#11-segments-and-events)
12. [Persisted timeline state](#12-persisted-timeline-state)
13. [Troubleshooting](#13-troubleshooting)

<a id="sticky-rows-segments-and-events"></a>
## 1. Timeline anatomy

The timeline (`#timeline`, implemented in `app/static/js/timebar.js`) is both
the time controller and the parts/topics browser. From top to bottom:

![MissionViz timeline with segments, events, and topic rows](../images/ui-timeline.png)

*The TIME row holds the topic filter; the `X/Y selected` counter sits at the
bottom bar's left and the density pills at its right. Below are overlapping
segment lanes, event sublevels with shapes/colors, the red playhead with its
`T+…s` pill, and part/topic rows with lifetime lines and data-point dots (or
automatic crowd bars).*

| Row | Sticky? | Contents |
|---|---|---|
| **TIME** | yes | Time axis with pixel-aware `T+…s` labels; left column = ▾/▸ compact chip + **filter topics…** search box (no "TIME" text, no counter) |
| **segments** | yes | Named mission phases; overlapping segments are packed into stacked lanes |
| **events** | yes | One sublevel per event `kind`, each with its own shape and color |
| **part rows** | no | Contract chevron, show-on-globe checkbox, color swatch, part name; contracted parts show a density summary of active topics |
| **topic rows** | no | Selection circle, type icon, name, right-aligned italic units; lifetime line + data-point dots or crowd bars |

The **playhead** is a red vertical line that rides above all rows and stays
glued to the timeline's visible viewport while the row list scrolls. It carries
a **`T+…s` time pill** that is clamped inside the lane at both ends.

<a id="parts-and-topics"></a>
### Parts and topic rows

**Part rows** provide:

- a **contract/expand chevron** (▾/▸) that collapses the part's topic rows;
  contracted parts show a **density summary** — a shaded band per time zone
  indicating how many of the part's topics are active (hover for exact
  counts); contracted state persists as `mviz-collapsed`;
- a **show-on-globe checkbox**;
- a **color swatch and the part name** — click the name to select/follow the
  part (Shift-click additional parts to follow their average position) and to
  open the part inspector;
- **hover cross-highlighting**: hovering the row highlights the part's globe
  track;
- a **right-click menu**: info, Select part, Zoom to part, Hide/Show on globe,
  Hide/Show trace on globe.

**Topic rows** provide:

- a **selection circle** (left-most), a **type icon**, the topic **name**, and
  right-aligned italic **units**; constant topics get a gray zebra treatment
  and a **`const` tag**;
- a **lifetime line** spanning the topic's `[t_start, t_end]` plus
  **data-point dots** — one dot per retained browser sample (the loaded,
  possibly decimated series, not every raw message) — or automatic
  **crowd bars** when dots would overlap;
- **drag the row label** onto a pane to plot (dragging one of several selected
  topics carries the whole selection — see §6);
- a **right-click menu**: info, Pin/Unpin topic, **Inspect topic (full ROS
  text)**, Plot in new pane, Copy topic path;
- **click the row** to select only that topic and open the topic inspector;
  **click a dot** to inspect that one message (see §7).

<a id="time-window-and-playback-controls"></a>
## 2. Time-window gestures

All gestures work over the timeline lanes (the right-hand time axis area):

| Gesture | Action |
|---|---|
| Wheel/trackpad over a lane | Scrub the current time (seeks by a fraction of the scroll delta) |
| Wheel over the left label column | Scroll the parts/topics list natively (the timeline never hijacks this) |
| Ctrl/Cmd + wheel | Zoom the visible time window around the cursor — gentler bounded response (about 1.10× out / 0.90× in for a typical delta of 100) |
| Ctrl/Cmd + drag | Zoom into the dragged time region; the starting view is frozen for the whole gesture and committed once on release |
| Plain drag across a lane | Rubber-band select a period (`state.timeSel`) |
| Plain click outside a selection | Seek to that time and clear the period selection |
| Left-click inside a selected period | Open the Compact / Expand / Remove menu without clearing the selection or seeking |
| Right-click a selected period, segment, or compact marker | Toggle compact ↔ expanded, retaining the record |
| Double-click inside a selection | Focus/zoom the time window to the selected period (and clear the selection) |
| Double-click elsewhere | Reset the time window to the full recording |

The visible window can also be typed exactly: click the **TIME row** to open
the Time inspector, which shows the compact checkbox and editable window
bounds, or use the selection start/end inputs in the bottom bar (see §5).

## 3. The transport bar

The transport lives in the **top bar**, in this exact order:

**Start → Previous → Play/Pause → Next → End → Loop**, followed by the **Rate**
and **Mode** selectors.

![Top transport bar with Start, Previous, Play/Pause, Next, End, and Loop buttons followed by the Rate and Mode selectors](../images/ui-transport.png)

*The top transport: Start, Previous, Play/Pause, Next, End, Loop, then the
Rate and Mode selectors.*

| Control | Behavior |
|---|---|
| **Start** (⏮ bar) | Jump to the selected period's start, or T+0 when no period is selected |
| **Previous** (⏮) | Jump to the previous event time or segment boundary; disabled when none is earlier (tooltip shows the target `T+…s`) |
| **Play/Pause** | Start or pause the synchronized master clock |
| **Next** (⏭) | Jump to the next event time or segment boundary; disabled when none is later |
| **End** (⏭ bar) | Jump to the selected period's end, or the recording end when no period is selected |
| **Loop** | Toggle Loop ↔ Once; stays pressed (`aria-pressed`) while looping. The Mode selector also offers **Backwards** |
| **Rate** | 1×, 10×, 20× (default), 60×, 100×, 200×, 240×, 600×. Changing rate never jumps an interior playhead time |
| **Mode** | Loop / Once / Backwards. Persisted as `mviz-mode`. Switching modes only re-normalizes the playhead when it sits outside the valid bounds (e.g. Backwards from an endpoint starts at the period end) |

**Space** toggles Play/Pause everywhere except while focus is inside an input,
textarea, select, button, link, or editable content — focused controls keep
their native keyboard behavior. Modified Space (Ctrl/Alt/Cmd) and key repeats
are ignored.

Skip markers for Previous/Next are the union of **all event times** and **all
segment start/end boundaries** in the recording.

## 4. Playback clock behavior

- **One master clock drives all views.** Seeking or playing updates the globe,
  plots, timeline playhead, pinned values, HUD, and camera followers together.
  Without a WebGL globe, a lightweight fallback clock keeps playback and the
  timeline fully functional.
- **Bounds follow the selection.** When a period is selected, the clock's
  start/stop times are the period bounds and playback loops (or clamps, in
  Once mode) inside it. Seeks are clamped to the selection as well.
- **Auto-centering.** While playing or seeking in ordinary (non-compact)
  regions, the visible time window auto-centers on the playhead, clamped at
  T+0 and T+end, throttled to one recentering per 250 ms of wall-clock time.
  Centering never fires mid-gesture (during a rubber-band or zoom drag).
  **Compact periods never freeze playback** — the clock and playhead keep
  running across compact spans; only the *automatic recentering of the
  visible window* is suppressed while active compact geometry intersects the
  current or candidate window, and no delayed catch-up jump occurs after the
  playhead leaves that window. Explicit seeks may still recenter
  intentionally. See [compact-time.md §7](compact-time.md#7-compact-periods).
- **Pause survives rebuilds.** The intended play/pause state is captured
  before pane teardown and restored afterwards, so pausing survives settings
  changes, pane splits, tab switches, and in-place bag reloads.
- **Loop modes.** Loop wraps at the bounds; Once clamps at the end; Backwards
  runs the clock multiplier negative from the current position.

## 5. The bottom status bar

The 28 px bottom bar keeps playback readouts on the left and recording
controls on the right:

| Element | Position | Contents |
|---|---|---|
| `X/Y selected` counter | **left-most** | Topics in the multi-selection out of all topics in the recording |
| Playback status | left | `Playing`/`Paused` · `T+ … s` · current rate · mode (`Loop`/`Once`/`Back`), plus `win T+…–…s` when zoomed and `sel T+…–…s` when a period is selected |
| Selection bounds inputs | right cluster | Editable `t0`–`t1` fields for the selected period (visible only while a selection exists) |
| Density pills | right | **Normal** (stride 1) / **Busy** (5) / **Very busy** (20) — timeline dot stride, persisted as `mviz-density` |
| Theme button | right | Sun/moon toggle — see [themes-exports.md](themes-exports.md#2-changing-the-theme) |
| Bag pill | right | **Bag current** / **Bag changed** / **Bag error** / **Reloading**; ellipsizes on narrow screens and collapses to a status dot below 800 px. Click it for the full message or to trigger a reload |
| ⟳ reload button | right | Re-reads the .bag from disk and swaps data **in place** (panes, plots, selections survive). The arrow becomes a **square** while pressed or busy; a badge appears when the bag changed on disk and auto-refresh is off |
| **Auto** checkbox | right | Automatically reload on bag-change events (`mviz-autorefresh`) |

<a id="excel-style-topic-multi-selection"></a>
## 6. Topic multi-selection

Topic rows support Excel-style multi-selection, tracked as a set of
`part|topic` keys with an anchor:

![Timeline topic rows with several topics selected via their circle indicators and the X/Y selected counter in the bottom status bar](../images/ui-timeline-selection.png)

*Excel-style topic multi-selection: circle indicators mark selected rows and
the `X/Y selected` counter sits at the bottom bar's left. Globe markers,
labels, and track sample dots are hidden in this UI-focused capture so coincident
demo parts do not obscure the timeline; track polylines remain.*

| Action | Selection behavior |
|---|---|
| Click the **circle** at the left of a topic row | Toggle that topic in/out of the multi-selection |
| Click the topic **row** | Select only that topic and make it the anchor |
| Ctrl/Cmd + click | Toggle the topic while preserving the rest of the selection |
| Shift + click | Select the range from the anchor to the clicked topic |

The **`X/Y selected`** counter (bottom bar, left-most) shows the selection
size. Dragging one of several selected topics carries the **whole selection**
(`application/x-mviz-topics` drag payload) — in **recording/timeline order**,
not circle-click order. Dropping the selection on a pane auto-plots it:

| Usable selected topics | Result |
|---|---|
| 1 | Ordinary topic-versus-time plot |
| 2 | X-vs-Y plot (first topic in recording order = X, second = Y) |
| 3 numeric scalar topics | 3D plot; axes in **recording/timeline order** (green/blue/red) |
| More than 3 | A hint explains that automatic plotting supports one to three topics |

Sequential **individual** drops onto a plot instead follow **drop order**
(e.g. the third numeric topic dropped onto a two-curve plot becomes the red
third axis). Non-plottable selected topics (text, quaternion, relative-state,
matrix) are skipped with an explanatory hint. This multi-selection is separate
from the single-message selection in §7. The same drop rules are summarized in
[Workspace & selection](workspace-selection.md#selecting-topics-and-drag-and-drop-plotting).

## 7. Single-message selection

Every timeline **data-point dot** is one retained browser sample of the
topic's loaded (possibly decimated) series — not necessarily every raw
recorded message. Dot tooltips invite inspection; there is no value-hover
tooltip.

![Timeline with one data dot selected and the Settings panel showing that complete ROS message as read-only plain text](../images/ui-timeline-message.png)

*Single-message selection: clicking one data dot shows exactly that ROS
message as copyable plain text in the Settings panel.*

- **Click a dot** to inspect exactly that one complete message (fetched from
  the server by topic and sample time). Exactly **one** message is selected
  globally at a time; clicking another dot replaces the selection and moves
  the highlight. A dot click never seeks the playhead, starts a rubber-band
  selection, or resets the zoom.
- The **Settings panel** then shows the complete message as read-only plain
  text (fetched undecimated from the server), with the sample time and ROS
  type in the header.
- **Copy full message** copies the entire sample to the clipboard. If browser
  clipboard permission is denied, the text is selected instead so you can
  press Ctrl/Cmd+C. You can also select any portion of the text and copy just
  that part with the browser's normal shortcut.
- **Open full topic** opens the undecimated raw topic tab (every recorded
  message as rostopic-echo-like text) — see
  [tabs-layouts-preferences.md](tabs-layouts-preferences.md#5-pane-types) and
  the full inspection workflow in
  [Data inspection](data-inspection.md#exactly-one-message-inspection-and-copy).
- Selecting a different inspector target (a part, topic row, tab, pane, …)
  **clears** the message selection.
- After an in-place bag reload, the selected message survives **only** if the
  same topic and the exact same sample time still exist in the new recording;
  otherwise the selection is dropped.

Crowded dots aggregate into non-interactive **crowd bars** — no click, no
tooltip (see [compact-time.md §4](compact-time.md#4-crowded-topic-dots-aggregate-automatically));
zoom in until individual dots separate again to click a specific message.

<a id="compact-timeline-mode"></a>
## 8. Compact mode

**Compact mode** collapses the timeline to its sticky rows. Toggle it with any
of:

- the **▾/▸ chip** in the TIME row's left column,
- a click on the left label strip of the **segments** or **events** row,
- **View → Compact timeline**,
- the **compact** checkbox in the Time inspector (click the TIME row).

Compact mode hides all part/topic rows, keeps time/segments/events visible,
collapses event sublevels to the **top four** when more than four kinds exist,
and frees the timeline's grid row so the viewports grow. It is persisted as
`mviz-compact`. This is distinct from **compact periods** (§9), which collapse
individual time spans rather than the whole row list.

## 9. Compact periods

**Compact periods** collapse a selected time period into a fixed-width span
(default **40 px**) while preserving its time bounds — useful when one short,
interesting interval would otherwise be squeezed next to long coasting arcs.
Every row, the playhead, and mouse seeking share one piecewise time↔pixel map,
so geometry stays consistent everywhere.

![Timeline with a compacted period shown as a narrow fixed-width span between ordinary time regions](../images/ui-timeline-compact.png)

*A compacted period collapsed to its fixed-width span; the surrounding
ordinary time keeps the rest of the lane.*

The gestures in brief:

| Gesture | Result |
|---|---|
| Left-click a **selected**, expanded period (or its axis handle) | Menu: **Compact to 40 px** |
| Left-click a compacted period's marker | Menu: **Expand period** / **Remove compact** |
| Right-click a period, segment, or compact marker | Toggle compact ↔ expanded, retaining the record |

Records persist **per view tab** (`{id, name, t0, t1, width, collapsed}`) in
`mviz-tabs` and in config-version-2 YAML via **File → Save view config**.
Requested widths are capped so ordinary time keeps at least 40 % of the lane;
axis labels inside compact zones are suppressed. Opening a compact marker's
menu never creates a playback selection or changes the clock bounds.

> **Deep dive:** the full mapping rules, width-cap math, persistence format,
> zoom interaction, and auto-centering yield behavior are documented in the
> **[compact time and timeline UX guide](compact-time.md#7-compact-periods)**.

<a id="search-filter"></a>
## 10. Topic filter search

The left column of the TIME row contains only the **filter topics…** search
box. The filter matches part ID, part label, topic name, and full topic path;
multiple whitespace-separated words must **all** match. Filtering is live
(without rebuilding rows) and persisted as `mviz-search`. The selection
counter remains visible separately in the bottom bar.

## 11. Segments and events

**Segments** are named intervals and may overlap; overlapping ones are packed
into stacked lanes. Click a segment to select its period (the name is shown as
the highlight label on plots); click the already-selected segment again for
the compact-period menu; double-click to zoom the time window to it;
right-click to toggle its compact state.

**Events** are grouped into one sublevel per event `kind`:

![Event sublevels with different marker shapes and colors plus their legend chips in the timeline label column](../images/ui-event-styles.png)

*Event sublevels: one row per event kind, each with its own shape and color,
reorderable via the dedicated drag handle. Globe markers, labels, and track sample dots are hidden
in this UI-focused capture so coincident demo parts do not obscure the event UI;
track polylines remain.*

- Click an event **marker or name** to seek to it.
- **Right-click** a marker or its legend chip to choose among the eight shapes
  (circle, square, triangle, diamond, star, cross, pentagon, hexagon) and a
  color; styles persist as `mviz-evstyle`.
- **Drag the dedicated ⠿ handle** on a sublevel's chip to reorder sublevels;
  the order persists as `mviz-evorder`.
- Overlapping event names fade; hovering reveals the full name.
- When collapsed (manually via the events ▾ chip, or in compact timeline
  mode) and more than four kinds exist, only the **top four** sublevels show.

## 12. Persisted timeline state

| Key | Contents |
|---|---|
| `mviz-compact` | Compact timeline mode on/off |
| `mviz-density` | Dot stride: 1 / 5 / 20 |
| `mviz-search` | Topic filter query |
| `mviz-collapsed` | Contracted part IDs |
| `mviz-evorder`, `mviz-evstyle` | Event sublevel order; per-kind shape/color |
| `mviz-mode` | Loop / Once / Backwards |
| `mviz-tabs` | Per-tab compact periods (with the rest of the tab layout — see [tabs-layouts-preferences.md](tabs-layouts-preferences.md#7-exact-persistence)) |

The playback **rate is not persisted** — it resets to 20× on a fresh page
load; the mode is.

## 13. Troubleshooting

| Symptom | What to check |
|---|---|
| Space doesn't toggle playback | Focus is inside an input/select/button/link/editable element — Space keeps its native behavior there. Click a neutral area first. |
| Previous/Next is disabled | There is no earlier/later event time or segment boundary relative to the current time. |
| Playback seems to stall near a compacted period | Playback never freezes — the clock and playhead keep running. Only the *automatic visible-window recentering* is suppressed around active compact geometry (with no delayed catch-up jump); explicit seeks still recenter. See [compact-time.md §7](compact-time.md#7-compact-periods). |
| Can't click a data dot | Dense runs aggregate into non-interactive crowd bars — zoom in (Ctrl+wheel) until clickable dots separate again. |
| Left-clicking a period shows no compact menu | The period must be **currently selected** first (drag-select it or click its segment), then left-click the selected span. |
| Message selection vanished after a reload | It survives only while the same topic and exact sample time still exist in the reloaded bag. |
| Timeline rows won't scroll with the wheel | Wheel over the label column scrolls the list; wheel over the lanes scrubs time — that is intentional. |

For more symptoms (globe, plots, tabs, exports, reloading), see the
[troubleshooting guide](troubleshooting.md).

---

[← Previous: Color mapping](color-mapping.md) · [Wiki index](README.md) · [Next: Data inspection →](data-inspection.md)
