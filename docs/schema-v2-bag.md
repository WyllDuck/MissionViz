# MissionViz Recording Schema v2.0 — trajectory and TF messages

Schema **2.0-bag** adds absolute and relative trajectory messages while keeping
the ROS1 bag container, existing metadata messages, legacy topic types, and
legacy binary envelopes intact. A recording is still one `#ROSBAG V2.0` file,
normally with lz4 chunks, read and written with pure-Python `rosbags`.

The catalog reports `schema_version: "2.0-bag"` when an
`EphemerisSample` or `RelativeState` topic is present; otherwise it reports
`1.0-bag`. The version is derived from the topic types so the existing
`RecordingMeta` and `TopicInfo` ROS definitions — and therefore old bag MD5s —
do not change.

## New messages

### `missionviz_msgs/EphemerisSample`

One absolute, time-tagged state sample. It is the global/Cesium source of truth
for an object's trajectory.

```ros
std_msgs/Header header        # true data epoch; frame_id e.g. "icrf" or "ecef"
geometry_msgs/Point position  # metres in the frame named by header.frame_id
geometry_msgs/Vector3 velocity        # m/s, same frame
geometry_msgs/Vector3 acceleration    # m/s^2, same frame; zero = not provided
uint8 FRAME_ICRF = 0          # inertial; Cesium INERTIAL
uint8 FRAME_ECEF = 1          # Earth-fixed; Cesium FIXED
uint8 FRAME_TEME = 2          # TLE/SGP4 frame; conversion required
uint8 frame
uint8 TIME_UTC = 0
uint8 TIME_TAI = 1
uint8 TIME_GPS = 2
uint8 time_system
string center_body            # "EARTH", "MOON", "SUN", ...
string propagator             # e.g. "BASILISK 2.13", "GMAT R2022a", "SGP4"
string object_id              # object/frame identifier, normally the Part.id
```

`FRAME_ECEF` vectors map directly to Cesium Cartesian coordinates. ICRF and
TEME vectors are rotated to Earth-fixed coordinates at each sample's timestamp
with Cesium's Earth-orientation transforms. Producers must keep the bag
timestamp and `header.stamp` consistent: MissionViz uses the bag timestamp for
windowing and the recording epoch for browser time.

### `missionviz_msgs/RelativeState`

One local Cartesian state sample anchored to a reference object's absolute
ephemeris. It is the robotics/TF layer; it does not replace the absolute
reference state.

```ros
std_msgs/Header header          # frame_id names the local parent frame
string reference_id             # parent object; must have absolute ephemeris in the bag
string target_id                # child object/frame being located
uint8 FRAME_RIC = 0             # radial/in-track/cross-track (LVLH)
uint8 FRAME_BODY = 1            # reference body-fixed/docking frame
uint8 frame_type
float64[3] position             # metres in the local frame
float64[3] velocity             # m/s in the same local frame
geometry_msgs/Quaternion orientation  # target attitude relative to local frame
float64[3] angular_velocity     # rad/s; zero = not provided
float64[36] covariance          # optional 6x6 relative-state covariance
```

The covariance is row-major in `[position x/y/z, velocity x/y/z]` order; an
all-zero matrix means “not provided”. ROS quaternion fields are `(x,y,z,w)` on
disk. The HTTP wire and browser use `[w,x,y,z]`, matching Cesium and the legacy
MissionViz quaternion path.

For `FRAME_BODY`, a child world transform is reconstructed as:

```text
q_child = q_parent ∘ q_relative
p_child = p_parent + R(q_parent) * p_relative
```

When the child also has an absolute ephemeris, that absolute position remains
the source of truth for its globe track. The relative transform supplies local
geometry and orientation, and supplies the origin of TF-only frames that have
no absolute topic. `FRAME_RIC` uses the reference orbit's radial/in-track/
cross-track axes; producers are responsible for publishing coordinates in that
convention.

## Matrix constants (`std_msgs/Float64MultiArray`)

Matrix-valued constants use the standard ROS1 `std_msgs/Float64MultiArray`; no
custom message definition or ROS installation is required. Catalog entries have
`type: "matrix"`. Exactly two layout dimensions describe a rectangular,
row-major matrix, and `data_offset` is honored when reading.

ROS provides one label string per **dimension**, not one per row/column.
MissionViz therefore uses an optional namespaced JSON convention in those two
strings to preserve table labels without changing the numeric ROS payload:

```text
dim[0] = {label: "mviz-row-labels:[\"x\",\"y\",\"z\"]", size: 3, stride: 9}
dim[1] = {label: "mviz-column-labels:[\"x\",\"y\",\"z\"]", size: 3, stride: 3}
data_offset = 0
data = [0.32, 0.01, 0.0, 0.01, 0.28, 0.02, 0.0, 0.02, 0.24]
```

Other ROS consumers can ignore the label strings and read the values normally.
Unlabeled matrices use the plain dimension labels `rows` and `columns`.

The browser receives a JSON envelope (matrices are ragged nested values, not
flat binary columns) with this shape:

```js
{
  t: [0.0],
  v: [[[0.32, 0.01, 0.0], [0.01, 0.28, 0.02], [0.0, 0.02, 0.24]]],
  row_labels: [["x", "y", "z"]],
  column_labels: [["x", "y", "z"]]
}
```

`v[i]` is one complete 2-D matrix. Window decimation selects whole samples and
applies the same indices to values and labels. Matrix topics are displayed as
labeled tables and raw ROS text; they are not ordinary scalar plot inputs.

```python
bag.append_series(
    "/mviz/vehicle/aero/Cd", "std_msgs/Float64MultiArray",
    t=[0.0],
    v=[[[0.32, 0.01, 0.0], [0.01, 0.28, 0.02], [0.0, 0.02, 0.24]]],
    row_labels=[["x", "y", "z"]],
    column_labels=[["x", "y", "z"]],
)
```

A single vector/matrix broadcasts across timestamps. A 3-D array or ragged list
supplies one matrix per sample; labels can be common flat lists or per-sample
lists. The committed demo's `/mviz/vehicle/aero/Cd` and `aero/Cm` are labeled
3×3 body-frame examples; their catalog entries retain `frame="body"`.

## Topics and demo data

```text
/mviz/meta                      latched RecordingMeta (unchanged ROS definition)
/mviz/events                    one Event per event (optional location: position_kind + ephemeris/relative)
/mviz/<part>/ephemeris          missionviz_msgs/EphemerisSample
/mviz/<part>/relative_state     missionviz_msgs/RelativeState
/mviz/<part>/<legacy topic>     NavSatFix / QuaternionStamped / Float64 / String
```

The schema-2 demo includes nine absolute ephemeris topics and seven
relative-state topics alongside its compatibility topics. `electronics_bay` and
`antenna` deliberately have no absolute ephemeris: their origins are reconstructed
through direct `RelativeState` edges from the absolute `vehicle` parent, so both
appear as TF frames without requiring a 3D model or absolute topic.

The demo uses ECEF absolute states and body-frame relative transforms. Small
physical offsets make attached parent-child links visible. Existing
`frame_edges_killed` event payloads control **link visibility** at staging,
fairing separation, and SECO. Relative measurements remain valid for frame
pose reconstruction after a link is hidden; hiding a link does not erase the
recorded measurement.

### Event locations

An event may carry a location, assigned as one of the two position messages
(`missionviz_msgs/EphemerisSample` for an absolute Cartesian state, or
`missionviz_msgs/RelativeState` for a local position in a TF reference frame):

```text
uint8 position_kind          # 0 = none, 1 = ephemeris, 2 = relative
missionviz_msgs/EphemerisSample ephemeris
missionviz_msgs/RelativeState relative
```

In the recording dict / `bagio.write_bag`, set `ev["position"]` to
`{"type": "ephemeris", "position": [x,y,z], "frame": 1, ...}` or
`{"type": "relative", "reference_id": ..., "position": [...], "orientation": [w,x,y,z], ...}`.
The catalog (`GET /api/recording`) exposes it as `events[].position`; bags written
before these fields existed still load (the reader falls back to the v1 Event
definition on a size mismatch). The 3D view places located events (relative ones
are resolved through the TF graph at the event time); the 3D plots and the globe
event trees let you choose which events are visualized.

Legacy `position` and `TF` topics remain in the demo as compatibility views for
older plots, fallback renderers, and schema-1 consumers. New globe rendering
prefers `ephemeris` when available and falls back to `position_lla`.

## HTTP wire format

Legacy envelopes are unchanged. The two complex types use the existing binary
envelope plus per-sample strings in the JSON header:

```text
uint32 LE header_length | JSON header | raw little-endian float64 columns
```

```json
{
  "topic": "/mviz/vehicle/relative_state",
  "ros_type": "missionviz_msgs/RelativeState",
  "encoding": "bin",
  "count": 4000,
  "columns": [{"name": "t", "dtype": "f8", "offset": 0, "bytes": 32000}],
  "string_columns": {
    "frame_id": ["vehicle_body"],
    "reference_id": ["vehicle"],
    "target_id": ["booster"]
  }
}
```

`string_columns` contains one value per delivered sample (the example above is
abbreviated). Windowing and stride decimation use the same sample indices for
numeric and string columns. ETags include the topic, ROS type, and wire version
so immutable responses cannot be reused by an incompatible decoder.

Numeric columns are:

- **EphemerisSample:** `t,x,y,z,vx,vy,vz,ax,ay,az,frame,time_system`; strings
  `frame_id,center_body,propagator,object_id`.
- **RelativeState:** `t,px,py,pz,vx,vy,vz,qw,qx,qy,qz,wx,wy,wz,cov0…cov35,
  frame_type`; strings `frame_id,reference_id,target_id`.

The browser reshapes these into:

```js
// EphemerisSample
{t, position: [[x,y,z]], velocity: [[x,y,z]], acceleration: [[x,y,z]],
 frame, time_system, frame_id, center_body, propagator, object_id,
 lat, lon, alt} // derived compatibility components

// RelativeState
{t, position: [[x,y,z]], velocity: [[x,y,z]],
 orientation: [[w,x,y,z]], angular_velocity: [[x,y,z]],
 covariance: [[...36]], frame_type, frame_id, reference_id, target_id}
```

## Raw ROS message inspection

Two on-demand JSON routes read the bag directly, independently of the decimated
plot series:

- `GET /api/topic-text/{path}` returns `{topic, ros_type, count, text}` with every
  sample and all nested fields in deterministic rostopic-echo-like plain text.
- `GET /api/topic-message/{path}?t=<seconds>` returns one complete sample whose
  bag timestamp matches `t` within 1.1 µs, or 404 when no sample matches.

The timeline's individual sample dots select exactly one message through the
second route. The settings panel shows the result in a read-only plain-text
area, supporting both full-message copy and native partial-text selection. The
topic inspector can also open a named raw tab using the first route. Raw text is
never persisted in view configs.

## Producing bags

```python
from missionviz_msgs import Rosbag

with Rosbag("mission.bag", epoch="2026-01-01T00:00:00Z") as bag:
    bag.append_series(
        "/mviz/vehicle/ephemeris", "missionviz_msgs/EphemerisSample",
        t=ts, frame=1, frame_id="ecef", time_system=0,
        position=position_xyz, velocity=velocity_xyz, acceleration=accel_xyz,
        center_body="EARTH", propagator="GMAT R2022a", object_id="vehicle",
    )
    bag.append_series(
        "/mviz/servicer/relative_state", "missionviz_msgs/RelativeState",
        t=ts, frame="client_body", frame_type=1,
        reference_id="client", target_id="servicer",
        position=relative_xyz, velocity=relative_velocity,
        orientation=relative_wxyz, angular_velocity=relative_rates,
        covariance=relative_covariance,
    )
```

Scalar metadata is broadcast across the series. Numeric vector inputs have one
row per sample; quaternion rows are `[w,x,y,z]`. The bag is published
atomically on context exit, so watchers never read a half-written recording.

See [schema v1.0-bag](schema-v1-bag.md) for the legacy topic and envelope
reference, which remains supported.
