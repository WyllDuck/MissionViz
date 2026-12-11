---
name: missionviz
description: MissionViz data-processing structure and UI style guide. Use when adding importers/recordings, touching app/static/js/ (ES modules), style.css, or the server — keep the data contract and the visual style consistent.
---

# MissionViz skill

## 1. Data processing structure

**One file = one recording.** The pipeline is: producer script → `data/recording.json`
→ FastAPI (`app/main.py`, decimates series to ≤2000 points) → browser (ES modules in `app/static/js/`, entry `main.js`).
There is no database; `POST /api/recording` swaps the in-memory recording (File > Open).

Recording schema v0 (`data/recording.json`):

- Top level: `schema_version, name, epoch (ISO8601), duration_s, events[], segments[], parts[]`.
- `events[]`: `{ t, name, kind }`. `segments[]`: `{ name, t_start, t_end }` (mission phases).
- `parts[]`: `{ id, label, parent, born, died|null, model|null, topics[] }`.
  - `model`: `{ body_length, body_radius, nose_length }` (meters) or `null` (non-visual part,
    e.g. `electronics_bay` — no `position_lla` topic, timeline rows only).
  - `parent` forms the part tree (indented in the timeline; contract chevron shows a density gradient).
- `topics[]`: `{ name, type, units, frame?, t_start, t_end, series }` with `type`:
  - `position_lla` → `series: { t, lat, lon, alt }` (deg, deg, m) — drives globe track/marker/model.
  - `scalar` → `series: { t, v }` — plottable. Integer dtype with ≤2 distinct values = binary
    (e.g. `earth|sun/illumination`) — **rejected as 3D-plot axes**. Non-numeric `v` = text topic — also rejected.
  - `quaternion` → `series: { t, q: [[w,x,y,z], ...] }`; the topic named `TF` (frame `body`) orients the part model.
- Lifetimes: every topic's series lies within `[t_start, t_end]`; parts with `died < duration_s`
  freeze at their last sample.

Demo data: `scripts/make_trajectory.py` regenerates `data/recording.json` (6 parts incl. Earth +
electronics bay, 30 topics, 11 events, 8 segments; booster impact T+481, fairing T+432, max-Q T+36).
**After regenerating, restart the server** (recording is loaded once at startup).

Server: `GET /api/recording`, `POST /api/recording` (upload, 400 on invalid), `GET /api/meta`,
`GET /` + `/static/*`. Pinned deps in `requirements.txt` (fastapi 0.165.2, uvicorn[standard] 0.55.0,
numpy 2.5.5, httpx2 2.18.0, pytest 9.2.0). Tests: `tests/test_api.py` (`pytest -q`).

Frontend contract (see `AGENTS.md` for the full map): `state.panes[]` = globe (Cesium) or plot panes;
timeline rows carry `data-part` / `data-topic="part|name"`; topic drag payload =
`application/x-mviz-topic` with JSON `{ part, topic }`.

## 2. UI style guide (reference screenshot)

Professional mission-console look, **light theme by default** (dark toggle kept):

- System sans-serif, flat white panels, 1 px `--line` borders, soft shadows, blue `--accent`
  (`#2563eb` light / `#3b82f6` dark) for **primary actions**; everything else neutral.
- **Right-side settings/inspector panel** (not left): grouped sections with uppercase micro-headers
  (e.g. *Display*, *Traffic density*, *Inspector*), white background.
- **Segmented pill buttons** for mutually exclusive choices (theme Light/Dark; base map
  OSM/Terrain/Bare; density Normal/Busy/Very busy; view Home/Top view/Orbit) — active pill = blue.
- **Bottom-center view tabs** on the 3D view (Home · Top view · Orbit camera presets), plus
  KSP-style option chips (labels, traces, points, frames).
- **Bottom-left**: small floating profile plot (altitude vs time) hanging over the globe.
- **Bottom-right**: cockpit/inspector readout over the 3D view (alt, speed, vertical speed of the
  followed part).
- Base map = **OpenStreetMap** (`Cesium.OpenStreetMapImageryProvider`, token-free); terrain with
  depth and graticule as extra layers; offline container keeps the plain ellipsoid.
- Timeline at the bottom owns parts/topics; time/segments/events rows stay sticky; compact mode
  keeps only those three rows. Topic rows show data-point dots; plots show point markers;
  right-click a curve → remove it.

Keep all colors behind CSS variables in `style.css` (`[data-theme="light"]` / `[data-theme="night"]`)
so both themes stay consistent; charts read the vars via `cssVar()` in `js/state.js`.
