# MissionViz Recording Schema v1.0 — ROS1 `.bag`

> **Legacy reference:** schema 2.0-bag adds `EphemerisSample` and
> `RelativeState`; see [schema v2.0-bag](schema-v2-bag.md). Version 1.0 bags and
> their envelopes remain fully supported.

Supersedes the planning-era schema-v0 (HDF5) and the v0.1-mvp JSON. A recording
is a single **ROS1 bag file** (`#ROSBAG V2.0`, lz4 chunks), read and written with
the pure-Python [`rosbags`](https://pypi.org/project/rosbags/) library — no ROS
installation required. Standard tools (`rosbag info`, RViz) can open the files
if ROS is available; the custom types live in `missionviz_msgs/msg/*.msg`.

## Topics

```
/mviz/meta                 missionviz_msgs/RecordingMeta   (latched — rostopic pub -l style)
/mviz/events               one missionviz_msgs/Event per mission event
/mviz/<part>/<topic>        typed series, one message per sample (header.stamp = epoch + t)
```

Series types map to standard ROS1 messages (RViz-display compatible):

| MissionViz topic kind | ROS1 type | payload |
|---|---|---|
| `position` | `sensor_msgs/NavSatFix` | latitude/longitude/altitude (deg, deg, m) |
| `TF` | `geometry_msgs/QuaternionStamped` | quaternion in ROS (x,y,z,w) order; UI uses [w,x,y,z] rows |
| scalars | `std_msgs/Float64` | data |
| text / const | `std_msgs/String` | data |
| matrix constants | `std_msgs/Float64MultiArray` | two-dimensional row-major values + optional MissionViz row/column labels (see schema v2) |

Extra per-topic metadata (units, frame, lifetime, `const`, `interp: "step"`,
`max_points`) lives in the latched `TopicInfo[]` inside `RecordingMeta`
— this is the `rostopic info` catalog.

## missionviz_msgs messages

```
RecordingMeta: header, name, epoch (ISO-8601 UTC), duration_s, Part[] parts, Segment[] segments, TopicInfo[] topics
Part:          id, label, parent ("" = root), born, died (-1 = alive), Model model
Model:         kind ("" = no 3D model), body_length, body_radius, nose_length, width, depth,
               height, panel_span, deck_height, antenna, engines, fins, legs
Segment:       name, t_start, t_end          (s since epoch; may overlap)
TopicInfo:     topic (full path), part_id, name, ros_type, units, frame,
               t_start, t_end, const, interp, max_points
Event:         header, t, name, kind, payload_json
```

## Server mapping (app/bagstore.py, app/encode.py)

- `GET /api/recording` — catalog built from the bag connections + RecordingMeta (JSON, no series).
- `GET /api/topics/<path>?t0&t1&max_points` — windowed `rosbags` read, server-side stride
  decimation, binary envelope: `uint32 LE header_len | JSON header | raw LE float64 columns`
  (columns per type: NavSatFix `t,lat,lon,alt`; QuaternionStamped `t,w,x,y,z`;
  Float64 `t,v`; String and Float64MultiArray → small JSON). Responses carry `ETag` + `Cache-Control: immutable`.
- `GET /api/topic-text/<path>` — every undecimated message as full ROS text.
- `GET /api/topic-message/<path>?t=<s>` — one complete message at an exact bag time.
- `POST /api/recording?filename=x.bag` — raw-body upload swaps the active recording.

## Demo data

The demo generator lives in the [MissionViz-Generator](https://github.com/WyllDuck/MissionViz-Generator)
submodule. From the app root, run `git submodule update --init generator` followed by
`python generator/cases/launch/make_bag.py` → `generator/cases/launch/invented-ascent-multipart.bag`
(invented ascent + staging + SECO + ~1.1 orbits). The original schema-1 demo had
10 parts, 48 topics, and 13 events; the current schema-2 demo adds trajectory/TF
topics as described in [schema v2.0-bag](schema-v2-bag.md). The prebuilt bag
remains in the app; the generator uses the app's core `missionviz_msgs` package.

## Producing bags (append-style API)

`missionviz_msgs/rosbag.py` provides the `Rosbag` builder for notebooks/producers —
append messages as they are computed; the file is materialized atomically on close:

```python
from missionviz_msgs import Rosbag

with Rosbag("out.bag", epoch="2026-01-01T00:00:00Z") as bag:
    bag.append("/mviz/meta", t=0.0, latching=True,
               msg_type="missionviz_msgs/RecordingMeta",
               fields={"name": "demo", "epoch": "2026-01-01T00:00:00Z",
                       "duration_s": 600.0, "parts": [...], "segments": [...], "topics": [...]})
    bag.append("/mviz/events", t=12.0, msg_type="missionviz_msgs/Event",
               fields={"t": 12.0, "name": "liftoff", "kind": "imported", "payload_json": "{}"})
    bag.append_series("/mviz/vehicle/speed", "std_msgs/Float64", t=ts, v=values)
    # one sample at a time: bag.append("/mviz/vehicle/speed", t=t, msg_type="std_msgs/Float64", fields={"data": v})
```

`t` is seconds since the recording epoch; `header.stamp` is auto-filled for
stamped message types; `latching=True` marks the connection latched. Write to
`<name>.bag.tmp` + `os.replace` (what the builder does) so watchers never read a
partial bag. `bagio.write_bag(path, rec_dict)` is the dict-style convenience
wrapper built on the same builder.

## Live reload

The server polls the active bag (`app/watcher.py`, md5/mtime/size every 2 s). On
change it re-opens the bag and broadcasts a diff over `GET /api/watch` (SSE
`event: bag`): added/removed topics and per-topic `t0`/`t1`/message-count
changes. `POST /api/reload` forces a re-read now (the webapp's ⟳ button); the
auto-refresh toggle swaps the new data into the running page in place on change.
