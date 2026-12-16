# MissionViz Recording Schema v1.0 — ROS1 `.bag`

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
  Float64 `t,v`; String → small JSON). Responses carry `ETag` + `Cache-Control: immutable`.
- `POST /api/recording?filename=x.bag` — raw-body upload swaps the active recording.

## Demo data

`python scripts/make_bag.py` → `data/recordings/invented-ascent-multipart.bag`
(invented ascent + staging + SECO + ~1.1 orbits, 10 parts, 48 topics, 13 events).
