# MissionViz Recording Format — object-based ROS1 `.bag`

This is the normative MissionViz recording format (catalog `schema_version`:
`"3.0-bag"`).

A recording is a single **ROS1 bag file** (`#ROSBAG V2.0`, normally lz4
chunks), read and written with the pure-Python
[`rosbags`](https://pypi.org/project/rosbags/) library — no ROS installation
required. Standard tools (`rosbag info`, `rostopic echo`, RViz) can open the
files if ROS is available; the custom types live in `missionviz_msgs/msg/*.msg`.
The catalog reports `schema_version: "3.0-bag"`.

In schema 3.0 the **objects** of a mission (vehicles, subsystems, abstract
concepts) are first-class: they are defined by a time series of snapshots on a
reserved topic, and topic membership is expressed through reserved per-object
subtopics — **not** through the topic path structure. Object **position** is
stored as module-generated topics under `/mviz/position/<id>`, linked from the
object by address records.

## Reserved namespace `/mviz/`

`/mviz/` is reserved for MissionViz metadata streams. **Data topics must never
live under `/mviz/`** — they use their own free-form paths (see
[Data topics](#data-topics)). The one system-owned exception is the
**module-generated position topics** under `/mviz/position/<id>` (written by
the generator module at `generate()` time, never by hand).

| Topic | Type | Role |
|---|---|---|
| `/mviz/meta` | `missionviz_msgs/RecordingMeta` | **Latched** catalog: recording identity, segments, FLAT topic list |
| `/mviz/events` | `missionviz_msgs/Event` | One message per event (optional location) |
| `/mviz/objects` | `missionviz_msgs/Object` | **Time series** of object snapshots — one message per object **state change** (position is NOT in this message) |
| `/mviz/objects/<id>/topics` | `missionviz_msgs/TopicList` | Reserved per-object subtopic: topic paths **connected** to the object |
| `/mviz/objects/<id>/position` | `missionviz_msgs/PositionRef` | Reserved per-object subtopic: **position link records** — the address of the object's active generated position topic |
| `/mviz/position/<id>[/n]` | `missionviz_msgs/EphemerisSample` / `RelativeState` | **Generated position topics** — stored by the module, one per position segment, declared in `/mviz/meta` |

A bag without `/mviz/meta` is not a MissionViz bag; a bag whose `/mviz/meta`
message definition does not match the current `RecordingMeta`, or without
`/mviz/objects`, is refused (see [Format guards](#format-guards)).

## `/mviz/meta` — `RecordingMeta` (latched)

Published latched (like `rostopic pub -l`); this is the `rostopic info`
catalog of the whole bag. Objects are **not** declared here — they are defined
by the `/mviz/objects` time series. Generated position topics **are** declared
here like any other topic (full `TopicInfo`).

| Field | Meaning |
|---|---|
| `header` | standard header |
| `name` | recording name, e.g. `invented-ascent-multipart` |
| `epoch` | ISO-8601 UTC, e.g. `2026-01-01T00:00:00Z`; all times are seconds since this epoch |
| `duration_s` | recording duration (s) |
| `segments[]` | `Segment {name, t_start, t_end}`; intervals may overlap |
| `topics[]` | `TopicInfo[]` — the **FLAT** topic catalog (no part ownership) |

`TopicInfo` fields (one per topic, including generated position topics):

| Field | Meaning |
|---|---|
| `topic` | full topic path, e.g. `/telecom/link_quality` (identity) |
| `name` | display name, e.g. `link_quality` |
| `ros_type` | ROS1 message type, e.g. `std_msgs/Float64` |
| `units` | `""` or unit; position uses `"m,m/s,m/s^2"` (ephemeris) or `"m,m/s,1"` (relative) |
| `frame` | `""` \| `LLA` \| `body` \| … |
| `t_start`, `t_end` | series lifetime (s since epoch) |
| `const` | constant topic: single sample, zebra row in the UI |
| `max_points` | server-side decimation cap (0 = default) |
| `interp` | `""` \| `"step"` (sparse: sample only on change) |
| `dark` | dark periods, flat `float64[]` pairs `[t1, t2, …]` (s since epoch) during which the topic sends no message — boundaries must be sample times, no sample strictly between (generator `DarkRule`); the catalog JSON carries `"dark": [[t1, t2], …]` only when non-empty |

There is **no `part_id`** in `TopicInfo`: the path does not assign ownership.

## `/mviz/objects` — `Object` snapshots

Objects are published as a **time series of snapshots** on `/mviz/objects`,
written **only on state change** (born, label, parent, state, geometry) —
echo-able with `rostopic echo /mviz/objects`. A new snapshot updates the
previous state of the same object id. **Position is not part of this
message**: it lives in the generated `/mviz/position/<id>` topics (see
[Generated position topics](#generated-position-topics)).

`missionviz_msgs/Object` fields:

| Field | Meaning |
|---|---|
| `header` | `header.stamp` = snapshot time (absolute) |
| `id` | unique object id (empty ids are a parse error) |
| `label` | display name |
| `parent` | **object-tree** parent id, `""` = root — **not** the TF tree |
| `state` | `STATE_ACTIVE = 0` / `STATE_DEACTIVATED = 1` / `STATE_IDLE = 2` — idle = alive but not drawn (see [Idle periods](#snapshot-lifetime-and-state-semantics)) |
| `has_geometry` | `false` → no 3D representation |
| `geometry` | `visualization_msgs/Marker` (RViz-style), when `has_geometry` |

Only the two MissionViz position messages are possible for object position
(`EphemerisSample` / `RelativeState`) — but they travel in the **generated
position topics**, not in `Object`.

### Snapshot, lifetime, and state semantics

- **born** = time of the object's first snapshot.
- A snapshot with `state = STATE_DEACTIVATED` **kills** the object:
  **died** = time of the last deactivation. The object stops transmitting
  topics under its name.
- **Reactivation** (a later `STATE_ACTIVE` snapshot) clears `died`.
- An object still active at the end of the recording has `died = null` in the
  catalog.
- **Idle periods** (`STATE_IDLE`): an object can be alive but **not drawn** —
  an `IDLE` snapshot starts an idle period that ends at the next
  `ACTIVE`/`DEACTIVATED` snapshot (or at the recording end). Idle never
  affects **born**/**died**, position topics keep emitting, and only an
  `ACTIVE` snapshot reactivates a dead object. The catalog exposes the
  periods as `objects[].idle = [[t1, t2], ...]` (key present only when
  non-empty) and the state string as `"idle"` when the object ends idle;
  the app hides the object's globe entities (track, marker, model, label)
  and dims its timeline row while the playhead is inside a period. Demo:
  the satellite is idle while riding onboard (T+0..520) and active from
  separation on.
- Demo example: the booster deactivates at T+481 s, the fairing halves at
  T+431.5 s, the kick stage at T+6000 s.

### Object tree vs TF tree

Objects form their own tree via `parent`. This is **distinct from the
position/TF tree**: TF edges come from `RelativeState`
`reference_id`/`target_id`, and can reference different parents. In the demo,
the antenna's object parent is `electronics_bay` and the satellite's is
`kick_stage`, while their TF references stay `vehicle`.

### Abstract vs real objects

- **Real objects** have position: one or more generated position topics
  under `/mviz/position/<id>`, linked from the object by `PositionRef`
  records — and are drawn on the globe.
- **Abstract objects** (e.g. the demo's `telecom_net` and `electrical_grid`)
  have **no position link records** and no generated topic: no position
  required, never drawn on the map; they exist to group/connect topics.
  Geometry without any position link is a parse error (see below).

## `/mviz/objects/<id>/topics` — `TopicList` connections

`missionviz_msgs/TopicList`:

| Field | Meaning |
|---|---|
| `header` | `header.stamp` = sample time (absolute) |
| `topics` | `string[]` of full topic paths, e.g. `/telecom/link_quality` |

Published as a **time series of full lists** on the reserved per-object
subtopic `/mviz/objects/<id>/topics`: the topic paths **connected** to the
object at this time (the "network" membership). Membership is time-varying.

**Shared topics:** a topic path may appear in several objects' lists — topics
are not owned via their path structure. In the demo, `/telecom/link_quality`
is connected to 5 objects and `/electrical/battery_voltage` to 3; shared
topics produce repeated timeline rows (one per object) while the series
itself is fetched once per path.

## Generated position topics

An object's position is **stored in the bag as real topics**, written by the
generator module at `generate()` time — nothing is derived on read:

- **Stored topics** under `/mviz/position/<id>` (first segment) and
  `/mviz/position/<id>/2`, `/3`, … (later segments) — deterministic addresses
  derived from the object id, so read→write round-trips stay byte-identical.
- **Declared** in `/mviz/meta` with a full `TopicInfo` (units, frame,
  `t_start`/`t_end`, …) — position carries the same metadata as any topic.
- **Linked by address**: the object carries a time-varying reference on its
  reserved subtopic `/mviz/objects/<id>/position` — `PositionRef` records
  (same full-record-at-change-time pattern as connections), each pointing at
  the active position topic address; `""` means no position from that time on.
- **Served like any topic**: the reader exposes them through the normal
  `GET /api/topics/<path>` windowed/decimated endpoint (and raw
  text/message inspection) — the globe and plots consume object position
  like any other topic. Abstract objects have no generated topic and no link
  records (`position_topic: null` in the catalog).
- **Object messages only on change**: position-only updates produce no
  `Object` message; their samples go to the stored topic. This keeps the bag
  small and lets position run at any rate independently of state changes.

The term **virtual topic** is reserved for a future feature (topics computed
on the fly from other topics via macros) — these position topics are stored
in the file.

**The position kind and reference frame may change mid-recording** (e.g. an
ISS refurbishment: ephemeris cruise → relative approach to the station →
re-referenced to a tug → ephemeris departure). The module splits the position
samples into **segments** — maximal contiguous runs sharing the same
position kind and (for relative positions) `reference_id`/`target_id`/
`frame_type`/`frame_id` — and stores **one generated topic per segment**:
`/mviz/position/<id>` (first), `/mviz/position/<id>/2`,
`/mviz/position/<id>/3`, …, each with its own message type, plus a link
record at each switch time. Every sample is stored; a kind or reference
change raises **no** parse error.
The catalog object entry carries `position_segments[]` (`{t0, t1, kind,
topic, label, ...}` per segment; relative segments add `reference_id`,
`target_id`, `frame_id`, `frame_type`) and `position_refs` (the link series:
`{t: [...], topics: [addr, ...]}`) while the single-value
`position_topic` / `position_type` / `position_t_start` / `position_t_end`
fields describe the **first** segment. The frontend creates one intrinsic
timeline row per segment, builds the globe track segment by segment
(ephemeris segments from their own series, relative segments through the TF
graph), and follows the active segment at the playhead (freeze convention:
first segment before the start, last after the end, previous inside a gap).

## Geometry markers

An object's 3D representation is an RViz-style `visualization_msgs/Marker`
carried in its snapshots (`has_geometry` + `geometry`): `type`, `scale`
(metres), `color` (RGBA), `pose` (offset in the body frame), and
`mesh_resource` for meshes.

The globe renderer (`buildMarkerModel` in `view3d.js`) supports:

| Marker `type` | Constant | Rendering |
|---|---|---|
| `CUBE` | 1 | box |
| `SPHERE` | 2 | ellipsoid |
| `CYLINDER` | 3 | cylinder |
| `MESH_RESOURCE` | 10 | Cesium model — **glTF/GLB only**; STL/DAE addresses are stored but need external conversion |

Dimensions are `marker.scale` × `MODEL_SCALE = 100` display exaggeration
(so objects stay visible on the globe), plus the marker pose offset; the
marker color is used unless the user overrode the object color. Any other
marker type is a parse error (geometry ignored).

## Data topics

Data topics live under their **own structure** — e.g. `/telecom/link_quality`,
`/propulsion/vehicle/thrust`, `/electrical/battery_voltage`,
`/attitude/<id>`, `/tf/<id>`, `/environment/...` — never under `/mviz/`
(the generated `/mviz/position/<id>` topics are the system-owned exception).
The display kind maps to a ROS message type:

| Display kind | ROS1 type | Notes |
|---|---|---|
| `quaternion` | `geometry_msgs/QuaternionStamped` | attitude series |
| `scalar` | `std_msgs/Float64` | |
| `text` | `std_msgs/String` | text/consts |
| `matrix` | `std_msgs/Float64MultiArray` | see matrix note below |
| `ephemeris` | `missionviz_msgs/EphemerisSample` | absolute state + attitude (orientation, angular velocity, covariance) |
| `relative_state` | `missionviz_msgs/RelativeState` | relative/TF state |

**Matrix constants** use standard `std_msgs/Float64MultiArray` with exactly
two layout dimensions and row-major data; optional per-row/per-column names
ride in the two ROS dimension-label strings as namespaced JSON
(`mviz-row-labels:` / `mviz-column-labels:`), so other ROS consumers can
ignore the labels. Matrix windows use a JSON envelope rather than flat binary
columns.

**Quaternions:** series rows are `[w,x,y,z]` (ROS/math order), but
`new Cesium.Quaternion(x, y, z, w)` takes x first — all Cesium boundaries
convert with `new Cesium.Quaternion(q[1], q[2], q[3], q[0])`.

Complex types (`ephemeris`, `relative_state`, `matrix`) add per-sample JSON
`string_columns` in the binary wire header (`wire_version: 2`); see the
[Developer Guide](developer-guide.md#2-data-model-and-recording-production)
for the wire protocol.

## Parse-error policy

User errors found in the bag are **never corrected**: each is reported as a
plain-text line in `catalog.parse_errors` and the **offending information is
ignored**. The lines are shown in the permanent rightmost **Console** view
tab (with an error-count badge); `GET /api/meta` reports `n_errors`.

| # | Error | What is ignored |
|---|---|---|
| 1 | Empty object id | the snapshot |
| 2 | Invalid `state` value | the state (previous state kept) |
| 3 | Position link for an unknown object, or pointing at an undeclared / non-position topic | the link record |
| 4 | Unsupported geometry type (not cube/sphere/cylinder/mesh) | the geometry |
| 5 | Geometry on an object with no position link | reported (object treated as abstract) |
| 6 | Unknown `parent` | the parent link (object treated as root) |
| 7 | Parent cycle | the offending parent link (cycle broken) |
| 8 | `/mviz/objects/<id>/topics` for an object with no snapshots | the connection list |
| 9 | Connected topic not declared in `/mviz/meta` | the connection |
| 10 | Wrong message type on `/mviz/objects` or a `.../topics` / `.../position` subtopic | the stream |
| 11 | Data topic under the reserved `/mviz/` namespace | the topic |
| 12 | Topic declared in `/mviz/meta` but no messages in the bag | the topic |
| 13 | Topic present in the bag but not declared in `/mviz/meta` | the topic |
| 14 | Unknown ROS type on a declared topic | the topic |
| 15 | Catalog/stream ROS type mismatch on a topic | the topic |
| 16 | Unreadable message (object snapshot, event, TopicList, PositionRef, data sample) | the message |
| 17 | Event with invalid `position_kind` | the position |
| 18 | Generated position topic not linked by any object | the topic |

Note: a position **kind or reference change between samples is NOT an
error** — it is legal and produces one position segment (generated topic)
per contiguous run (see [Generated position topics](#generated-position-topics)).

## Format guards

A bag is refused with a clear error when:

- `/mviz/meta` is missing (not a MissionViz bag),
- the `/mviz/meta` message definition does not match the current
  `RecordingMeta` (format mismatch), or
- `/mviz/objects` is missing.

`BagReader` raises a `ValueError` with the reason; an upload of such a bag
returns **HTTP 400** with the message. Object geometry travels as the
`visualization_msgs/Marker` inside `Object` snapshots.

## Catalog JSON

`GET /api/recording` returns
`{schema_version: "3.0-bag", name, epoch, duration_s, events, segments,
topics[] (flat), objects[], parse_errors[]}` — **without series** (series
arrive per topic as binary column envelopes). `topics[]` includes the
generated position topics, flagged `"generated": true`. Each `objects[]`
entry: `{id, label, parent, born, died, state, abstract, position_type,
position_topic, position_t_start, position_t_end, position_segments[],
position_refs: {t, topics}, idle: [[t1, t2], ...] (when non-empty), geometry,
topics: [paths], connections: {t, topics}}`. `GET /api/meta` returns `n_objects` / `n_topics`
/ `n_events` / `n_errors` (no `n_parts`). See the
[Developer Guide](developer-guide.md#23-catalog-json) for a full example and
the browser adapter mapping (`adaptCatalog` in `js/api.js`: `rec.parts` =
objects, position topic first + connected topics).

## Producer example

The user-facing producer is the **`missionviz` module** (MissionViz-Generator
submodule): you build a `Recording` with the model classes and call
`generate()` — the module polices the format rules, derives the generated
position topics + link records, and writes the bag atomically. Below is a
minimal **working** schema-3.0 recording (pattern copied from `base_rec()`
in `tests/test_objects_schema.py`):

```python
from missionviz import Recording, MissionObject, DataTopic, Event, Segment
from missionviz.model import EphemerisPosition, PrimitiveGeometry, State

EPOCH = "2026-01-01T00:00:00Z"

rec = Recording("t", EPOCH, 100.0)
rec.add_segment(Segment("s1", 0.0, 50.0))
rec.add_event(Event(10.0, "ev", "imported"))
# FLAT topic catalog; paths are free-form, never under /mviz/.
rec.add_topic(DataTopic("/propulsion/thrust", "scalar",
                        {"t": [0.0, 50.0, 100.0], "v": [0.0, 2.2e6, 0.0]},
                        name="thrust", units="N"))
rec.add_topic(DataTopic("/telecom/link", "scalar",
                        {"t": [0.0, 100.0], "v": [-80.0, -75.0]},
                        name="link", units="dB"))

veh = MissionObject("vehicle", "Vehicle")
veh.add_snapshot(0.0,
                 position=EphemerisPosition((6.4e6, 0.0, 0.0),
                                            velocity=(0.0, 7500.0, 0.0),
                                            frame_id="ecef", object_id="vehicle"),
                 geometry=PrimitiveGeometry("cylinder", scale=(2.0, 2.0, 20.0),
                                             color=(0.8, 0.8, 0.9, 1.0)))
veh.add_snapshot(50.0,   # position-only update: NO Object message written
                 position=EphemerisPosition((6.5e6, 1.0e5, 0.0),
                                            velocity=(0.0, 7600.0, 0.0),
                                            frame_id="ecef", object_id="vehicle"))
veh.add_snapshot(80.0, state=State.DEACTIVATED)   # -> died = 80.0
veh.set_topics(0.0, "/propulsion/thrust", "/telecom/link")
rec.add_object(veh)

ground = MissionObject("ground", "Ground")
ground.add_snapshot(0.0,
                    position=EphemerisPosition((6.3e6, 1.0e5, 0.0), frame_id="ecef"),
                    geometry=PrimitiveGeometry("cube", scale=(5.0, 5.0, 3.0)))
ground.set_topics(0.0, "/telecom/link")
rec.add_object(ground)

net = MissionObject("net", "Network", parent="vehicle")
net.add_snapshot(0.0)                    # abstract: no position
net.set_topics(0.0, "/telecom/link")
rec.add_object(net)

rec.generate("mission.bag")              # rules policed -> .bag written atomically
```

What this demonstrates:

- **Object snapshots** on `/mviz/objects`, written **only on change**:
  `vehicle` gets two Object messages (born at T+0 with its cylinder Marker,
  deactivated at T+80 s → `died = 80.0`); the position-only update at T+50
  produces **no** Object message.
- **Generated position topic**: the module stores the position samples as
  `/mviz/position/vehicle` (an `EphemerisSample` series, declared in
  `/mviz/meta`) and writes the `PositionRef` link record on
  `/mviz/objects/vehicle/position` — the reader serves the topic through the
  normal windowed endpoint.
- **Shared topic**: `/telecom/link` is connected to three objects
  (`vehicle`, `ground`, `net`) — it appears under each of them.
- **Abstract object**: `net` has no position (no generated topic, no link
  records → `position_topic: null`) but keeps its object-tree parent
  (`vehicle`).
- **Connections** are time series: `set_topics(t, *paths)` records the
  complete list at `t` (`connect`/`disconnect` derive new full lists).

The translator also exposes the dict level: `rec.to_dict()` returns the
recording dict and `missionviz.translator.write_bag(path, rec_dict)` writes
it (generated topics and link records are derived at `to_dict()` time). For
incremental production use the append-style `Rosbag` builder
(`missionviz.translator.rosbag`, importable as `from missionviz.translator
import Rosbag`) directly — see the
[Developer Guide](developer-guide.md#25-producing-bags). Write bags
**atomically** (the builder does tmp file + `os.replace`) so the disk watcher
never reads a half-written bag.

The reverse direction also exists: `missionviz.reader.read_bag(path)` parses a
.bag back into the recording-dict shape (read → write reproduces the file
byte-for-byte), and `Recording.from_bag(path)` builds the model classes —
see `generator/docs/08-generating-with-the-module.md` in the
MissionViz-Generator submodule.
