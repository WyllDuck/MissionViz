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

Inside the bag, three topic families make up a MissionViz recording:

| Topic | Contents |
|---|---|
| `/mviz/meta` | One **latched** `missionviz_msgs/RecordingMeta` message: the catalog — name, epoch, `duration_s`, `parts[]`, `segments[]`, and `topics[]` (`TopicInfo` per topic). |
| `/mviz/events` | One `missionviz_msgs/Event` per event: `{header.stamp, t, name, kind, payload_json}`. |
| `/mviz/<part>/<topic>` | The typed time series, one topic per message stream (types below). |

The **catalog** the browser fetches first (`GET /api/recording`) is exactly
this metadata — parts with their topics, segments, and events — **without the
series**; each topic's samples arrive separately as binary column envelopes,
server-decimated to a per-topic cap (`max_points`, default 2000). The bottom
timeline renders the catalog directly: part rows, topic rows with lifetime
lines and data-point dots, segment lanes, and event markers.

![MissionViz timeline showing the demo recording's catalog: segment lanes, event sublevels, the red playhead with its T+ pill, and part/topic rows with lifetime lines and data-point dots](../images/ui-timeline.png)

*Figure 1 — the demo recording as the timeline renders it: overlapping
segment lanes, event sublevels with shapes/colors, the playhead pill, and
part rows (Earth first) expanded into topic rows with lifetime lines and
data-point dots.*

## Recording data types

Each topic has a display **kind** that maps to a ROS message type
(`missionviz_msgs/bagio.py` owns the mapping):

| Kind | ROS message type | Notes |
|---|---|---|
| `ephemeris` | `missionviz_msgs/EphemerisSample` | Absolute Cartesian state (position/velocity/acceleration; ICRF, ECEF, or TEME). Schema 2. |
| `relative_state` | `missionviz_msgs/RelativeState` | Local parent-child/TF state (`reference_id`/`target_id`, orientation `[w,x,y,z]` in the UI). Schema 2. |
| `position_lla` | `sensor_msgs/NavSatFix` | Legacy latitude/longitude/altitude (deg, deg, m). |
| `quaternion` | `geometry_msgs/QuaternionStamped` | Legacy attitude; ROS order `x,y,z,w`, UI order `w,x,y,z`. |
| `scalar` | `std_msgs/Float64` | Ordinary numeric telemetry. |
| `text` | `std_msgs/String` | Text and constants. |
| `matrix` | `std_msgs/Float64MultiArray` | Matrix-valued constants with optional row/column labels; shown as tables, excluded from scalar plots. |

Per-topic `TopicInfo` metadata carries `units`, `frame`, `t_start`/`t_end`
(the series bounds), `const`, `interp`, and `max_points`. Parts carry `id`,
`label`, static `parent` metadata, `born`/`died` times, and `model`; a part
whose `died` is earlier than the recording duration is a **dead part** that
freezes at its last sample.

The catalog's **`schema_version` is derived**: `2.0-bag` when
`EphemerisSample`/`RelativeState` topics exist, otherwise `1.0-bag`. Legacy
1.0 recordings remain fully readable.

**The bundled demo** (`invented-ascent-multipart.bag`, verified against the
file): epoch `2026-01-01T08:30:00Z`, duration 6,000 s, schema `2.0-bag`,
11 parts (`earth`, `vehicle`, `electronics_bay`, `antenna`, `booster`,
`fairing_a`, `fairing_b`, `kick_stage`, `satellite`, `boat`, `control_center`),
66 topics (25 scalar, 11 quaternion, 9 position_lla, 9 ephemeris,
7 relative_state, 3 text, 2 matrix), 13 events, and 7 segments. Its matrix
topics are `/mviz/vehicle/aero/Cd` and `/mviz/vehicle/aero/Cm`, labeled 3×3
body-frame tables (rows and columns `x`/`y`/`z`). The TF-only `electronics_bay`
and `antenna` frames demonstrate relative pose reconstruction from the absolute
vehicle parent without absolute topics of their own.
`/mviz/electronics_bay/status` contains six raw String
messages but loads four browser samples, making raw-versus-decimated inspection
visible. The Sun crosses from night to day at T+3667.5, wind stays positive,
and boat RPM remains a varying numeric channel. Regenerate it with
`git submodule update --init generator && python generator/cases/launch/make_bag.py`; the writer
publishes the file atomically (tmp + rename), so a running server picks it up via
[reload/watch](#atomic-reload-and-watch-mode) — restart only to change the
`MVIZ_BAG` path.

For the normative field-by-field format reference, see
[schema-v2-bag.md](../schema-v2-bag.md) (and
[schema-v1-bag.md](../schema-v1-bag.md) for legacy); the friendly companion
is the [trajectory guide](trajectory.md).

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
   **2 seconds** (`app/watcher.py`).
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
