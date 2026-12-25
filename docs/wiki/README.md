# MissionViz Wiki

The MissionViz wiki is the complete, task-focused **user guide**. It is versioned with the application in the main repository, so the documentation and the code you are running stay together. Start with the [User Guide landing page](../user-guide.md) if you want a short tour first.

MissionViz is a **post-processing workbench for Earth-vehicle recordings**: one ROS1 `.bag` file → FastAPI server → linked browser views. It does not simulate vehicles, consume live streams, or send commands.

## Complete user-guide index

The pages are ordered as a practical learning path. Every page links back here and to related tasks.

| # | Page | Audience and coverage |
|---|---|---|
| 1 | [Getting started](getting-started.md) | New users and evaluators: Docker/Podman/local startup, online versus offline operation, the demo recording, and a first tour. |
| 2 | [Recordings and watch mode](recordings-watch.md) | Recording reviewers and notebook users: parts/topics/segments/events, legacy and schema-2 data, matrix topics, open/download, manual reload, and atomic SSE watch updates. |
| 3 | [Workspace and selection](workspace-selection.md) | All users: menus, first-run versus new empty tabs, split/float/dock/resize, inspector targets, pins/HUD, part/topic selection, and overrides. |
| 4 | [Globe and cameras](globe-cameras.md) | Trajectory, attitude, and assembly reviewers: base maps, terrain, buildings, tracks/models, info layers, NED/ENU/ECEF, and Follow/FRM/ATC/FRZ/FIT. |
| 5 | [2D plots](plot-2d.md) | Telemetry reviewers: the canonical drop rules, multi-curve and dual-axis plots, X-vs-Y, cursors/current-time markers, limits, events, and selection modes. |
| 6 | [3D plots](plot-3d.md) | Phase-space reviewers: ordered green/blue/red axes, validation, the matplotlib-style cube, labels/units/ticks, interaction, events, and exact-current-view SVG. |
| 7 | [Color mapping](color-mapping.md) | Users comparing scalar values: ParaView-style presets and control points, RGB/HSV/Lab interpolation, linear/log mapping, ranges, special values, and scalar bars. |
| 8 | [Timeline and playback](timeline-playback.md) | All users: sticky rows, segments/events, search, density/crowding, Excel-style topic selection, single-message selection, transport, compact mode, and compact periods. |
| 9 | [Matrix and ROS inspection](data-inspection.md) | Users inspecting non-scalar or undecimated data: labeled matrices, full-topic raw tabs, Refresh/Download, exactly one selected message, full/partial copy, and reload behavior. |
| 10 | [Tabs, layouts, and preferences](tabs-layouts-preferences.md) | Users building reusable workspaces: view tabs, floating/docked layouts, config-v2 YAML, local storage, and session-only state. |
| 11 | [Themes and exports](themes-exports.md) | Users sharing analyses: System/Light/Dark, PNG/JPG/CSV/SVG/TXT/YAML/BAG, exact export fidelity, transparency, and theme restoration. |
| 12 | [Troubleshooting](troubleshooting.md) | All users: startup, network/WebGL, plot rejection, reload/watch, TF, compact playback, raw-tab/message reloads, themes, exports, and preference reset. |

## Deep dives

These existing pages remain at stable URLs for readers who want the model and edge cases behind a task:

| Deep dive | When to read it |
|---|---|
| [Trajectory messages](trajectory.md) | Absolute `EphemerisSample` and relative `RelativeState` messages, coordinate frames, units, quaternion order, lifetimes, and producer/consumer examples. |
| [Earth-view TF frame graph](tf-tree.md) | The functional frame graph behind relative-object positions, located events, and body-frame camera attach: graph construction, kill edges, and troubleshooting. |
| [Compact timeline and time UX](compact-time.md) | Compact-period gestures and piecewise time mapping, crowd aggregation, gentler zoom, event drag handles, persistence, and playback behavior. |

## Core project documentation

| Document | Purpose |
|---|---|
| [Documentation home](../README.md) | Audience-based index for every guide and reference. |
| [User Guide landing page](../user-guide.md) | Short introduction, quick start, learning paths, original figures, and legacy-anchor map. |
| [Developer Guide](../developer-guide.md) | Architecture, HTTP API, binary wire protocol, frontend modules, testing, CI, and documentation-image automation. |
| [Schema 2.0-bag](../schema-v2-bag.md) | Normative current recording format, including trajectory, relative-state, matrix, and raw-inspection data. |
| [Schema 1.0-bag](../schema-v1-bag.md) | Legacy topic and envelope reference; legacy recordings remain supported. |
| [Requirements](../requirements.md) | Maintainer verification matrix, not a user tutorial. |
| [Feature status](../feature-status.md) | Maintainer implementation status and known limitations. |

## Documentation images

The guide uses real captures of the FastAPI application in headless Chromium, not mock canvases or manually edited pictures. The stable original figures are:

- [`docs/images/ui-overview.png`](../images/ui-overview.png)
- [`docs/images/ui-plot2d-pane.png`](../images/ui-plot2d-pane.png)
- [`docs/images/ui-timeline.png`](../images/ui-timeline.png)
- [`docs/images/ui-plot3d-pane.png`](../images/ui-plot3d-pane.png)

The task pages add captures for transport, workspace layouts, globe layers/TF/color/cameras/NED, 2D/3D plots and properties, timeline selection/messages/compact periods/events, matrix/raw inspection, themes, exports, tabs, recording status, and pins/HUD.

Routine captures block external OSM/Esri/terrain/Overpass requests and use fixed application state for reproducibility. Network-dependent imagery is therefore intentionally not part of the automated set. The [Developer Guide](../developer-guide.md#65-automated-documentation-images) explains the manifest, local regeneration, and the Doc images workflow; the workflow runs on `master`/`main` pushes and manual dispatch, then auto-commits changed images with `[skip ci]`.

## Contribution rule

Edit these ordinary Markdown files and their capture definitions in the main repository. Do not create a separate wiki checkout or a competing documentation site. User behavior belongs in the task pages; normative wire formats belong in the schema documents; implementation and verification ownership belong in the Developer Guide and requirements matrix.
