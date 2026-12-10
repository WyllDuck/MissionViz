# MissionViz Recording Schema v0.1

> The first artifact of the project. Importers, server, and GUI all key off this.
> Versioned via `schema_version` in every recording; breaking changes bump the
> minor version and ship a migrator.

Design goals: one file = one recording; self-describing; multi-rate channels with
explicit gaps; xarray/netCDF4-native so it opens in any scientific tool; JSON
manifest for the parts/events/frames metadata so it git-diffs cleanly in bundles.

---

## 1. Container layout

A **recording** is a single HDF5 file `<name>.mviz.h5`:

```
/                           attrs: schema_version, manifest_json, name, epoch,
│                                  time_unit, created, provenance_json
├── /channels/<topic>/      one xarray Dataset per channel, own `time` dim
│   └── e.g. /channels/felin/tsto/ascent/altitude
├── /events/                xarray Dataset (the event table)
└── /derived/               optional cached derived channels (LOD aggregates)
```

A **mission bundle** is a directory:

```
<bundle>/
├── mission.json            mission manifest (mission > phase > vehicle > recording)
├── recordings/*.mviz.h5
└── layouts/*.layout.json   versioned layout files (never inside data files)
```

A **run set** is a directory of recordings + `runset.json`
(`{"runs": [{"id": "run_03", "file": "recordings/run_03.mviz.h5", "label": …}]}`).

---

## 2. Root attributes

| attr | type | meaning |
|---|---|---|
| `schema_version` | string | e.g. `"0.1"` |
| `manifest_json` | string | full manifest JSON (§3), also written as sidecar `manifest.json` in bundles |
| `name` | string | recording name |
| `epoch` | string | ISO-8601 epoch of the time base |
| `time_unit` | string | `"s"` (seconds since epoch) — all times are float64 offsets |
| `created` | string | ISO-8601 creation time |
| `provenance_json` | string | `{"tool": "felin", "tool_version": "0.2", "assumptions": [...]}` |

## 3. Manifest JSON (schema v0.1)

```json
{
  "schema_version": "0.1",
  "name": "felin_tsto_baseline",
  "platform": "TSTO launcher",
  "mission": "DC15",
  "epoch": "2026-01-01T00:00:00Z",
  "topics": [
    {
      "topic": "felin/tsto/ascent/altitude",
      "type": "scalar",
      "units": "m",
      "frame": "LLA",
      "description": "geodetic altitude above reference ellipsoid",
      "validity": [0.0, 612.3]          // optional [t_start, t_end)
    },
    {
      "topic": "felin/tsto/ascent/position",
      "type": "position_lla",
      "units": ["deg", "deg", "m"],       // lat, lon, alt
      "frame": "LLA"
    },
    {
      "topic": "basilisk/sat/attitude",
      "type": "quaternion",
      "units": "1",
      "frame": "body:sat"
    }
  ],
  "frames": {
    "global": ["ECEF", "ECI", "LLA", "ENU"],
    "body": [
      {"name": "body:booster", "part": "booster",
       "edges": [{"to": "body:upper_stage", "valid": [0.0, 250.1]}]}
    ]
  },
  "parts": [
    {"id": "vehicle", "parent": null, "born": 0.0, "died": null},
    {"id": "booster", "parent": "vehicle", "born": 0.0, "died": 250.1},
    {"id": "upper_stage", "parent": "vehicle", "born": 0.0, "died": null}
  ],
  "events": ["see /events group; manifest lists only structural payloads"],
  "segments": [                          // derived at load from events, cached
    {"name": "ascent", "t_start": 0.0, "t_end": 250.1}
  ]
}
```

## 4. Channels

Each `/channels/<topic>/` group is an xarray Dataset:

- coord `time`: float64, seconds since epoch, monotonic, may have gaps
  (irregular spacing = explicit gap; do not interpolate silently).
- one data variable (the channel value):
  - `scalar`: dims `(time,)`
  - `vector3` / `position_*` / `quaternion`: dims `(time, 3)` / `(time, 4)`
  - `gridded`: dims `(time, lat, lon)` etc. with their own coords
- data var attrs: `units` (UDUNITS string or list), `frame`, `long_name`,
  `validity_start`, `validity_end` (optional).

Topic path segments map to the parts tree where applicable
(`<source>/<vehicle>/<part>/<channel>`).

## 5. Events table (`/events`)

xarray Dataset with dims `(event,)`:

| field | type | meaning |
|---|---|---|
| `time` | float64 | seconds since epoch |
| `name` | string | e.g. `MECO`, `staging`, `max-Q`, `apogee`, `breakup` |
| `kind` | string | `imported` \| `derived` \| `user` (user only in layout layer) |
| `payload` | string (JSON) | free-form; structural payloads use keys `parts_born`, `parts_died`, `topics_born`, `topics_died`, `frame_edges_killed` |
| `source` | string | provenance of the event |

Derived events (max-Q, apogee, …) are computed at load and merged in; they never
overwrite imported ones.

## 6. Channel types (v0.1 registry)

| type | dims | units convention |
|---|---|---|
| `scalar` | `(time,)` | any |
| `vector3` | `(time, 3)` | per-component units allowed |
| `position_lla` | `(time, 3)` | deg, deg, m (lat, lon, alt) |
| `position_ecef` | `(time, 3)` | m |
| `position_enu` | `(time, 3)` | m, relative to a reference in attrs |
| `quaternion` | `(time, 4)` | unit quaternion, w last |
| `gridded` | `(time, …)` | per-axis units |
| `image` | `(time, y, x, c)` | — |

## 7. Frames

Globals fixed: `ECEF`, `ECI`, `LLA`, `ENU` (ENU needs a reference LLA in attrs).
Body frames: `body:<part_id>`, owned by the part. Frame edges live in the
manifest (`frames.body[].edges[]`) with `valid: [t_start, t_end)`; an event with
`frame_edges_killed` terminates edges. Transforms implemented in
`core/frames.py` via pyproj + astropy; ECI↔ECEF via Earth rotation (GMST).

## 8. Writing/reading rules

- Writers must set `schema_version`, `epoch`, and `units` on every channel —
  readers reject recordings missing them (fail loud, never guess).
- Data bundles are immutable: writers create new files; `missionviz` never
  mutates a recording in place. User annotations live in layout files.
- LOD aggregates go to `/derived/` (e.g. min/max envelope per bucket), computed
  at load, never hand-edited.

## 9. Reference example

The FELIN TSTO baseline run (launch site lat 0°, lon −52.78°, per
`specifications.py`) is the canonical test recording: ascent + optional stage-1
fallout, events MECO/staging/fairing, channels for `r, V, gamma, lon, alt, m,
nx, pdyn, …` mapped to LLA + scalar topics. Frame-graph tests reproduce a known
ascent trajectory to the meter against this file.
