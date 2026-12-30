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
subtopics — **not** through the topic path structure.

## Reserved namespace `/mviz/`

`/mviz/` is reserved for MissionViz metadata streams. **Data topics must never
live under `/mviz/`** — they use their own free-form paths (see
[Data topics](#data-topics)).

| Topic | Type | Role |
|---|---|---|
| `/mviz/meta` | `missionviz_msgs/RecordingMeta` | **Latched** catalog: recording identity, segments, FLAT topic list |
| `/mviz/events` | `missionviz_msgs/Event` | One message per event (optional location) |
| `/mviz/objects` | `missionviz_msgs/Object` | **Time series** of object snapshots (one per object per update) |
| `/mviz/objects/<id>/topics` | `missionviz_msgs/TopicList` | Reserved per-object subtopic: topic paths **connected** to the object |
| `/mviz/objects/<id>/position` | (virtual) | **Virtual topic** served by the reader: the object's snapshot position |

A bag without `/mviz/meta` is not a MissionViz bag; a bag whose `/mviz/meta`
message definition does not match the current `RecordingMeta`, or without
`/mviz/objects`, is refused (see [Format guards](#format-guards)).

## `/mviz/meta` — `RecordingMeta` (latched)

Published latched (like `rostopic pub -l`); this is the `rostopic info`
catalog of the whole bag. Objects are **not** declared here — they are defined
by the `/mviz/objects` time series.

| Field | Meaning |
|---|---|
| `header` | standard header |
| `name` | recording name, e.g. `invented-ascent-multipart` |
| `epoch` | ISO-8601 UTC, e.g. `2026-01-01T00:00:00Z`; all times are seconds since this epoch |
| `duration_s` | recording duration (s) |
| `segments[]` | `Segment {name, t_start, t_end}`; intervals may overlap |
| `topics[]` | `TopicInfo[]` — the **FLAT** topic catalog (no part ownership) |

`TopicInfo` fields (one per data topic):

| Field | Meaning |
|---|---|
| `topic` | full topic path, e.g. `/telecom/link_quality` (identity) |
| `name` | display name, e.g. `link_quality` |
| `ros_type` | ROS1 message type, e.g. `std_msgs/Float64` |
| `units` | `""` or unit; position uses `"deg,deg,m"` |
| `frame` | `""` \| `LLA` \| `body` \| … |
| `t_start`, `t_end` | series lifetime (s since epoch) |
| `const` | constant topic: single sample, zebra row in the UI |
| `max_points` | server-side decimation cap (0 = default) |
| `interp` | `""` \| `"step"` (sparse: sample only on change) |
| `idle` | idle periods, flat `float64[]` pairs `[t1, t2, …]` (s since epoch) during which the topic sends no message — boundaries must be sample times, no sample strictly between (generator `IdleRule`); the catalog JSON carries `"idle": [[t1, t2], …]` only when non-empty |

There is **no `part_id`** in `TopicInfo`: the path does not assign ownership.

## `/mviz/objects` — `Object` snapshots

Objects are published as a **time series of full snapshots** on
`/mviz/objects` (one message per object per update, echo-able with
`rostopic echo /mviz/objects`). A new snapshot updates the previous state of
the same object id.

`missionviz_msgs/Object` fields:

| Field | Meaning |
|---|---|
| `header` | `header.stamp` = snapshot time (absolute) |
| `id` | unique object id (empty ids are a parse error) |
| `label` | display name |
| `parent` | **object-tree** parent id, `""` = root — **not** the TF tree |
| `state` | `STATE_ACTIVE = 0` / `STATE_DEACTIVATED = 1` |
| `position_kind` | `POSITION_NONE = 0` (abstract) / `POSITION_EPHEMERIS = 1` / `POSITION_RELATIVE = 2` |
| `ephemeris` | `missionviz_msgs/EphemerisSample`, when `position_kind = POSITION_EPHEMERIS` |
| `relative` | `missionviz_msgs/RelativeState`, when `position_kind = POSITION_RELATIVE` |
| `has_geometry` | `false` → no 3D representation |
| `geometry` | `visualization_msgs/Marker` (RViz-style), when `has_geometry` |

Only the two MissionViz position messages are possible for object position.
`position_kind = POSITION_NONE` marks an
**abstract object**: no position required, never drawn on the map.

### Snapshot, lifetime, and state semantics

- **born** = time of the object's first snapshot.
- A snapshot with `state = STATE_DEACTIVATED` **kills** the object:
  **died** = time of the last deactivation. The object stops transmitting
  topics under its name.
- **Reactivation** (a later `STATE_ACTIVE` snapshot) clears `died`.
- An object still active at the end of the recording has `died = null` in the
  catalog.
- Demo example: the booster deactivates at T+481 s, the fairing halves at
  T+431.5 s, the kick stage at T+6000 s.

### Object tree vs TF tree

Objects form their own tree via `parent`. This is **distinct from the
position/TF tree**: TF edges come from `RelativeState`
`reference_id`/`target_id`, and can reference different parents. In the demo,
the antenna's object parent is `electronics_bay` and the satellite's is
`kick_stage`, while their TF references stay `vehicle`.

### Abstract vs real objects

- **Real objects** carry position in their snapshots (`POSITION_EPHEMERIS` or
  `POSITION_RELATIVE`) and are drawn on the globe.
- **Abstract objects** (`POSITION_NONE`, e.g. the demo's `telecom_net` and
  `electrical_grid`) need no position and are never drawn on the map; they
  exist to group/connect topics. Geometry on an abstract object is a parse
  error (see below).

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

## Virtual position topics

The reader serves each **positioned** object's snapshot position as a
**virtual topic** at `/mviz/objects/<id>/position`, with the same column
layout as a real `ephemeris` / `relative_state` topic, through the normal
`GET /api/topics/<path>` endpoint. The globe and plots consume object
position like any other topic. Abstract objects have no virtual topic
(`position_topic: null` in the catalog).

**The position kind and reference frame may change mid-recording** (e.g. an
ISS refurbishment: ephemeris cruise → relative approach to the station →
re-referenced to a tug → ephemeris departure). The reader splits the
snapshots into **segments** — maximal contiguous runs sharing the same
position kind and (for relative positions) `reference_id`/`target_id`/
`frame_type`/`frame_id` — and serves **one virtual topic per segment**:
`/mviz/objects/<id>/position` (first), `/mviz/objects/<id>/position/2`,
`/mviz/objects/<id>/position/3`, …, each with its own message type. Every
snapshot is served; a kind or reference change raises **no** parse error.
The catalog object entry carries `position_segments[]` (`{t0, t1, kind,
topic, label, ...}` per segment; relative segments add `reference_id`,
`target_id`, `frame_id`, `frame_type`) while the single-value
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
`/attitude/<id>`, `/tf/<id>`, `/environment/...` — never under `/mviz/`.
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
| 3 | Invalid `position_kind` value | the position |
| 4 | Unsupported geometry type (not cube/sphere/cylinder/mesh) | the geometry |
| 5 | Geometry on an abstract object (no position) | reported (abstract objects are not drawn) |
| 6 | Unknown `parent` | the parent link (object treated as root) |
| 7 | Parent cycle | the offending parent link (cycle broken) |
| 8 | `/mviz/objects/<id>/topics` for an object with no snapshots | the connection list |
| 9 | Connected topic not declared in `/mviz/meta` | the connection |
| 10 | Wrong message type on `/mviz/objects` or a `.../topics` subtopic | the stream |
| 11 | Data topic under the reserved `/mviz/` namespace | the topic |
| 12 | Topic declared in `/mviz/meta` but no messages in the bag | the topic |
| 13 | Topic present in the bag but not declared in `/mviz/meta` | the topic |
| 14 | Unknown ROS type on a declared topic | the topic |
| 15 | Catalog/stream ROS type mismatch on a topic | the topic |
| 16 | Unreadable message (object snapshot, event, TopicList, data sample) | the message |
| 17 | Event with invalid `position_kind` | the position |

Note: a position **kind or reference change between snapshots is NOT an
error** — it is legal and produces one position segment per contiguous run
(see [Virtual position topics](#virtual-position-topics)).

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
arrive per topic as binary column envelopes). Each `objects[]` entry:
`{id, label, parent, born, died, state, abstract, position_type,
position_topic, position_t_start, position_t_end, position_segments[], geometry, topics: [paths],
connections: {t, topics}}`. `GET /api/meta` returns `n_objects` / `n_topics` /
`n_events` / `n_errors` (no `n_parts`). See the
[Developer Guide](developer-guide.md#23-catalog-json) for a full example and
the browser adapter mapping (`adaptCatalog` in `js/api.js`: `rec.parts` =
objects, position topic first + connected topics).

## Producer example

The simplest producer is `missionviz.translator.write_bag(path, rec_dict)`.
Below is a minimal **working** schema-3.0 recording dict (pattern copied from
`base_rec()` in `tests/test_objects_schema.py`):

```python
from missionviz.translator import write_bag

EPOCH = "2026-01-01T00:00:00Z"

rec = {
    "name": "t", "epoch": EPOCH, "duration_s": 100.0,
    "segments": [{"name": "s1", "t_start": 0.0, "t_end": 50.0}],
    "events": [{"t": 10.0, "name": "ev", "kind": "imported"}],
    # FLAT topic catalog; paths are free-form, never under /mviz/.
    "topics": [
        {"path": "/propulsion/thrust", "name": "thrust", "type": "scalar",
         "units": "N", "frame": "", "t_start": 0.0, "t_end": 100.0,
         "series": {"t": [0.0, 50.0, 100.0], "v": [0.0, 2.2e6, 0.0]}},
        {"path": "/telecom/link", "name": "link", "type": "scalar",
         "units": "dB", "frame": "", "t_start": 0.0, "t_end": 100.0,
         "series": {"t": [0.0, 100.0], "v": [-80.0, -75.0]}},
    ],
    "objects": [
        {"id": "vehicle", "label": "Vehicle", "parent": "",
         "samples": [
             {"t": 0.0,
              "position": {"type": "ephemeris", "position": [6.4e6, 0.0, 0.0],
                           "velocity": [0.0, 7500.0, 0.0], "frame": 1,
                           "frame_id": "ecef", "object_id": "vehicle"},
              "geometry": {"type": "cylinder", "scale": [2.0, 2.0, 20.0],
                           "color": [0.8, 0.8, 0.9, 1.0]}},
             {"t": 50.0,
              "position": {"type": "ephemeris", "position": [6.5e6, 1.0e5, 0.0],
                           "velocity": [0.0, 7600.0, 0.0], "frame": 1,
                           "frame_id": "ecef", "object_id": "vehicle"}},
             {"t": 80.0, "state": 1},  # STATE_DEACTIVATED -> died = 80.0
         ],
         "connections": {"t": [0.0],
                         "topics": [["/propulsion/thrust", "/telecom/link"]]}},
        {"id": "ground", "label": "Ground", "parent": "",
         "samples": [{"t": 0.0,
                      "position": {"type": "ephemeris",
                                   "position": [6.3e6, 1.0e5, 0.0],
                                   "frame": 1, "frame_id": "ecef"},
                      "geometry": {"type": "cube", "scale": [5.0, 5.0, 3.0]}}],
         "connections": {"t": [0.0], "topics": [["/telecom/link"]]}},
        {"id": "net", "label": "Network", "parent": "vehicle",
         "samples": [{"t": 0.0}],  # abstract: no position
         "connections": {"t": [0.0], "topics": [["/telecom/link"]]}},
    ],
}

write_bag("mission.bag", rec)
```

What this demonstrates:

- **Object snapshots** on `/mviz/objects`: `vehicle` carries ephemeris
  position + a cylinder Marker, and is deactivated at T+80 s (`died = 80.0`).
- **Shared topic**: `/telecom/link` is connected to three objects
  (`vehicle`, `ground`, `net`) — it appears under each of them.
- **Abstract object**: `net` has no position (`position_topic: null`) but
  keeps its object-tree parent (`vehicle`).
- **Virtual position topic**: the reader serves
  `/mviz/objects/vehicle/position` (an `EphemerisSample` column layout).
- **Connections** are time series: `{"t": [...], "topics": [[path, ...], ...]}`
  with one path list per timestamp.

For incremental production use the append-style `Rosbag` builder
(`missionviz.translator.rosbag`, importable as `from missionviz.translator
import Rosbag`) directly — see the
[Developer Guide](developer-guide.md#25-producing-bags). Write bags
**atomically** (the builder does tmp file + `os.replace`) so the disk watcher
never reads a half-written bag.

The reverse direction also exists: `missionviz.reader.read_bag(path)` parses a
.bag back into exactly this recording-dict shape (read → write reproduces the
file byte-for-byte), and `Recording.from_bag(path)` builds the model classes —
see `generator/docs/08-generating-with-the-module.md` in the
MissionViz-Generator submodule.
