# MissionViz — Repo Skeleton & Build Plan v0

> **HISTORICAL — v0 design document, superseded.** This is the original proposed
> repository/build layout, kept unchanged for decision history. The actual repository
> evolved differently (ROS1 `.bag` recordings via `missionviz_msgs/` + rosbags, FastAPI
> server in `app/`, browser ES-module frontend in `app/static/js/` with no bundler, pytest
> + Node + Chromium CI). For the current layout see the [Developer Guide](developer-guide.md)
> and [Documentation home](README.md); for current status see
> [feature-status.md](feature-status.md) and the [requirements matrix](requirements.md).

Working name `missionviz` (verify npm/GitHub/trademark before public launch).
License Apache-2.0. Python-first core; GUI is a layer on top.

## 1. Repository layout

```
missionviz/
├── pyproject.toml            # hatchling; src layout; console script `missionviz`
├── README.md
├── LICENSE                   # Apache-2.0
├── CONTRIBUTING.md
├── CODE_OF_CONDUCT.md
├── .github/workflows/ci.yml  # test matrix (py3.10-3.13), lint, build web bundle
├── docs/                     # mkdocs; schema doc lives here too (mirrors schema-v0)
│   └── schema.md
├── src/missionviz/
│   ├── __init__.py           # version, public API re-exports
│   ├── cli.py                # `missionviz open|review|import|export|serve`
│   ├── core/
│   │   ├── model.py          # Recording, Channel, Topic, Part, Frame, Event, Segment
│   │   ├── schema.py         # manifest (de)serialization, schema_version, validation
│   │   ├── store.py          # HDF5 read/write via xarray (netCDF4 engine)
│   │   ├── units.py          # units registry (astropy.units/pint), UDUNITS strings
│   │   ├── time.py           # epoch + offsets, astropy Time helpers
│   │   ├── frames.py         # ECEF/ECI/LLA/ENU + body frames, pyproj, GMST
│   │   ├── events.py         # event table, derived events (max-Q, apogee, MECO)
│   │   └── segments.py       # timeline segmentation from events
│   ├── importers/
│   │   ├── base.py           # Importer protocol: detect(path) -> Recording
│   │   ├── felin.py          # FELIN problem dump -> recording (DAY ONE dogfood)
│   │   ├── openmdao_cases.py # case-recorder SQLite -> run set of recordings
│   │   └── csv_generic.py    # CSV + column-mapping JSON
│   ├── exporters/
│   │   ├── csv_exporter.py
│   │   └── figures.py        # headless matplotlib figures for papers
│   ├── analysis/
│   │   ├── geometry.py       # el/az/range, visibility windows, LOS
│   │   ├── sun.py            # solar angles, terminator, local time
│   │   └── flight.py         # ground track, Mach, energy height, envelopes
│   ├── server/
│   │   ├── app.py            # FastAPI app, localhost-only default, token opt-in
│   │   ├── protocol.py       # typed, versioned WebSocket protocol (pydantic models)
│   │   ├── lod.py            # load-time LOD aggregates (min/max buckets, decimation)
│   │   └── sessions.py       # session scopes (mission / part subtree / time window)
│   └── web/                  # Vite + React + TS frontend (built into package)
│       ├── src/
│       │   ├── globe/        # Cesium viewer behind a thin Viewer interface
│       │   ├── plots/        # Plotly panels, shared cursor
│       │   ├── timeline/     # segment bar + event track + topic lifetime rows
│       │   ├── tree/         # topic tree grouped by part
│       │   └── api/          # typed WS client
│       └── index.html
└── tests/
    ├── test_schema.py
    ├── test_store.py
    ├── test_frames.py        # REFERENCE CASES: known ascent reproduced to the meter
    ├── test_importers.py     # FELIN baseline fixture
    ├── test_events.py
    └── data/                 # small reference recordings (incl. FELIN baseline)
```

## 2. Packaging

- `pyproject.toml` (hatchling), src layout, `missionviz` console script.
- Core deps: `xarray`, `netCDF4`, `h5py`, `numpy`, `astropy`, `pyproj`, `pint`.
- Server deps: `fastapi`, `uvicorn`, `websockets`, `pydantic`.
- Dev: `pytest`, `ruff`, `mypy`, `pre-commit`.
- GUI deps: `fastapi` extras + the built `web/` bundle (npm only needed to rebuild
  the frontend, not to install the tool).
- Extras: `[importers]` (openmdao, pandas for CSV), `[viz]` (matplotlib figures),
  `[server]`.

## 3. Build order (risk-first)

| # | Milestone | Deliverable | Exit criterion |
|---|---|---|---|
| 0 | Schema + skeleton | `schema-v0` implemented, pyproject, CI green, FELIN importer | a real FELIN run -> valid `.mviz.h5`; `missionviz open` starts server and serves manifest |
| 1 | Cursor-sync spike | WS protocol v0; globe + 1 plot + timeline sharing one time cursor; LOD decimation at load | smooth scrubbing at 60 fps with 100k-point channel |
| 2 | MVP UI | toolbar, topic tree, globe track + oriented marker, plot panels, event markers, elevation/range panel, HDF5 save/reopen | DC15 Paper 1 figure reproduced end-to-end in the app |
| 3 | Parts/events | parts tree, topic lifetimes, event-bounded frame edges (staging, breakup) | staging demo: booster/upper stage diverge on globe after separation event |
| 4 | Run sets + comparison | DOE sweep as run set, overlay plots, difference channels | 50-run FELIN DOE overlaid on globe |
| 5 | MCAP export + missions | MCAP writer; mission manifest + review bundle (`missionviz review`) | review bundle opened reproducibly by a second engineer |
| 6 | Analysis expansion + papers | visibility, corridors, flight-safety fragments, DOE parallel coords | WCSMO-17 paper; JOSS submission |

## 4. Protocol v0 (server ↔ browser)

Typed JSON messages over one WebSocket, `proto_version: 0`:

- client→server: `hello {session_scope}`, `set_time {t}`, `play {speed}`,
  `subscribe {topics[]}`, `query_channel {topic, t_start, t_end, max_points}`,
  `analysis {kind, params}` (e.g. `elevation_range` to a ground point)
- server→client: `recording_meta`, `channel_series {topic, time, values, lod}`,
  `state_at {t, parts: [{part, position, attitude}]}`, `events`,
  `analysis_result`, `error`

Keep it small and versioned so a future Rust server can drop in.

## 5. Day-one checklist

- [ ] Public repo, Apache-2.0, README with quickstart (`pip install -e .`,
      `missionviz open felin_baseline.mviz.h5`)
- [ ] CI: pytest on py3.10–3.13, ruff, mypy (core only), frontend build
- [ ] `docs/schema.md` = the schema doc; CONTRIBUTING; issue templates
- [ ] FELIN baseline fixture in `tests/data/` + frame reference cases
- [ ] No Cesium ion token anywhere; OSM imagery provider only
- [ ] Localhost-only server default; `--bind` + token for LAN
