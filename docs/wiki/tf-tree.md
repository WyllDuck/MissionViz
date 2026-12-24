# Earth-View TF Tree

[Docs home](../README.md) › [Wiki index](README.md) › **Earth-view TF tree**

This guide explains the RViz-style **TF tree overlay** on the MissionViz Cesium
globe: coordinate-frame axes, parent-child links, how the underlying frame
graph is built from `RelativeState` messages, and what to check when nothing
appears. For the message fields themselves, see the
[trajectory guide](trajectory.md) and the normative
[schema-v2-bag.md](../schema-v2-bag.md). For the globe-side tour — base maps,
tracks, models, camera modes, and the NED/ENU/ECEF widget — see
[Globe and cameras](globe-cameras.md).

## Contents

1. [What the TF tree shows](#1-what-the-tf-tree-shows)
2. [Enabling it: three synchronized controls](#2-enabling-it-three-synchronized-controls)
3. [Controls at a glance](#3-controls-at-a-glance)
4. [Persisted settings](#4-persisted-settings)
5. [What you see: axes and links](#5-what-you-see-axes-and-links)
6. [How the frame graph is built](#6-how-the-frame-graph-is-built)
7. [Example: the demo recording's tree](#7-example-the-demo-recordings-tree)
8. [Interpolation and lifetime freezing](#8-interpolation-and-lifetime-freezing)
9. [Link hiding at separation events (`frame_edges_killed`)](#9-link-hiding-at-separation-events-frame_edges_killed)
10. [The ATC camera uses the same graph](#10-the-atc-camera-uses-the-same-graph)
11. [Demo offsets and fade](#11-demo-offsets-and-fade)
12. [Fallback renderer limitation](#12-fallback-renderer-limitation)
13. [Troubleshooting](#13-troubleshooting)

## 1. What the TF tree shows

When enabled, every available frame gets:

- an **origin label** with the frame name;
- **X/Y/Z axes** — red / green / blue — drawn from the frame origin with
  arrowheads and per-axis labels;
- **parent-child links** — bright green segments with a soft glow — connecting
  each child frame to its parent while the corresponding `RelativeState` edge
  is active.

The overlay is computed from the recording's data, not from static metadata:
positions come from absolute ephemerides (preferred) or legacy NavSatFix
fallbacks, and the tree edges come from `RelativeState` topics.

## 2. Enabling it: three synchronized controls

The same master switch is reachable from three places, and they stay in sync:

| Control | Location | Scope |
|---|---|---|
| **General → Display → TF tree (axes + links)** checkbox | Right settings panel (Settings → General settings) | Persisted **master** switch for the whole app. |
| **View → TF tree (axes + green links)** menu item | Top menu bar | Same persisted master switch. |
| **Frames** chip | Bottom-center chip row of each globe pane (beside Labels / Traces / Points) | **Per-pane secondary filter.** The pane only shows frames when the master switch is on *and* this chip is active. Clicking it while the master switch is off turns the master switch on (and syncs General, View, and every pane chip). |

The exact visibility rule is a three-part AND — **master switch AND per-pane
chip AND part visibility**:

- a **frame** is drawn only when the master switch is on, the pane's Frames
  chip is active, **and** its part's show-on-globe checkbox (timeline part row)
  is checked;
- a **link** is drawn only when the master switch is on, the pane's Frames
  chip is active, **and both endpoint parts** are visible.

The master switch and the axis/link dimensions default to off / 100 m / 4 px;
the per-pane Frames chip defaults to active, so turning the master switch on is
enough to see the overlay in every globe pane. The Frames chip lets you hide
the overlay in one pane without affecting others.

## 3. Controls at a glance

| Control | Where | Effect |
|---|---|---|
| TF tree master checkbox | General → Display | Turns all TF axes + links on/off app-wide; persisted. |
| TF tree menu item | View menu | Same master switch, with a checkmark. |
| Frames chip | Each globe pane's chip row | Per-pane filter for the overlay. |
| Axis length (m) | General → Display, next to the checkbox | Length of each X/Y/Z axis in metres (default 100, minimum 0.1). |
| Link width (px) | General → Display, next to the checkbox | Width of the green link core in pixels (default 4, minimum 1); the glow scales with it. |
| Part show-on-globe checkbox | Each part row in the timeline | Hides the part's frames and links along with the rest of its globe entities. |

![Settings panel Display section showing the TF tree (axes + links) master checkbox with the TF display axes-length and link-width fields, and the globe pane chip row with the Frames chip beside Labels, Traces, and Points](../images/ui-overview.png)

*The master switch and its dimension fields live in the Settings panel's
Display section (right); the per-pane **Frames** chip sits in each globe
pane's bottom-center chip row. Automated captures block external imagery and
terrain, so the globe uses the Bare ellipsoid.*

## 4. Persisted settings

Three browser `localStorage` keys remember your preferences across sessions:

| Key | Meaning | Default |
|---|---|---|
| `mviz-tf-tree` | Master TF-tree switch (`"1"` / `"0"`). | off (`"0"`) |
| `mviz-tf-axis` | Axis length in metres. | `100` |
| `mviz-tf-link-width` | Link core width in pixels. | `4` |

These are browser-local UI preferences — they do not modify the recording.
Clearing site data resets them. Note that **part visibility** (the timeline
show-on-globe checkboxes) and per-part **trace toggles** are session-only:
they are not persisted and reset on reload — only the three keys above survive.

## 5. What you see: axes and links

![Cesium globe with the TF tree overlay enabled, showing RGB frame axes with labels and green parent-child links on the demo vehicle](../images/ui-globe-tf.png)

*The overlay on the demo recording: per-frame RGB axes with origin labels and
the green parent-child links drawn between frame origins.*

### Frame axes

Each frame origin carries three axes:

| Axis | Color | Drawn as |
|---|---|---|
| X | Red (`#ff3838`) | Line + cone arrowhead + "X" label at the tip |
| Y | Green (`#35f46a`) | Line + cone arrowhead + "Y" label at the tip |
| Z | Blue (`#4385ff`) | Line + cone arrowhead + "Z" label at the tip |

- Axis length is the configurable **Axis length (m)** value (default 100 m).
- Arrowhead size scales with the axis length (about 18% of it, with a minimum).
- The **frame name** is drawn as a label at the origin, slightly above it.
- Axes are drawn with a faded "behind terrain" material so they remain partly
  visible through the globe.

### Parent-child links

Active `RelativeState` edges are drawn as **bright green** (`#00ff66`)
segments between the parent and child frame origins:

- a solid **core** line whose width is the **Link width (px)** setting;
- a wider, translucent **glow** line behind it (about 3× the core width plus a
  margin) for visibility at a distance.

A link is drawn only while its edge is **active** (see
[§9](#9-link-hiding-at-separation-events-frame_edges_killed)) and both endpoint
frames have resolvable, non-coincident positions.

## 6. How the frame graph is built

The overlay is driven by a pure TF graph module
(`app/static/js/plotting_tools/mapview/tf_tree.js`, node-tested in CI) with
these semantics:

- **Nodes** come from the recording's parts (each part is a potential frame).
- **Edges come only from `RelativeState` topics** — one directed edge per
  topic. `reference_id` is the parent frame, `target_id` is the child frame.
  The static `Part.parent` metadata is **not** used for transform math.
- **The overlay exists only when the graph has relative data:** if no
  `RelativeState` edge carries a usable sample, no TF axes or links are built
  at all — even with the master switch on. Legacy recordings whose only
  attitude data is `QuaternionStamped` TF topics still orient their models,
  but they do not get the tree overlay.
- **Absolute ephemeris preference with NavSatFix fallback:** each node's
  absolute pose is resolved by preferring its `EphemerisSample` topic and
  falling back to the legacy `position_lla` (NavSatFix) topic. This absolute
  pose is the **source of truth** whenever it exists.
- **Relative reconstruction:** when a node has no absolute position, its origin
  is reconstructed through its incoming relative edge:
  `p_child = p_parent + R(q_parent) * p_relative`, and its orientation as
  `q_child = q_parent ∘ q_relative`. This is what makes **TF-only frames**
  work.
- **TF-only `electronics_bay` and `antenna` reconstruction:** both demo parts
  deliberately have *no* absolute ephemeris or legacy position. Each origin is
  reconstructed through its direct `RelativeState` edge from the absolute
  `vehicle` parent, so neither frame needs an absolute topic of its own.
- If `target_id` metadata is missing, the edge's child defaults to the topic's
  owner part. An edge with a missing `reference_id` cannot be used for pose
  reconstruction.
- Cycles, self-edges, and missing parents are guarded: the offending edge is
  skipped rather than throwing.

The environment anchor part `earth` is excluded from the drawn overlay (it is
not a vehicle TF frame), and links touching it are not drawn.

## 7. Example: the demo recording's tree

The schema-2 demo (invented ascent + orbital coast) builds this tree from its
`RelativeState` topics (all edges are body-frame with parent `vehicle`):

```text
vehicle                (absolute ECEF ephemeris — root reference)
├── electronics_bay    (TF-only: no absolute topic; fixed [0,0,6] m offset)
├── antenna            (TF-only: no absolute topic; fixed [0,0,7.5] m offset)
├── booster            (absolute ephemeris + relative edge; link killed at 152 s)
├── fairing_a          (absolute ephemeris + relative edge; link killed at 200 s)
├── fairing_b          (absolute ephemeris + relative edge; link killed at 200 s)
├── kick_stage         (born 460 s; link killed at 520 s)
└── satellite          (absolute ephemeris + relative edge; link killed at 520 s)
```

Small physical offsets in the demo data make the parent-child links visible
(see [§11](#11-demo-offsets-and-fade)).

## 8. Interpolation and lifetime freezing

Pose sampling between recorded samples behaves as follows:

- **Position** interpolates **linearly** between the bracketing samples.
- **Orientation** interpolates with a **normalized shortest-path slerp**
  between the bracketing quaternion samples.
- Evaluating **outside a series' sample range freezes at the nearest end
  sample** — the pose holds at the first/last sample instead of extrapolating.
- **Lifetime freezing:** each node's evaluation time is clamped to its own
  `[born, died]` lifetime, so dead or not-yet-born frames freeze consistently
  (a separated booster remains followable at its last sample).

## 9. Link hiding at separation events (`frame_edges_killed`)

Event payloads can carry a `frame_edges_killed` list, e.g.:

```json
{"frame_edges_killed": ["body:booster->vehicle"]}
```

The `body:<child>-><parent>` convention marks the left side as the child
frame. When such an event occurs:

- the matching **link is hidden from the kill time onward** (at the kill time
  the link is already gone);
- the **recorded relative measurements remain valid** — hiding a link does not
  erase the measurement, and pose reconstruction through that edge continues
  to work after the kill.

In the demo, links are hidden at:

| Time | Event | Links hidden |
|---|---|---|
| 152 s | staging | `booster → vehicle` |
| 200 s | fairing separation | `fairing_a → vehicle`, `fairing_b → vehicle` |
| 520 s | SECO / separations | `satellite → vehicle`, `kick_stage → vehicle` |

An edge is **active** (and its link drawn) only while the time is inside the
topic's `[t_start, t_end]` window, inside the child's `[born, died]` lifetime,
and strictly before any kill time.

## 10. The ATC camera uses the same graph

The globe's **Attach (ATC)** camera mode — which rigidly attaches the camera
to the anchor's body frame — reads its orientation from the **same TF graph**:
when the recording has relative-state data, the attach mode samples the
anchor's pose through the graph (schema-2 poses are already absolute ECEF
orientations, so they are not composed with ENU a second time). Legacy
recordings without relative-state topics retain the older ENU∘TF path. This
keeps the camera, the axes, and the links consistent with each other. See
[Globe and cameras](globe-cameras.md) for all camera modes.

## 11. Demo offsets and fade

To make parent-child links visible, the demo applies small **body-frame
offsets** to child trajectories, held through each link's kill time and then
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
trajectories, so they remain valid before *and* after the link kill. The two
TF-only edges instead store constant local transforms referenced directly to
the absolute vehicle parent.

## 12. Fallback renderer limitation

The TF tree overlay is built by the **Cesium** globe renderer only. When
WebGL is unavailable and MissionViz falls back to the **Leaflet tiled map**
("Map (fallback)") or the **2D canvas globe** ("2D globe (fallback)"), those
renderers still show recorded tracks and current part positions (preferring
ephemeris topics with NavSatFix fallback), but they **do not draw TF axes or
parent-child links**. If a pane says **Map (fallback)** or **2D globe
(fallback)**, the TF tree will not appear there even when the master switch is
on — check the browser's WebGL / graphics-acceleration settings.

## 13. Troubleshooting

| Symptom | What to check |
|---|---|
| **Nothing visible at whole-Earth zoom** | The default axis length (100 m) and link widths are tiny at whole-Earth scale. Zoom into a vehicle, or increase **Axis length (m)** in General → Display. |
| Still nothing after zooming in | Check all three gates: the **master switch** (General → Display or View menu), the pane's **Frames chip**, and each **part's show-on-globe checkbox** in the timeline. |
| Master switch on, but no overlay anywhere | The recording has no usable `RelativeState` edge — the overlay is only built for schema-2 relative-state data. Legacy `QuaternionStamped` TF topics orient models but do not create tree frames or links. |
| Axes visible but no green links | Check **link activity**: the current time must be inside the edge's topic window and the child's lifetime, and before any `frame_edges_killed` time (152/200/520 s in the demo). Links also require both endpoint parts to be visible and non-coincident. |
| A specific frame is missing | TF-only frames need a parent with absolute ephemeris and a usable `RelativeState` edge; check `reference_id`/`target_id` in the topic (see the [trajectory guide](trajectory.md#6-object-reference-and-target-ids)). |
| Overlay appears in one pane but not another | The **Frames chip** is per-pane; verify it is active in the pane where the overlay is missing. |
| Pane says Map (fallback) / 2D globe (fallback) | The fallback renderers do not draw the TF overlay; enable WebGL/graphics acceleration and reload. |
| Settings reset after clearing browser data | `mviz-tf-tree` / `mviz-tf-axis` / `mviz-tf-link-width` are browser-local; clearing site data restores defaults. |

For symptom-based fixes across the whole application, see
[Troubleshooting](troubleshooting.md). For the message-level detail behind the
graph, see the [trajectory guide](trajectory.md); for the normative format, see
[schema-v2-bag.md](../schema-v2-bag.md).

---

[← Trajectory messages](trajectory.md) · [Wiki index](README.md) · [Next: Compact timeline & time UX →](compact-time.md)
