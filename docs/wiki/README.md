# MissionViz Wiki

Welcome to the MissionViz wiki — task-focused guides that complement the main
project documentation. Each page here zooms in on one feature area and explains
it from a user's perspective: what it does, where the controls live, how the
data flows, and what to check when something looks wrong.

## Wiki index

| Page | What it covers |
|---|---|
| [Trajectory messages (schema 2.0-bag)](trajectory.md) | The absolute `missionviz_msgs/EphemerisSample` and relative `missionviz_msgs/RelativeState` messages: fields, units, frames, quaternion order, wire format, and producer/consumer examples. |
| [Earth-view TF tree](tf-tree.md) | The RViz-style TF overlay on the Cesium globe: RGB frame axes, glowing parent-child links, the `RelativeState` graph, link hiding at separation events, and troubleshooting. |
| [Compact timeline & time UX](compact-time.md) | The timeline usability batch: bottom-bar selection counter, density control, dot aggregation, gentler zoom, event-kind drag handles, and compact periods. |

## Core project documentation

These guides live one level up, in [`docs/`](../user-guide.md), and remain the
authoritative references:

| Document | Purpose |
|---|---|
| [User Guide](../user-guide.md) | End-to-end tour of the MissionViz webapp: globe, plots, timeline, inspector, export, and preferences. |
| [Developer Guide](../developer-guide.md) | Architecture, HTTP API, binary wire protocol, frontend modules, testing, and CI. |
| [Schema 2.0-bag](../schema-v2-bag.md) | Normative recording-format reference for `EphemerisSample` and `RelativeState` (fields, columns, envelopes). |
| [Schema 1.0-bag (legacy)](../schema-v1-bag.md) | Legacy topic and envelope reference; still fully supported. |

## New additions

The current MissionViz batch adds three tightly related capabilities. They share
one idea: **absolute ephemerides anchor every object on the globe, and relative
state messages describe how objects are attached to each other locally.**

### 1. Schema 2.0-bag trajectory messages — [trajectory.md](trajectory.md)

Recordings can now carry two new message types alongside all legacy topics:

- **`missionviz_msgs/EphemerisSample`** — one absolute, time-tagged state sample
  (position/velocity/acceleration in ICRF, ECEF, or TEME; UTC, TAI, or GPS time
  tagging). This is the globe's source of truth for where an object is.
- **`missionviz_msgs/RelativeState`** — one local Cartesian state sample
  anchored to a reference object's absolute ephemeris (RIC or body frame,
  relative position/velocity/orientation/angular velocity, optional 6×6
  covariance). This is the robotics/TF layer: it locates a child frame relative
  to its parent without replacing the parent's absolute track.

The [trajectory guide](trajectory.md) explains every field and unit, the
`[w,x,y,z]` browser versus `[x,y,z,w]` ROS quaternion order, the binary +
`string_columns` wire format, decimation alignment, wire versioning/ETags, and
includes copy-paste producer and consumer examples. For the normative format
reference, see [schema-v2-bag.md](../schema-v2-bag.md).

### 2. Earth-view TF tree — [tf-tree.md](tf-tree.md)

The Cesium globe can now draw an RViz-style coordinate-frame overlay:

- **RGB axes** (X red, Y green, Z blue) with arrowheads and labels at every
  frame origin, plus the frame name.
- **Bright green parent-child links** (a solid core with a soft glow) drawn
  from active `RelativeState` edges.
- A **graph built from `reference_id`/`target_id`** in the messages — not from
  the static `Part.parent` metadata — so TF-only frames such as the demo's
  `electronics_bay` are reconstructed through their parent even with no
  absolute topic of their own.
- **Link hiding at separation events** (`frame_edges_killed` payloads): links
  disappear at staging, fairing separation, and SECO while the recorded
  relative measurements remain valid for pose reconstruction.
- Master switch, axis length, and link width persisted in browser storage, with
  a per-pane **Frames** chip as a secondary filter.

The [TF tree guide](tf-tree.md) walks through the controls, the graph
semantics, interpolation and lifetime behavior, the ATC camera's use of the
same graph, and a troubleshooting checklist.

### 3. Compact timeline & time UX — [compact-time.md](compact-time.md)

The bottom timeline received a usability batch:

- The **selected-topic X/Y counter** moves to the bottom status bar (left-most).
- The **traffic-density control** moves to the bottom bar's right side with
  Normal / Busy / Very busy pills (persisted as `mviz-density`).
- **Crowded topic dots** automatically aggregate into a thicker, non-interactive
  bar; per-dot values return when you zoom in.
- **Gentler Ctrl+wheel / Ctrl+drag** time-window zoom.
- **Easier event-kind reordering** via a dedicated, generous drag handle, while
  click actions (color/shape) and the persisted `mviz-evorder` order are
  preserved.
- **Compact periods**: collapse a selected time period to a fixed-width mapped
  span (and expand/remove it) directly from the timeline, with the compact state
  persisted in the view-tab / YAML visualization configuration.

The [compact timeline guide](compact-time.md) documents each change, the exact
compact-period gestures, and what persists where.

### 4. Matrix constants, raw ROS inspection & theme/export — [User Guide §7.4](../user-guide.md#74-matrix-constants-and-raw-ros-inspection)

The latest inspection batch adds:

- Standard `std_msgs/Float64MultiArray` matrix constants with optional labeled
  rows/columns, live matrix tables, and the demo's 3×3 `vehicle/aero/Cd` example.
- **Inspect topic** raw tabs containing every undecimated ROS message and nested
  field, with Refresh and Download .txt actions.
- Exactly one timeline message selected at a time, shown as copyable plain text
  in Settings with full-message and native partial-selection copying.
- **System/Light/Dark** theme preferences, plus light PNG/JPG exports on white
  and transparent light-geometry SVG exports regardless of the UI theme.

The [User Guide section](../user-guide.md#74-matrix-constants-and-raw-ros-inspection)
walks through the controls. Normative storage and route details are in
[schema-v2-bag.md](../schema-v2-bag.md#matrix-constants-std_msgsfloat64multiarray)
and the [Developer Guide](../developer-guide.md#3-server-and-api-reference).

## How these pages relate to the main docs

- The [User Guide](../user-guide.md) remains the starting point for new users;
  this wiki goes deeper on the new batch.
- The [Developer Guide](../developer-guide.md) covers implementation and API
  contracts; the wiki pages here stay user-focused and link out when normative
  detail matters.
- [schema-v2-bag.md](../schema-v2-bag.md) is the normative reference for the
  recording format; [trajectory.md](trajectory.md) is the friendly,
  example-driven companion.

> **Status note:** the trajectory, TF, compact-timeline, YAML round-trip, and
> dateline-safe camera-fit paths were exercised in headless Firefox through
> WebDriver BiDi. Pure map/parser/graph suites also run in CI; any environment
> limitation (such as headless WebGL compositing or external tile availability)
> is called out on the relevant page rather than hidden.
