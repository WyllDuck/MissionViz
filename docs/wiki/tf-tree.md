# Earth-View TF Frame Graph

[Docs home](../README.md) › [Wiki index](README.md) › **Earth-view TF frame graph**

MissionViz **no longer draws** the RViz-style TF overlay on the globe — no RGB
frame axes, no origin labels, no green parent-child links. The object labels
identify every object and frame instead. The underlying **frame graph** is
still built from `RelativeState` messages and is used functionally:

- **relative-position objects** — objects whose `position_type` is
  `relative_state` (no absolute series of their own, e.g. `electronics_bay`,
  `antenna`) — are drawn on the globe like any other positioned object, their
  samples composed through the graph (parent pose ∘ relative transform);
- **located events** whose position is relative to a frame are placed through
  the graph at the event time;
- the **ATC camera** (body-frame attach) samples the anchor's pose through the
  same graph, so the camera turns with the object.

For the message fields themselves, see the
[trajectory guide](trajectory.md) and the normative
[schema-v3-bag.md](../schema-v3-bag.md). For the globe-side tour — base maps,
tracks, models, camera modes, and the NED/ENU/ECEF widget — see
[Globe and cameras](globe-cameras.md).

## Contents

1. [How the frame graph is built](#1-how-the-frame-graph-is-built)
2. [Example: the demo recording's tree](#2-example-the-demo-recordings-tree)
3. [Interpolation and lifetime freezing](#3-interpolation-and-lifetime-freezing)
4. [Edge killing at separation events (`frame_edges_killed`)](#4-edge-killing-at-separation-events-frame_edges_killed)
5. [The ATC camera uses the same graph](#5-the-atc-camera-uses-the-same-graph)
6. [Demo offsets and fade](#6-demo-offsets-and-fade)
7. [Troubleshooting](#7-troubleshooting)

## 1. How the frame graph is built

The graph is driven by a pure TF graph module
(`app/static/js/plotting_tools/mapview/tf_tree.js`, node-tested in CI) with
these semantics:

- **Nodes** come from the recording's parts/objects (each is a potential
  frame).
- **Edges come only from `RelativeState` topics** — one directed edge per
  topic. `reference_id` is the parent frame, `target_id` is the child frame.
  The static `parent` metadata is the **object tree** and is **not** used for
  transform math.
- **The graph has relative data only when an edge carries a usable sample**
  (`hasRelative`): recordings whose only attitude data is `QuaternionStamped`
  TF topics still orient their models, but they get no relative reconstruction.
- **Absolute position preference with legacy fallback:** each node's absolute
  pose is resolved by preferring its `EphemerisSample` topic and falling back
  to the legacy `position_lla` (NavSatFix) topic. This absolute pose is the
  **source of truth** whenever it exists.
- **Relative reconstruction:** when a node has no absolute position, its
  origin is reconstructed through its incoming relative edge:
  `p_child = p_parent + R(q_parent) * p_relative`, and its orientation as
  `q_child = q_parent ∘ q_relative`. This is what makes **TF-only frames**
  work.
- **TF-only `electronics_bay` and `antenna` reconstruction:** both demo
  objects deliberately have *no* absolute ephemeris or legacy position. Each
  origin is reconstructed through its direct `RelativeState` edge from the
  absolute `vehicle` parent, so neither needs an absolute topic of its own.
- If `target_id` metadata is missing, the edge's child defaults to the topic's
  owner part. An edge with a missing `reference_id` cannot be used for pose
  reconstruction.
- Cycles, self-edges, and missing parents are guarded: the offending edge is
  skipped rather than throwing.

## 2. Example: the demo recording's tree

The demo (invented ascent + orbital coast) builds this tree from its
`RelativeState` topics (all edges are body-frame with parent `vehicle`):

```text
vehicle                (absolute ECEF ephemeris — root reference)
├── electronics_bay    (TF-only: no absolute topic; fixed [0,0,6] m offset)
├── antenna            (TF-only: no absolute topic; fixed [0,0,7.5] m offset)
├── booster            (absolute ephemeris + relative edge; edge killed at 152 s)
├── fairing_a          (absolute ephemeris + relative edge; edge killed at 200 s)
├── fairing_b          (absolute ephemeris + relative edge; edge killed at 200 s)
├── kick_stage         (born 460 s; edge killed at 520 s)
└── satellite          (absolute ephemeris + relative edge; edge killed at 520 s)
```

Small physical offsets in the demo data keep the relative series meaningful
(see [§6](#6-demo-offsets-and-fade)).

## 3. Interpolation and lifetime freezing

Pose sampling between recorded samples behaves as follows:

- **Position** interpolates **linearly** between the bracketing samples.
- **Orientation** interpolates with a **normalized shortest-path slerp**
  between the bracketing quaternion samples.
- Evaluating **outside a series' sample range freezes at the nearest end
  sample** — the pose holds at the first/last sample instead of extrapolating.
- **Lifetime freezing:** each node's evaluation time is clamped to its own
  `[born, died]` lifetime, so dead or not-yet-born frames freeze consistently
  (a separated booster remains followable at its last sample).

## 4. Edge killing at separation events (`frame_edges_killed`)

Event payloads can carry a `frame_edges_killed` list, e.g.:

```json
{"frame_edges_killed": ["body:booster->vehicle"]}
```

The `body:<child>-><parent>` convention marks the left side as the child
frame. When such an event occurs:

- the matching **edge becomes inactive from the kill time onward** (at the
  kill time it is already inactive) — `edgeActive` returns false;
- the **recorded relative measurements remain valid** — killing an edge does
  not erase the measurement, and pose reconstruction through that edge
  continues to work after the kill.

In the demo, edges are killed at:

| Time | Event | Edges killed |
|---|---|---|
| 152 s | staging | `booster → vehicle` |
| 200 s | fairing separation | `fairing_a → vehicle`, `fairing_b → vehicle` |
| 520 s | SECO / separations | `satellite → vehicle`, `kick_stage → vehicle` |

An edge is **active** only while the time is inside the topic's
`[t_start, t_end]` window, inside the child's `[born, died]` lifetime, and
strictly before any kill time.

## 5. The ATC camera uses the same graph

The globe's **Attach (ATC)** camera mode — which rigidly attaches the camera
to the anchor's body frame — reads its orientation from the **same TF graph**:
when the recording has relative-state data, the attach mode samples the
anchor's pose through the graph (schema-2 poses are already absolute ECEF
orientations, so they are not composed with ENU a second time). Recordings
without relative-state topics retain the older ENU∘TF path. This keeps the
camera consistent with the object poses. See
[Globe and cameras](globe-cameras.md) for all camera modes.

## 6. Demo offsets and fade

To keep the relative series meaningful, the demo applies small **body-frame
offsets** to child trajectories, held through each edge's kill time and then
**faded linearly to zero over 5 s**, so the adjusted absolute trajectories join
the legacy independent ones smoothly:

| Child | Offset (parent body frame) | Held through | Faded out by |
|---|---|---|---|
| `booster` | `[0, 0, −18]` m | 152 s (staging) | 157 s |
| `fairing_a` | `[3, 0, 4]` m | 200 s | 205 s |
| `fairing_b` | `[−3, 0, 4]` m | 200 s | 205 s |
| `kick_stage` | `[0, 0, −8]` m | 520 s (SECO) | 525 s |
| `satellite` | `[0, 0, 8]` m | 520 s | 525 s |
| `electronics_bay` | `[0, 0, 6]` m (fixed, TF-only) | — | — (no fade) |
| `antenna` | `[0, 0, 7.5]` m in the vehicle body (fixed, TF-only; 1.5 m above the bay) | — | — (no fade) |

Positioned children's relative series are computed from the adjusted absolute
trajectories, so they remain valid before *and* after the edge kill. The two
TF-only edges instead store constant local transforms referenced directly to
the absolute vehicle parent.

## 7. Troubleshooting

| Symptom | What to check |
|---|---|
| **A relative/TF-only object has no position** | Its `reference_id` parent must have an absolute position in the bag, and the relative edge must be inside its active window; check `reference_id`/`target_id` in the topic (see the [trajectory guide](trajectory.md#6-object-reference-and-target-ids)). |
| **An object jumps at a separation event** | Expected: kill events deactivate the edge (`edgeActive`) but do not erase measurements; objects with their own absolute position keep following their ephemeris. |
| **Camera attach (ATC) looks wrong** | Attach samples the anchor's pose through the graph when relative data exists; check the anchor has a usable pose at the current time and re-engage the mode from the view you want to keep. |
| **A located event appears at the wrong place** | Relative event positions are resolved through the graph at the event time (`"earth"` = ECEF origin); check the event's `position_kind` and reference frame. |
| **A TF-only object vanishes after its parent's lifetime** | Evaluation time is clamped to each node's `[born, died]` lifetime; a dead parent freezes at its last sample, so the child holds position instead of extrapolating. |

For symptom-based fixes across the whole application, see
[Troubleshooting](troubleshooting.md). For the message-level detail behind the
graph, see the [trajectory guide](trajectory.md); for the normative format, see
[schema-v3-bag.md](../schema-v3-bag.md).

---

[← Trajectory messages](trajectory.md) · [Wiki index](README.md) · [Next: Compact timeline & time UX →](compact-time.md)
