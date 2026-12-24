# MissionViz (working title) — Product Spec v0

> **HISTORICAL — v0 design document, superseded.** This is the original pre-implementation
> product spec, kept unchanged for decision history. It describes the v0 vision (HDF5
> storage, React/Plotly frontend, WebSocket protocol, FELIN/OpenMDAO importers, analysis
> library) and does **not** describe the current application (ROS1 `.bag` storage,
> FastAPI + browser ES modules, HTTP/SSE API). For current behavior see the
> [Documentation home](README.md) and [Developer Guide](developer-guide.md); for current
> implementation status see [feature-status.md](feature-status.md) and the
> [requirements matrix](requirements.md).
>
> Refined from the original EarthViz concept doc. Decisions marked **[LOCKED]** are
> settled; **[OPEN]** items still need a decision before public launch.

**One line:** an open, scriptable workbench where you drop mission recordings
(trajectory + telemetry + events, from any simulator or optimization run) and get a
3D globe, linked plots, a timeline, and STK-style analysis panels (angles, ranges,
visibility, ground tracks) — fully offline, for post-processing review of
multi-vehicle, multi-domain Earth missions.

---

## 1. Vision and positioning

| Competitor | Their strength | Our wedge |
|---|---|---|
| Foxglove | Best-in-class UX, playback | Closed app, robotics frame, no globe, no analysis |
| Rerun | Open source, great SDK | Robotics/CV domain, no geospatial semantics |
| STK (Ansys) | Deep analysis, industry standard | Closed, expensive, Windows-centric |
| VTS (CNES) | Space mission animation | Free-not-open, orbital-ops focus |
| OpenMCT | Ops dashboards | Real-time/telemetry oriented, not design-phase |
| gpredict | Open satellite tracking | Satellites only, desktop-era UX |

**Scope rules (non-negotiable, enforced at review):**

1. Post-processing only. No simulation, no live streams, no control.
2. Earth vehicles first (launchers, aircraft, drones, HAPS, balloons); Earth-orbit
   spacecraft next; deep space much later, if ever.
3. Never write a rendering engine, globe engine, or plotting engine. Glue CesiumJS,
   xarray, and a plot library.
4. Python-first: the analysis core must be usable headless in a notebook; the GUI is
   a layer on top.

---

## 2. Name decision

- `earthviz` — free on PyPI, but `earth-viz` is taken (flagged as a tensorflow
  typosquat — bad association) and an archived GitHub Flutter project exists.
  Space-in-scope makes the name age badly. **[AVOID]**
- `traverse` — taken on PyPI. **[AVOID]**
- **`missionviz` — free on PyPI. [RECOMMENDED]**
- `overview` — free on PyPI, but too generic. [FALLBACK]
- `flightdeck` — heavily taken on PyPI/npm. **[AVOID]**

Before the repo goes public: verify `missionviz` on npm, GitHub org, and trademark
search. CLI command: `missionviz` (alias `mviz`).

---

## 3. Core data model

Everything is a **Recording**:

- **Channels**: time-indexed arrays (xarray-backed). Types: `scalar`, `vector3`,
  `position_lla`, `position_ecef`, `position_enu`, `quaternion`, `gridded`,
  `image`. Every channel has a **units** attribute (UDUNITS string, parsed via
  astropy.units/pint — **[LOCKED]**: units registry in core from day one).
- **Topics**: every channel lives on a named topic
  (`felin/tsto/ascent`, `jsbsim/f16/states`, `basilisk/sat/attitude`,
  `openmdao/doe/run_03`) with a typed schema. Topics carry an optional validity
  interval `[t_start, t_end)`; events birth and kill topics.
- **Parts**: vehicle decomposition tree (vehicle > booster > engines; vehicle >
  upper stage; fragment > debris > component). Parts own topics and a body frame,
  and have lifetimes bounded by birth/death events (staging, fairing sep, breakup).
- **Frames**: fixed globals (ECEF, ECI, LLA, ENU) + one body frame per part.
  Frame-graph edges carry time validity, killed by events (e.g. staging). No
  general tf-tree.
- **Events**: discrete markers with payload. Three sources: imported, derived
  (max-Q, apogee, MECO detection at load), user-added (layout layer only, never
  in the data bundle). Events bound topic lifetimes, kill frame edges, split
  segments, and carry structural payloads (parts born/died).
- **Segments**: events split the timeline into chapters (ascent, boostback,
  reentry, landing) with stable topic sets; layouts can prescribe playback order.
- **Metadata**: platform, mission, units, provenance (tool, version, assumptions).
- **Run sets**: groups of recordings for comparison (an OpenMDAO DOE sweep = a
  run set of N trajectories).
- **Missions**: a manifest (JSON) grouping recordings from multiple vehicles and
  simulators: mission > phase > vehicle > topic hierarchy. A bundle is a directory.

**Time:** single monotonic time base per recording (epoch + offsets), multi-rate
channels, explicit gaps. No wall-clock assumptions.

**Storage:** native HDF5 (xarray/netCDF4 engine), self-describing, documented
schema, one file = one recording. MCAP as the exchange container for topic-style
series (post-MVP). Mission bundle = directory of recordings + manifest + layouts.

See `schema-v0.md` for the concrete on-disk schema.

---

## 4. Architecture

```
┌──────────────────── Browser ────────────────────┐
│ React: CesiumJS globe | Plotly plot panels       │
│ timeline scrubber | event track | overlays      │
└───────────────▲──────────────────────────────────┘
                │ WebSocket (typed, versioned protocol)
┌───────────────┴──────────────────────────────────┐
│ Python server (FastAPI, local-only by default)   │
│ - channel queries at time t, downsampled series │
│ - analysis computations server-side             │
└───────────────▲──────────────────────────────────┘
                │
┌───────────────┴──────────────────────────────────┐
│ missionviz core (pip package, headless-usable)   │
│ data model | importers/exporters | frames |      │
│ analysis lib | xarray+numpy+astropy+pyproj       │
└──────────────────────────────────────────────────┘
```

Persistent client/server, deliberately simpler than Rerun: the server owns the
data; each browser session is an independent view state (time cursor, camera,
layout). Sessions carry a scope (mission / part subtree / time window) — "open
this part in a new window" = new session with a part scope. Server precomputes
LOD aggregates at load (min/max envelopes per bucket, decimated tracks); viewports
request only what they need.

**Security:** localhost by default; LAN exposure opt-in behind a token; offline
imagery/terrain cache for air-gapped review rooms.

**State separation (strict):** data bundle (immutable) | layout files (versioned,
shared) | session state (ephemeral).

**Stack:** Python core+server; FastAPI+WebSocket (versioned protocol so a Rust
server could replace it later); React+CesiumJS (OSM imagery via
`OpenStreetMapImageryProvider`, no ion token — **[LOCKED]**) + Plotly
(**[LOCKED] for MVP**: rangeslider/relayout events map 1:1 onto the shared-cursor
model; server-side downsampling bounds data volume, so ECharts' raw-speed edge
matters less); Vite. Apache-2.0. Rust: not in v1; replace hot modules with
PyO3/maturin only when profiling shows a need.

**UI layout (Foxglove-style):** top toolbar (Start/Previous/Play/Next/End/Loop,
speed, mode) plus a compact bottom status bar (time, rate, recording state); left
tree = topics grouped by part; center = Cesium globe with live parts; right =
linked plot panels; bottom = timeline with three bands (segment bar, event
markers, topic rows with lifetime bars). Right-click a part anywhere → scoped session in a
new window + isolate / export-part-bundle actions.

---

## 5. Analysis library (post-processing only, headless)

- Geometry: elevation/azimuth/range to ground stations & targets; visibility
  windows; line-of-sight masks (terrain later).
- Sun/Earth: solar elevation/azimuth, illumination, terminator, local time.
- Flight mechanics: ground track, Mach/altitude envelope, pitch program, turn
  rates, energy height, wind-relative velocity.
- Atmosphere: sample pressure-level fields along trajectory; ISA fallback.
- Launcher-specific: staging events, delta-v budgets, ascent corridor vs wind
  limits, impact/landing zones.
- Flight safety: fragment tracking after breakup, per-fragment impact points &
  hazard footprints, debris corridors, per-fragment energy/reentry state.
- Comparison: overlay N runs, difference channels, parallel-coordinates of a DOE
  (the OpenMDAO differentiator).

Each returns channels/tables the GUI plots; all usable headless in notebooks.

---

## 6. Importers / exporters

- **Importers (priority order):**
  1. **FELIN problem dump** (model outputs + time arrays → HDF5) — the day-one
     dogfood: FELIN's `result_vizualization.py` reads live problem outputs, so
     this importer is what EarthViz/MissionViz replaces first. FELIN state is
     `[r, V, gamma, lon, m]` in a local geographic frame → map to LLA.
  2. **OpenMDAO case-recorder SQLite** — covers DOE sweeps; one case = one
     recording in a run set.
  3. **CSV** (generic, with a column-mapping JSON).
  Later: JSBSim CSV, Basilisk recorder, RocketPy, ULog, MAT, VTK/XTSF; GMAT/SPICE.
- **Exporters:** CSV, figures (headless); MCAP post-MVP (free Foxglove interop).

---

## 7. MVP (3 months part-time) and build order

MVP = single vehicle, one part, one body frame:

1. `missionviz open <file>` with FELIN-dump, OpenMDAO case-recorder, and CSV
   importers.
2. Auto-detect position channels (LLA or ECEF); track on Cesium globe (OSM
   imagery).
3. Timeline scrubber + play/pause; oriented vehicle marker.
4. Linked plot panels (any channel vs time, cursor shared with globe).
5. Event markers on the timeline (imported + derived only; **click-to-add user
   events cut from MVP UI** — stays in the data model).
6. One analysis panel: elevation/range to a chosen ground point.
7. Save/share: single HDF5 bundle + reopen command.

**Build order (risk-first, not feature-first):**

- **Spike 0 (week 1):** schema v0 + repo skeleton + FELIN importer producing a
  valid recording from a real FELIN run.
- **Spike 1 (weeks 1–2):** the riskiest technical piece — shared-cursor sync
  (globe ↔ plot ↔ timeline over one WebSocket while scrubbing) + server-side
  decimation at load. Prototype before building panels around it.
- Then the MVP panels on top.

Parts tree, topic lifetimes, event-bounded frame edges land immediately after MVP,
driven by staging and breakup use cases.

Cut from MVP: MCAP export, comparison overlays, atmosphere fields, terrain,
user-added events in UI. Each is a post-MVP milestone with a demo attached.

---

## 8. Mission review workflow (the management feature, post-MVP)

1. Each team exports topics into the same container, tied by a mission manifest.
2. An engineer builds a view (globe + plots + events + analysis), saved as a
   **layout file** (JSON: panel arrangement, topic mappings, camera, colors, time
   window, analysis settings) — versionable in git, per-team defaults.
3. The review bundle ships: manifest + recordings + layout + annotations = one
   directory opened with `missionviz review <bundle>`. Reproducible sessions, no
   live demos.

---

## 9. Roadmap and traction hooks

- **M1–M3:** MVP. Dogfood on DC15 Paper 1 figures (FELIN TSTO ascent + fallout).
- **M4–M6:** MCAP export + comparison overlays; demo at OpenMDAO Symposium
  (DOE sweep of the reusable-stage example on the globe).
- **M7–M12:** analysis library expansion; WCSMO-17 (May 2027) paper; JOSS
  submission once 6+ months of public history + demonstrated research use exist.
- Beyond: mission manifests/review bundles, JSBSim/Basilisk importers,
  atmosphere/emissions overlays, terrain, plugin API.

**Traction rule:** every feature lands with (a) a dogfooded DC15 use, (b) a demo,
(c) an issue from a real external user — in that order of priority.

---

## 10. Risks

- **Scope creep** — the four rules in §1 are the guardrail; "wouldn't it also…"
  goes to the backlog.
- **CesiumJS weight** — isolated behind a thin viewer interface for swappability.
- **Coordinate/units bugs are credibility bugs** — the frame graph gets its own
  test suite with published reference cases (a known ascent trajectory reproduced
  to the meter); units enforced by the registry.
- **Single-maintainer bus factor** — public repo, CI, docs, CONTRIBUTING from day
  one; SLICE colleagues as early users.
- **Review-bundle vision is seductive but heavy** — ship single-vehicle analysis
  first; design the schema early, delay the review-bundle UX.

## 11. Open questions

- Final name (recommendation: `missionviz`; verify npm/GitHub/trademark).
- HDF5 vs zarr for run sets — HDF5 **[LOCKED] for v0**; revisit when a 1000-run
  DOE hurts.
- Client-side single-recording export (Pyodide/WASM) — later, for shareability.
