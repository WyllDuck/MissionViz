# Trajectory Messages

[Docs home](../README.md) › [Wiki index](README.md) › **Trajectory messages**

This guide explains the two trajectory message types of the recording format
**3.0-bag**: the absolute `missionviz_msgs/EphemerisSample` and the relative
`missionviz_msgs/RelativeState`. It is a user- and producer-focused companion
to the normative format reference — for the exact on-disk definitions and
envelope contract, see **[recording-format.md](../recording-format.md)**. For
the recording-side tour — objects, topics, segments, events, and
open/reload/watch — see [Recordings and watch mode](recordings-watch.md).

## Contents

1. [Purpose](#1-purpose)
2. [Absolute ephemeris — `EphemerisSample`](#2-absolute-ephemeris--ephemerissample)
3. [Relative state — `RelativeState`](#3-relative-state--relativestate)
4. [Frames and time systems](#4-frames-and-time-systems)
5. [Header stamps versus bag time](#5-header-stamps-versus-bag-time)
6. [Object, reference, and target IDs](#6-object-reference-and-target-ids)
7. [Quaternion order: browser `[w,x,y,z]` vs ROS `[x,y,z,w]`](#7-quaternion-order-browser-wxyz-vs-ros-xyzw)
8. [Producer inputs: N×3, N×4, N×36, and optional zeros](#8-producer-inputs-n3-n4-n36-and-optional-zeros)
9. [Covariance layout](#9-covariance-layout)
10. [Wire format: binary columns + JSON `string_columns`](#10-wire-format-binary-columns--json-string_columns)
11. [Decimation alignment](#11-decimation-alignment)
12. [ETag and wire version](#12-etag-and-wire-version)
13. [Browser series shapes](#13-browser-series-shapes)
14. [Absolute vs relative: who is the source of truth?](#14-absolute-vs-relative-who-is-the-source-of-truth)
15. [Producer example](#15-producer-example)
16. [Consumer example](#16-consumer-example)
17. [Troubleshooting](#17-troubleshooting)

## 1. Purpose

The object-based **3.0-bag** format separates two concerns into two message
types:

| Message | Question it answers | Role |
|---|---|---|
| `EphemerisSample` | *Where is this object, absolutely, at time t?* | Global / globe source of truth for an object's trajectory. |
| `RelativeState` | *Where is this child frame, relative to its parent, at time t?* | Local robotics/TF layer; anchors a child to a parent's absolute ephemeris. |

Both message types appear in two places:

- as **free-form data topics** under their own structure (e.g.
  `/ephemeris/vehicle`, `/tf/booster`) — never under the reserved `/mviz/`
  namespace; and
- as **module-generated position topics** under `/mviz/position/<id>` (first
  segment) and `/mviz/position/<id>/2`, `/3`, … (one per position segment) —
  stored `EphemerisSample` (absolute) or `RelativeState` (relative) series
  declared in `/mviz/meta` with a full `TopicInfo`. Each object links to its
  active position topic via `PositionRef` records on the reserved subtopic
  `/mviz/objects/<id>/position` (`Object` messages themselves carry no
  position — they are written only on state change), and the reader serves
  the generated topics through the normal windowed endpoint, so the globe and
  plots consume object position like any other topic.

The catalog reports `schema_version: "3.0-bag"`.

Typical topic layout:

```text
/mviz/meta                      latched RecordingMeta (catalog)
/mviz/events                    one Event per event
/mviz/objects                   Object snapshot time series (state changes only; no position)
/mviz/objects/<id>/topics       TopicList: the object's connected topic paths
/mviz/objects/<id>/position     PositionRef: the object's active position topic address
/mviz/position/<id>[/n]         generated position topics (EphemerisSample/RelativeState, one per segment)
/ephemeris/<id>                 missionviz_msgs/EphemerisSample (free-form path)
/tf/<id>                        missionviz_msgs/RelativeState (free-form path)
<any other path>                Float64 / String / QuaternionStamped / Float64MultiArray
```

## 2. Absolute ephemeris — `EphemerisSample`

One absolute, time-tagged state sample. It is the global/Cesium source of truth
for an object's trajectory.

```ros
std_msgs/Header header        # true data epoch; frame_id e.g. "icrf" or "ecef"
geometry_msgs/Point position  # metres in the frame named by header.frame_id
geometry_msgs/Vector3 velocity        # m/s, same frame
geometry_msgs/Vector3 acceleration    # m/s^2, same frame; zero = not provided
geometry_msgs/Quaternion orientation  # body attitude relative to `frame`; identity = not provided
float64[3] angular_velocity     # body angular velocity, rad/s; zero = not provided
float64[36] covariance          # row-major 6x6 state covariance; zero = not provided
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
string object_id              # object/frame identifier, normally the object id
```

### Field reference

| Field | Type | Units | Meaning |
|---|---|---|---|
| `header.stamp` | time | — | True data epoch of the sample. Keep it consistent with the bag timestamp (see [§5](#5-header-stamps-versus-bag-time)). |
| `header.frame_id` | string | — | Names the frame of `position`/`velocity`/`acceleration`, e.g. `"icrf"`, `"ecef"`, `"teme"`. |
| `position` | `Point` | m | Absolute position in the frame named by `header.frame_id`. |
| `velocity` | `Vector3` | m/s | Absolute velocity, same frame. |
| `acceleration` | `Vector3` | m/s² | Absolute acceleration, same frame. **All-zero means "not provided".** |
| `orientation` | `Quaternion` | — | Attitude of the object's body frame relative to `frame` (the same frame the position/velocity/acceleration vectors are expressed in). ROS order `(x,y,z,w)` on disk; `[w,x,y,z]` on the wire and in the browser (see [§7](#7-quaternion-order-browser-wxyz-vs-ros-xyzw)). **Identity (w=1) means "not provided".** |
| `angular_velocity` | `float64[3]` | rad/s | Body angular velocity. **All-zero means "not provided".** |
| `covariance` | `float64[36]` | — | Optional 6×6 state covariance, row-major (see [§9](#9-covariance-layout)). **All-zero means "not provided".** |
| `frame` | uint8 | — | Numeric frame code: `0` = ICRF, `1` = ECEF, `2` = TEME (see [§4](#4-frames-and-time-systems)). |
| `time_system` | uint8 | — | Time-scale code: `0` = UTC, `1` = TAI, `2` = GPS. |
| `center_body` | string | — | Central body, e.g. `"EARTH"`, `"MOON"`, `"SUN"`. |
| `propagator` | string | — | Free-form provenance, e.g. `"GMAT R2022a"`, `"SGP4"`. |
| `object_id` | string | — | Object/frame identifier; normally the owning object id (see [§6](#6-object-reference-and-target-ids)). |

### How the globe consumes it

- **`FRAME_ECEF` (1)** vectors map directly to Cesium Cartesian coordinates —
  no rotation needed.
- **`FRAME_ICRF` (0)** and **`FRAME_TEME` (2)** vectors are rotated to
  Earth-fixed coordinates at each sample's timestamp using Cesium's
  Earth-orientation transforms (`computeIcrfToFixedMatrix` /
  `computeTemeToFixedMatrix`).
- The browser also derives geodetic `lat`/`lon`/`alt` components per sample
  (ECEF→geodetic, or via the Cesium frame rotation for ICRF/TEME) so plots can
  show altitude/latitude channels next to the Cartesian series (see
  [§13](#13-browser-series-shapes)).
- MissionViz uses the **bag timestamp** for windowing and the **recording
  epoch** for browser time; `header.stamp` must agree with the bag timestamp
  (see [§5](#5-header-stamps-versus-bag-time)).
- The globe orients an object's model with the sample's `orientation`
  quaternion when one is provided (see [Globe and cameras](globe-cameras.md)).

![Main console with the Cesium globe and a floating 2D plot showing an altitude curve derived from an EphemerisSample series](../images/ui-overview.png)

*The demo recording in the real application. The floating plot shows an
altitude channel the browser derives from an `EphemerisSample` series (see
[§13](#13-browser-series-shapes)) next to the globe track it anchors.
Automated captures block external imagery and terrain, so the globe uses the
Bare ellipsoid. For the globe-side tour (tracks, models, layers, camera modes),
see [Globe and cameras](globe-cameras.md).*

## 3. Relative state — `RelativeState`

One local Cartesian state sample anchored to a reference object's absolute
ephemeris. It is the robotics/TF layer; it does **not** replace the absolute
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

### Field reference

| Field | Type | Units | Meaning |
|---|---|---|---|
| `header.frame_id` | string | — | Names the local parent frame the state is expressed in. |
| `reference_id` | string | — | Parent (reference) object. It must have absolute ephemeris in the bag, because the child's world pose is reconstructed from it. |
| `target_id` | string | — | Child object/frame being located. |
| `frame_type` | uint8 | — | `0` = RIC (radial/in-track/cross-track, LVLH), `1` = BODY (reference body-fixed/docking frame). |
| `position` | `float64[3]` | m | Child origin expressed in the local frame. |
| `velocity` | `float64[3]` | m/s | Child velocity in the same local frame. |
| `orientation` | `Quaternion` | — | Target attitude relative to the local frame. ROS order `(x,y,z,w)` on disk; `[w,x,y,z]` on the wire and in the browser (see [§7](#7-quaternion-order-browser-wxyz-vs-ros-xyzw)). |
| `angular_velocity` | `float64[3]` | rad/s | **All-zero means "not provided".** |
| `covariance` | `float64[36]` | — | Optional 6×6 relative-state covariance, row-major (see [§9](#9-covariance-layout)). **All-zero means "not provided".** |

### Reconstructing a child world transform (`FRAME_BODY`)

```text
q_child = q_parent ∘ q_relative
p_child = p_parent + R(q_parent) * p_relative
```

When the child also has an absolute ephemeris, that absolute position remains
the source of truth for its globe track; the relative transform supplies local
geometry and orientation, and supplies the origin of relative-only objects that
have no absolute position of their own (see
[§14](#14-absolute-vs-relative-who-is-the-source-of-truth) and the
[TF tree guide](tf-tree.md)). `FRAME_RIC` uses the reference orbit's
radial/in-track/cross-track axes; producers are responsible for publishing
coordinates in that convention.

## 4. Frames and time systems

### Absolute frame codes (`EphemerisSample.frame`)

| Code | Constant | Frame | Handling |
|---|---|---|---|
| `0` | `FRAME_ICRF` | Inertial (ICRF) | Rotated to Earth-fixed at each sample time via Cesium's ICRF→Fixed transform. |
| `1` | `FRAME_ECEF` | Earth-centered, Earth-fixed | Used directly as Cesium Cartesian coordinates. |
| `2` | `FRAME_TEME` | TLE/SGP4 true equator mean equinox | Rotated at each sample time via Cesium's TEME→Fixed transform; conversion required. |

### Time-system codes (`EphemerisSample.time_system`)

| Code | Constant | Scale |
|---|---|---|
| `0` | `TIME_UTC` | Coordinated Universal Time |
| `1` | `TIME_TAI` | International Atomic Time |
| `2` | `TIME_GPS` | GPS time |

### Relative frame types (`RelativeState.frame_type`)

| Code | Constant | Frame |
|---|---|---|
| `0` | `FRAME_RIC` | Radial / in-track / cross-track (LVLH) axes of the reference orbit. |
| `1` | `FRAME_BODY` | Reference body-fixed / docking frame. |

## 5. Header stamps versus bag time

Every sample carries two time tags, and producers must keep them consistent:

- **Bag timestamp** — the ROS bag message time. MissionViz uses it for
  **windowing** (which samples fall inside a requested `[t0, t1]` range).
- **`header.stamp`** — the message's own stamp, representing the **true data
  epoch**. The browser reconstructs absolute time from the **recording epoch**
  plus the sample's relative `t`.

If the two disagree, windowed reads and displayed times can diverge. The
`Rosbag` builder fills `header.stamp` automatically for stamped message types
unless a header is supplied, which keeps the two in sync by default.

## 6. Object, reference, and target IDs

| ID field | Message | Role |
|---|---|---|
| `object_id` | `EphemerisSample` | Identifies the object the absolute state belongs to; normally the owning object id. |
| `reference_id` | `RelativeState` | The **parent** object. Must have absolute ephemeris in the bag — the child's world pose is anchored to it. |
| `target_id` | `RelativeState` | The **child** object/frame being located relative to `reference_id`. |

These IDs — not the object tree's `parent` field — define the TF graph edges
used by the [Earth-view TF frame graph](tf-tree.md). A `RelativeState` topic whose
`reference_id` is missing cannot be used for pose reconstruction (the edge is
still listed, but unusable). When `target_id` is missing, the browser falls
back to the topic's owner object.

## 7. Quaternion order: browser `[w,x,y,z]` vs ROS `[x,y,z,w]`

Quaternion field order differs between the ROS message on disk and everything
the browser touches:

| Layer | Order | Example |
|---|---|---|
| ROS message on disk (`geometry_msgs/Quaternion`) | `(x, y, z, w)` — scalar **last** | `x=0, y=0, z=0, w=1` is identity |
| HTTP wire columns | `qw, qx, qy, qz` — scalar **first** | `qw=1, qx=0, qy=0, qz=0` is identity |
| Browser series (`series.orientation`) | `[w, x, y, z]` rows — scalar **first** | `[1, 0, 0, 0]` is identity |

The wire and browser order matches Cesium's math convention. The server
deliberately writes **w-first** columns, and `api.js` converts them into
`[w,x,y,z]` frontend rows. Code that consumes quaternion topics must not
assume `series.v`, and producers using the builder pass quaternion rows as
`[w,x,y,z]` (see [§8](#8-producer-inputs-n3-n4-n36-and-optional-zeros)).
Cesium's `Quaternion` constructor takes `(x, y, z, w)`, so browser code
converts with `new Cesium.Quaternion(q[1], q[2], q[3], q[0])`.

## 8. Producer inputs: N×3, N×4, N×36, and optional zeros

When producing bags with the append-style `Rosbag` builder, vector inputs are
plain nested lists/NumPy arrays with **one row per sample**:

| Input | Shape | Notes |
|---|---|---|
| `position`, `velocity`, `acceleration` (ephemeris) | N×3 | One `[x,y,z]` row per sample, metres / m/s / m/s². |
| `position`, `velocity`, `angular_velocity` (relative) | N×3 | One `[x,y,z]` row per sample in the local frame. |
| `orientation` (ephemeris and relative) | N×4 | One `[w,x,y,z]` row per sample (browser/wire order). |
| `angular_velocity` (ephemeris) | N×3 | One `[x,y,z]` row per sample, rad/s. |
| `covariance` (ephemeris and relative) | N×36 | One flattened 6×6 row-major row per sample (see [§9](#9-covariance-layout)). |
| Scalar metadata (`frame`, `time_system`, `frame_type`, `center_body`, `propagator`, `object_id`, `reference_id`, `target_id`, `frame_id`) | scalar or length-N | Scalars are **broadcast** across the whole series. |

Optional quantities use **zero as the "not provided" sentinel**:

- `EphemerisSample.acceleration` all-zero → not provided.
- `EphemerisSample.orientation` identity (w=1) → not provided.
- `EphemerisSample.angular_velocity` all-zero → not provided.
- `EphemerisSample.covariance` all-zero → not provided.
- `RelativeState.angular_velocity` all-zero → not provided.
- `RelativeState.covariance` all-zero → not provided.

Consumers treat these as absent rather than as a genuine zero measurement.

## 9. Covariance layout

The `covariance` field (both message types) is an optional **6×6** state
covariance, stored as 36 `float64` values in **row-major** order with the state
ordered as **[position x/y/z, velocity x/y/z]**:

```text
cov = [ row0: px·px  px·py  px·pz  px·vx  px·vy  px·vz
        row1: py·px  py·py  ...                          ...
        ...
        row5: vz·px  vz·py  vz·pz  vz·vx  vz·vy  vz·vz ]
```

So `cov[0..2]` are the position-variance row for x, `cov[6]` starts the y row,
`cov[18]` starts the `vx` row, and `cov[35]` is the `vz·vz` variance. An
all-zero matrix means "not provided". On the wire the 36 values travel as
numeric columns `cov0 … cov35`; the browser reshapes them into per-sample
36-element rows.

## 10. Wire format: binary columns + JSON `string_columns`

The two complex types use the binary envelope plus per-sample strings carried
in the JSON header:

```text
uint32 LE header_length | JSON header | raw little-endian float64 columns
```

```json
{
  "topic": "/tf/booster",
  "ros_type": "missionviz_msgs/RelativeState",
  "encoding": "bin",
  "count": 4000,
  "wire_version": 2,
  "columns": [{"name": "t", "dtype": "f8", "offset": 0, "bytes": 32000}],
  "string_columns": {
    "frame_id": ["vehicle_body"],
    "reference_id": ["vehicle"],
    "target_id": ["booster"]
  }
}
```

`string_columns` contains **one value per delivered sample** (the example above
is abbreviated — so is the `columns` list, which in practice carries every
numeric column listed below). Numeric columns are:

- **EphemerisSample:** `t, x, y, z, vx, vy, vz, ax, ay, az, qw, qx, qy, qz,
  wx, wy, wz, cov0…cov35, frame, time_system`;
  strings `frame_id, center_body, propagator, object_id`.
- **RelativeState:** `t, px, py, pz, vx, vy, vz, qw, qx, qy, qz, wx, wy, wz,
  cov0…cov35, frame_type`; strings `frame_id, reference_id, target_id`.

Per-sample strings live in the JSON header rather than the raw payload because
they are small, repetitive metadata.

## 11. Decimation alignment

Windowing and stride decimation use the **same sample indices for numeric and
string columns**. When a window exceeds `max_points`, the server selects evenly
spaced indices (`np.linspace(0, n - 1, max_points).astype(int)`) and applies
them to every column — numeric *and* string — so row *i* of `position` always
corresponds to row *i* of `reference_id`. This alignment is what makes the
browser series shapes in [§13](#13-browser-series-shapes) trustworthy.

## 12. ETag and wire version

- Complex-type responses carry **`wire_version: 2`** in the JSON header. The
  browser refuses envelopes with a wire version newer than it understands
  (> 2) instead of mis-decoding them.
- **Complex-type ETags include the wire version, ROS type, and topic**, so an
  immutable cached response can never be reused by an incompatible decoder.
  Responses also carry `Cache-Control: immutable`; a new bag produces a new
  ETag.

## 13. Browser series shapes

The browser reshapes the wire columns into these shared series objects:

```js
// EphemerisSample
{t, position: [[x,y,z]], velocity: [[x,y,z]], acceleration: [[x,y,z]],
 orientation: [[w,x,y,z]], angular_velocity: [[x,y,z]],
 covariance: [[...36]],
 frame, time_system, frame_id, center_body, propagator, object_id,
 lat, lon, alt} // derived geodetic components

// RelativeState
{t, position: [[x,y,z]], velocity: [[x,y,z]],
 orientation: [[w,x,y,z]], angular_velocity: [[x,y,z]],
 covariance: [[...36]], frame_type, frame_id, reference_id, target_id}
```

Notes:

- `position`/`velocity`/`acceleration`/`angular_velocity` are arrays of
  `[x,y,z]` rows; `orientation` is an array of `[w,x,y,z]` rows;
  `covariance` is an array of 36-element rows.
- `frame`, `time_system`, `frame_type` are per-sample numeric arrays (scalar
  metadata is broadcast to every sample).
- `frame_id`, `center_body`, `propagator`, `object_id`, `reference_id`,
  `target_id` are per-sample string arrays.
- `lat`/`lon`/`alt` on ephemeris series are **derived** geodetic components
  (ECEF→geodetic, or via Cesium frame rotation for ICRF/TEME) so plots can
  show altitude/latitude channels alongside the Cartesian series.

## 14. Absolute vs relative: who is the source of truth?

- **Absolute position remains the globe source of truth.** When a child has
  both an `EphemerisSample` position and a `RelativeState` edge, the absolute
  ephemeris wins for its globe track.
- **Relative state anchors to the absolute parent.** A `RelativeState` edge
  only makes sense because `reference_id` has an absolute ephemeris; the
  child's world pose is reconstructed as
  `p_child = p_parent + R(q_parent) * p_relative` (BODY frame).
- **Relative state supports local robotics/TF geometry.** It supplies local
  offsets and orientation, and it is what makes **relative-only objects** —
  objects with no absolute position of their own, such as the demo's
  `electronics_bay` and `antenna` — appear on the globe through their absolute
  vehicle parent. See the [TF frame graph guide](tf-tree.md) for how the graph
  is built and used.

## 15. Producer example

```python
from missionviz.translator import Rosbag

with Rosbag("mission.bag", epoch="2026-01-01T00:00:00Z") as bag:
    bag.append_series(
        "/ephemeris/vehicle", "missionviz_msgs/EphemerisSample",
        t=ts, frame=1, frame_id="ecef", time_system=0,
        position=position_xyz,        # Nx3, metres ECEF
        velocity=velocity_xyz,        # Nx3, m/s
        acceleration=accel_xyz,       # Nx3, m/s^2 (zeros = not provided)
        orientation=attitude_wxyz,    # Nx4, [w,x,y,z] (identity = not provided)
        angular_velocity=rates_xyz,  # Nx3, rad/s (zeros = not provided)
        center_body="EARTH", propagator="GMAT R2022a", object_id="vehicle",
    )
    bag.append_series(
        "/tf/servicer", "missionviz_msgs/RelativeState",
        t=ts, frame_id="client_body", frame_type=1,
        reference_id="client", target_id="servicer",
        position=relative_xyz,        # Nx3, metres in the local frame
        velocity=relative_velocity,   # Nx3, m/s
        orientation=relative_wxyz,    # Nx4, [w,x,y,z] rows
        angular_velocity=relative_rates,   # Nx3, rad/s (zeros = not provided)
        covariance=relative_covariance,    # Nx36 row-major (zeros = not provided)
    )
```

Scalar metadata is broadcast across the series. Numeric vector inputs have one
row per sample; quaternion rows are `[w,x,y,z]`. The bag is published
atomically on context exit, so watchers never read a half-written recording.

> **Note on the `frame` keyword:** for `EphemerisSample`, `frame` is the
> **numeric frame enum** (`0`/`1`/`2`) and `frame_id` is the header string;
> for `RelativeState`, `frame_id` is the header string and `frame_type` is the
> numeric enum. For the simple types (QuaternionStamped, Float64, String,
> Float64MultiArray), `frame` is the Header frame string.

## 16. Consumer example

```js
// Browser-side: series are already reshaped by api.js (loadSeries/loadAllSeries).
const ephem = topic.series;          // an EphemerisSample topic
for (let i = 0; i < ephem.t.length; i++) {
  const p = ephem.position[i];       // [x,y,z] metres, frame coded by ephem.frame[i]
  const v = ephem.velocity[i];       // [x,y,z] m/s
  const q = ephem.orientation[i];    // [w,x,y,z] body attitude (identity = not provided)
  const lla = [ephem.lat[i], ephem.lon[i], ephem.alt[i]]; // derived geodetic components
}

const rel = topic.series;            // a RelativeState topic
for (let i = 0; i < rel.t.length; i++) {
  const parent = rel.reference_id[i]; // e.g. "vehicle"
  const child  = rel.target_id[i];    // e.g. "booster"
  const q      = rel.orientation[i];  // [w,x,y,z]
  const pRel   = rel.position[i];     // [x,y,z] metres in the local frame
  // Reconstruct the child world pose (BODY frame):
  //   qChild = qParent * qRel ;  pChild = pParent + rotate(qParent, pRel)
}
```

To inspect the raw ROS messages behind any series in the UI — every
undecimated message and nested field — see
[Matrix and ROS inspection](data-inspection.md). For the full graph semantics
(interpolation, lifetime clamping, link hiding), see the
[TF frame graph guide](tf-tree.md).

![Raw topic inspector showing an ephemeris topic with every recorded EphemerisSample message and its nested fields](../images/ui-raw-topic.png)

*The raw-topic capture shows an ephemeris topic: every recorded
`EphemerisSample` message with all nested fields, undecimated.*

## 17. Troubleshooting

| Symptom | What to check |
|---|---|
| Globe track missing for an object with an ephemeris topic | Confirm the topic type is `EphemerisSample` and the series loaded; check `frame` codes (0/1/2) and that `header.frame_id` matches the data. |
| Positions look rotated/offset | ICRF (0) and TEME (2) samples are rotated at each sample time; verify the frame code matches the data you published. ECEF (1) is used directly. |
| A relative-only object has no position | Its `reference_id` parent must have an absolute position in the bag, and the relative edge must be within its active window; see [tf-tree.md](tf-tree.md#7-troubleshooting). |
| Quaternion looks wrong (90° off, or tumbling) | Check the order: ROS disk `(x,y,z,w)` vs wire/browser `[w,x,y,z]`. Producers pass `[w,x,y,z]` rows to the builder; Cesium code converts with `new Cesium.Quaternion(q[1], q[2], q[3], q[0])`. |
| Model orientation looks wrong | The globe prefers the object's own attitude quaternion (ephemeris/relative `orientation`); identity means "not provided" and the TF-graph reconstruction is used instead. |
| Strings misaligned with numbers after zoom/decimation | Numeric and string columns are decimated with identical indices; if you see misalignment, report it — it indicates a bug, not expected behavior. |
| Browser rejects a topic response | The envelope `wire_version` is newer than the browser supports (> 2); update the webapp. |
| Upload fails with a format error | The file is not a MissionViz 3.0-bag recording: the `/mviz/meta` definition must match and `/mviz/objects` must exist. Regenerate the recording with the current generator. |

For symptom-based fixes across the whole application, see
[Troubleshooting](troubleshooting.md). For the normative field, column, and
envelope definitions, continue with
**[recording-format.md](../recording-format.md)**.

---

[← Wiki index](README.md) · [Next: Earth-view TF frame graph →](tf-tree.md)
