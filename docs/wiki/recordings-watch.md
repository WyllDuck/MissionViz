# Recordings & Watch Mode

[User Guide](../user-guide.md) › [Wiki index](README.md) › Recordings & watch mode

This guide covers the recording file itself — what a MissionViz `.bag`
contains and the data types it can carry — and the file workflows: **open**,
**download**, and **atomic reload and watch mode** (re-reading a replaced
`.bag` from disk, automatically or on demand, for a notebook/recompute loop).
For startup options, see [Getting started](getting-started.md).

## Contents

1. [What a recording is](#what-a-recording-is)
2. [Recording data types](#recording-data-types)
3. [Open and download](#open-and-download)
4. [Atomic reload and watch mode](#atomic-reload-and-watch-mode)
   - [Two reload actions](#two-reload-actions)
   - [The bag status pill](#the-bag-status-pill)
   - [Watch mode: atomic replacement without a restart](#watch-mode-atomic-replacement-without-a-restart)
5. [Troubleshooting](#troubleshooting)

## What a recording is

One recording = one **ROS1 `.bag` file** (rosbag v2.0 format, lz4-compressed
chunks), read and written with the pure-Python
[rosbags](https://pypi.org/project/rosbags/) library — **no ROS install
needed**. The demo recording lives at `generator/cases/launch/invented-ascent-multipart.bag` (in the MissionViz-Generator submodule); the
server opens one active file at startup (path from the `MVIZ_BAG` environment
variable).

Inside the bag, the reserved `/mviz/` topics plus the free-form data topics
make up a MissionViz recording:

| Topic | Contents |
|---|---|
| `/mviz/meta` | One **latched** `missionviz_msgs/RecordingMeta` message: the catalog — name, epoch, `duration_s`, `segments[]`, and a flat `topics[]` list (`TopicInfo` per topic). |
| `/mviz/events` | One `missionviz_msgs/Event` per event: `{header.stamp, t, name, kind, ...}`, with an optional location. |
| `/mviz/objects` | A **time series** of `missionviz_msgs/Object` snapshots — written only on state change (born, label, `parent`, state, geometry): id, label, `parent` (the object tree), state (active/deactivated), and `visualization_msgs/Marker` geometry. Position is not part of this message. |
| `/mviz/objects/<id>/topics` | A **time series** of `missionviz_msgs/TopicList` full lists — written on connection change: the topic paths **connected** to that object at that time (a topic path can appear in several objects' lists). |
| `/mviz/objects/<id>/tf` | A **time series** of `missionviz_msgs/TFRef` link records — one per link change: the full address of the object's active generated TF topic at that time (`""` = none). |
| `/mviz/tf/<id>[/n]` | The module-generated **stored** main-TF topics — one per position segment (`/mviz/tf/<id>`, `/2`, `/3`, …): `EphemerisSample` (absolute) or `RelativeState` (relative) series, declared in `/mviz/meta` with a full `TopicInfo` and flagged `generated: true` + `tf: "main"` in the catalog. |
| `/mviz/tf/<name>[/n]` | The module-generated **stored** sub-TF topics — frames with no object of their own (sensors, attachment points), connected to objects through their topics lists; flagged `tf: "sub"` and listed in `objects[].sub_tfs`. |
| `<free-form path>` | The typed time series, each under its own structure (e.g. `/telecom/link_quality`, `/propulsion/vehicle/thrust`) — never under the reserved `/mviz/` namespace. |

The **catalog** the browser fetches first (`GET /api/recording`) is derived
from this metadata — objects with their connected topics, segments, events,
and any parse errors — **without the series**; each topic's samples arrive
separately as binary column envelopes, server-decimated to a per-topic cap
(`max_points`, default 2000). Each positioned object's position lives in its
generated `/mviz/tf/<id>[/n]` topics — **stored in the file**, not
derived at read time — linked from the object by the `TFRef` records on
`/mviz/objects/<id>/tf`; the reader serves them through the normal
windowed topic endpoint, so the globe and plots consume object position like
any other topic. The bottom
timeline renders the catalog directly: object rows, topic rows with lifetime
lines and data-point dots, segment lanes, and event markers.

![MissionViz timeline showing the demo recording's catalog: segment lanes, event sublevels, the red playhead with its T+ pill, and object/topic rows with lifetime lines and data-point dots](../images/ui-timeline.png)

*Figure 1 — the demo recording as the timeline renders it: overlapping
segment lanes, event sublevels with shapes/colors, the playhead pill, and
object rows (Earth first) expanded into topic rows with lifetime lines and
data-point dots.*

## Recording data types

Each topic maps to a ROS message type (`missionviz_msgs/bagio.py` owns the
mapping):

| ROS message type | Contents |
|---|---|
| `missionviz_msgs/EphemerisSample` | Absolute Cartesian state: position/velocity/acceleration (ICRF, ECEF, or TEME) plus attitude quaternion `[w,x,y,z]` and angular velocity. |
| `missionviz_msgs/RelativeState` | Local parent-child/TF state (`reference_id`/`target_id`, relative position, orientation `[w,x,y,z]`). |
| `geometry_msgs/QuaternionStamped` | Attitude quaternion; ROS order `x,y,z,w` in the message, UI order `w,x,y,z`. |
| `std_msgs/Float64` | Ordinary numeric telemetry. |
| `std_msgs/String` | Text and constants. |
| `std_msgs/Float64MultiArray` | Matrix-valued constants with optional row/column labels; shown as tables, excluded from scalar plots. |

Per-topic `TopicInfo` metadata carries `units`, `frame`, `t_start`/`t_end`
(the series bounds), `const`, `interp`, and `max_points`. Objects carry `id`,
`label`, `parent` (the object tree — distinct from the position/TF tree),
`state` (active/deactivated), and optional geometry — position is not part of
the Object message; an object whose last snapshot is deactivated is a **dead
object** whose position sampling clamps to its last sample. Abstract objects
have no generated TF topic and are never drawn on the globe.

The catalog's **`schema_version` is `3.0-bag`**. Format guards refuse files
that are not MissionViz recordings: a `/mviz/meta` definition mismatch or a
missing `/mviz/objects` topic is reported as a clear error (an upload fails
with HTTP 400 and the message).

**The bundled demo** (`invented-ascent-multipart.bag`, verified against the
file): epoch `2026-01-01T08:30:00Z`, duration 6,000 s, schema `3.0-bag`,
13 objects (`earth`, `vehicle`, `electronics_bay`, `antenna`, `booster`,
`fairing_a`, `fairing_b`, `kick_stage`, `satellite`, `boat`, `control_center`,
`telecom_net`, `electrical_grid`), 73 topics (31 scalar, 11 quaternion,
18 ephemeris, 7 relative-state, 4 text, 2 matrix — the ephemeris/relative-state
counts include the 11 generated TF topics under `/mviz/tf/<id>`),
13 events, and 7 segments.
Its matrix topics are `/aero/vehicle/Cd` and `/aero/vehicle/Cm`, labeled 3×3
body-frame tables (rows and columns `x`/`y`/`z`). `/telecom/link_quality` is
connected to several objects and appears as a timeline row under each of
them. `telecom_net` and `electrical_grid` are **abstract** objects — no
position, never drawn on the globe. `electronics_bay` and `antenna` carry
relative positions and are drawn through the TF graph from their parent's
pose. `/status/electronics_bay/status` contains six raw String messages but
loads four browser samples (`max_points: 4`), making raw-versus-decimated
inspection visible. Regenerate it with
`git submodule update --init generator && python generator/cases/launch/make_bag.py`;
the writer publishes the file atomically (tmp + rename), so a running server
picks it up via [reload/watch](#atomic-reload-and-watch-mode) — restart only
to change the `MVIZ_BAG` path.

For the normative field-by-field format reference, see
[recording-format.md](../recording-format.md); the friendly companion is the
[trajectory guide](trajectory.md).

## Open and download

**File → Open recording…** uploads a raw ROS1 `.bag` from your disk:

1. The browser sends the file bytes to `POST /api/recording?filename=<name>`.
2. The server rejects the upload with HTTP 400 unless the body starts with
   the `#ROSBAG` magic **and** the filename ends in `.bag`; a file that fails
   to parse as a MissionViz bag is also rejected with 400.
3. On success the uploaded file **replaces the active in-memory recording**
   (the server cache is cleared and the watcher baseline reset), and the
   browser performs a full page reload into the new recording.

The swap is in-memory only: the server's on-disk default bag is unchanged, so
a server restart returns to the `MVIZ_BAG` file.

**File → Download recording (.bag)** downloads the currently active file
(`GET /api/recording/bag`) — the bag file itself, useful to grab exactly what
the server is serving, including an uploaded recording.

## Atomic reload and watch mode

Reloading and watching are two sides of one workflow: the active `.bag` is
**re-read from disk and swapped into the running app in place** — no page
reload, and no server restart when the file was replaced atomically.

### Two reload actions

| Action | Where | What it does |
|---|---|---|
| **File → Reload** | Top menu bar | A full **browser page reload** (`location.reload()`). The app restarts against the server's current in-memory recording. |
| **⟳ button** | Bottom status bar, right side | `POST /api/reload`: the server **re-reads the active `.bag` from disk**, returns a diff, and the browser swaps the new data **in place** — no page reload. |

The in-place **⟳** reload preserves your workspace: pane layout, plots,
selections, pins, theme, and HUD picks all survive; the time window is
clamped to the new duration; references to topics that vanished are dropped.
A selected ROS message survives only if the same topic **and** its exact
sample time are still present in the **reloaded browser series** — which may
be decimated differently than before — otherwise the selection is dropped
(see [Data inspection](data-inspection.md#exactly-one-message-inspection-and-copy)).
A toast summarizes the diff: added/removed topics, per-topic time-range and
message-count changes, duration, and schema version.

### The bag status pill

![The bottom status bar's recording controls: the bag freshness pill, the ⟳ re-read button, and the auto-refresh checkbox](../images/ui-recording-status.png)

*Figure 2 — the recording controls in the bottom status bar: the bag
freshness pill, the **⟳** re-read-from-disk button, and the **auto-refresh**
checkbox.*

The bright **bag pill** next to ⟳ reports freshness: **Bag current**,
**Bag changed**, **Bag error**, or **Reloading** (text ellipsizes on narrow
windows and collapses to a dot below 800 px). The ⟳ arrow becomes a square
while a reload is running, and gains a **badge** when the bag changed on disk
while auto-refresh is off.

### Watch mode: atomic replacement without a restart

Watch mode supports a **notebook/recompute workflow**: you regenerate the
`.bag` from a script or Jupyter notebook and the browser updates itself.

1. **Produce the recording atomically.** The supplied `missionviz_msgs`
   `Rosbag` builder writes to `<name>.bag.tmp` and publishes with
   `os.replace` on a clean close; a failed run deletes the tmp file, so no
   half-written bag ever appears. Never expose a half-written bag yourself —
   the watcher would read it.
2. **The server polls** the active file's MD5, size, and mtime every
   **2 seconds** (`backend/watcher.py`).
3. **On change**, the server re-opens the bag, computes the same diff as
   ⟳, and broadcasts it as an SSE **`event: bag`** on `GET /api/watch`.
4. **The browser reacts** according to the **auto-refresh** checkbox beside
   ⟳ (persisted as `mviz-autorefresh`):
   - **Auto on:** the new catalog and all series are fetched and swapped in
     place automatically; a toast summarizes the diff.
   - **Auto off:** the bag pill switches to **Bag changed**, the ⟳ button
     gets a **badge**, and you choose when to reload.

Point the server at a notebook-written bag with `MVIZ_BAG=/path/to.bag` on the
dev server, or with the Compose volume (`./generator/cases/launch` is mounted into
the container) so the host can replace the file while the container runs.
**Restart is not routinely required**: an atomically replaced active bag is
picked up by the watcher or ⟳. Restart only to point `MVIZ_BAG` at a
different file (the path is read at startup), or to clear a bag error left by
a non-atomic write.

## Troubleshooting

| Symptom | What to check |
|---|---|
| Upload fails with an error alert | The file must be a ROS1 `.bag` (starts with `#ROSBAG`), the filename must end in `.bag`, and it must parse as a MissionViz recording (latched `/mviz/meta` catalog). |
| A regenerated bag does not appear | Confirm the file was replaced **atomically** (tmp + rename), then press **⟳** or enable auto-refresh. Restart only if you changed the `MVIZ_BAG` path or a half-written file caused a bag error. |
| ⟳ shows "Bag error" | The on-disk file failed to re-parse (e.g. half-written). Fix the producer to write atomically, then press ⟳ again. |
| Bag pill says "Bag changed" but nothing updates | Auto-refresh is off; press **⟳** (badged) to load the new data when ready. |
| A selected message vanished after reload | Its topic or exact sample time is no longer present in the reloaded (possibly re-decimated) browser series; click a current dot to select again. |
| Downloaded bag differs from expectations | You are downloading the **active** recording — including one uploaded via File → Open — not necessarily the server's startup file. |
| Watch events never arrive | Confirm the producer replaces the file atomically (tmp + rename) and that the server can see the path (`MVIZ_BAG` or the Compose volume). |

---

[← Previous: Getting started](getting-started.md) · [Wiki index](README.md) · [Next: Workspace & selection →](workspace-selection.md)
