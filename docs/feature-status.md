# MissionViz — feature status report (user requests vs. implementation)

Last updated: 2026-12-11. Statuses: ✅ done & browser-verified · 🟡 partial · ⬜ not started

## Packaging / repo / process
| Request | Status | Where |
|---|---|---|
| Packaged in a container (Dockerfile) | ✅ | `Dockerfile`, `docker-compose.yml`; built/run here with rootless podman (docker socket is root-only in this env) |
| Self-contained image, no CDN/token at runtime | ✅ | Cesium 1.148.1 + Chart.js 4.6.3 vendored via npm at build; verified 0 CDN requests in browser |
| CI/CD in the git repo | ✅ | `.github/workflows/ci.yml` (pytest py3.11–3.14, `node --check`, image build, ghcr push on tags) |
| Push to remote automatically | ✅ | `origin = git@github.com:WyllDuck/MissionViz.git`, commits pushed to `master` |
| AGENTS.md + skills file to compress context | ✅ | `AGENTS.md`, `.opencode/skills/missionviz/SKILL.md` |
| FELIN out of scope | ✅ | ignored everywhere |

## Data / server
| Request | Status | Where |
|---|---|---|
| One data file → server → webapp | ✅ | ROS1 `.bag` now: `data/recordings/*.bag` via `missionviz_msgs` + rosbags; `app/main.py` + `app/bagstore.py` (catalog + windowed binary series) |
| ROS1 .bag storage with typed topics + `missionviz_msgs` package | ✅ | `missionviz_msgs/` core (msg/*.msg, types.py, rosbag.py, bagio.py); `/mviz/<part>/<topic>` with NavSatFix/QuaternionStamped/Float64/String; latched RecordingMeta on `/mviz/meta`, Event per message on `/mviz/events`; the demo generator moved to the `examples/` MissionViz-examples submodule (`make_bag.py` + `write_demo_bag.py`), with the prebuilt bag kept in `data/recordings/` |
| Server-side loading/decimation, binary series to browser | ✅ | `GET /api/topics/<path>?t0&t1&max_points` (uint32+JSON header + raw f8 columns, ETag/immutable), LRU in `app/cache.py`, `topicfetch.js` in the frontend |
| Append-style bag builder for producers/notebooks | ✅ | `missionviz_msgs/rosbag.py` `Rosbag`: `append(topic, t, msg_type=..., fields={...})` / `append_series(...)`, auto `header.stamp`, latching, atomic publish on close; demo example rewritten to use it; `bagio.write_bag` wraps it |
| Refresh button + auto-refresh on .bag change (notebook recompute) | ✅ | `POST /api/reload` + `GET /api/watch` SSE with diff (added/removed topics, per-topic t0/t1/msg-count) in `app/watcher.py`; toolbar ⟳ (arrow becomes a square while pressed/busy) + bright bag-status pill + auto toggle (`mviz-autorefresh`), `js/watch.js`/`activitybar.js`; refresh swaps data **in place** (`js/reload.js` — no page reload, panes/plots/selections/theme survive); compose volume `./data/recordings` + `MVIZ_BAG` |
| Topic multi-selection with circle indicators + Excel ctrl/shift dynamics + X/Y counter in the TIME row | ✅ | `.tsel` circle left-most in topic rows (`timebar.js`: `selectTopic`/`toggleTopicCircle`/`updateTopicSelClasses`, `state.topicSel`); plain click = exclusive, ctrl = toggle, shift = range from anchor; circle click = toggle |
| Dragging 2–3 selected topics onto a pane auto-plots: 1 vs time, 2 X-vs-Y, 3 → 3D | ✅ | `application/x-mviz-topics` drag payload, `dropSelectionOnPane` in `panes.js`; `pane.mode="xy"`/`pane.xy` rendered by `plot2d.js` (X sampled on its t grid, Y sampled at those times; click seeks to nearest point's t); 3 topics → `plot3d` pane in selection order |
| Topic filter search bar in the TIME row (replaces the "TIME" text; counter kept) | ✅ | `#tl-search` in the TIME row label, `applyTopicFilter()` in `timebar.js`, persisted `mviz-search`; matches part id/label, topic name, topic path |
| View tabs (empty by default, no 3D view), name+color in settings, persisted | ✅ | `#tabbar` grid row 2, `tabs.js` (`state.tabs[]`, `state.panes` = active tab's array, mutated in place), `mviz-tabs` localStorage; empty tab placeholder accepts drops |
| Save view configuration as YAML from the File menu (this tab / all tabs, one entry per tab) | ✅ | File ▸ "Save view config — this/all tabs (.yaml)", `saveViewConfig` + `toYaml` in `tabs.js` |
| Per-pane export from the settings inspector: PNG/JPG (any view), CSV+SVG (2D/3D plots) | ✅ | pane header click selects the pane; `exportpane.js` (globe uses `preserveDrawingBuffer`, JPG composited on white; CSV via `paneRows`; 2D SVG line chart; 3D forces `_draw3d()` and serializes the exact retained current-camera scene through `scene.js` as absolute vector geometry) |
| 2D/3D plot settings: axis min/max auto-vs-fixed; selection filter-vs-highlight (segment name shown); events overlay | ✅ | `pane.limits`/`pane.limits3` (auto checkbox + min/max inputs), `pane.selMode` filter/highlight (`overlayPlugin` shades the selection + `timeSel.name`; 3D dims out-of-selection points), `pane.showEvents` (2D vertical lines per event kind, 3D/X-Y rings on nearest point) |
| Timebar playhead auto-centers (clamped at 0/end) + hover skip buttons ⏮/⏭ to prev/next event or segment boundary | ✅ | `centerTimeView` in `clock.js` (throttled while playing, on every seek), `#playhead-zone` + `#skip-bar` in `timebar.js` (`prevMarker`/`nextMarker` over event times + segment boundaries) |
| TIME row darker also in compact mode | ✅ | `#timeline.compact .tl-row.time` keeps the 18% accent tint (rule placed after the shared compact rule) |
| Electronics bay with power + datalink, no visual | ✅ | part `electronics_bay` (model null, no position): `power/consumption`, `datalink/throughput` |
| Time/segments/events always visible while scrolling | ✅ | sticky rows in `#timeline` |
| Compact timebar keeping time/segments/events | ✅ | ▾ button in the sticky time row / View menu; **now also frees the grid row** (`#app.compact-tl` → auto height; 3D view grows ~145 px) |
| Upload recording (File > Open) | ✅ | `POST /api/recording?filename=x.bag` (raw .bag upload) |

## Map / 3D view
| Request | Status | Where |
|---|---|---|
| OpenStreetMap base map (like the screenshot) | ✅ | `OpenStreetMapImageryProvider` (constructor API in Cesium 1.148), OSM/Bare pills, bare-ellipsoid fallback offline |
| Additional map features: inclination/trajectory/profile overlays | ✅ | tracks + track data points, info layers (sun/humidity/wind/pressure/temperature), terrain with depth, graticule |
| KSP-style 3D view options | ✅ | bottom-center house **Iso** Home (true 45° / −35.264° free camera), Top view/Orbit tabs + Labels/Traces/Points/Frames chips per globe pane |
| NED indicator, changeable standard on click | ✅ | click widget → NED / ENU / ECEF (persisted) |
| Floating views over the globe; 3D view reclaims the freed space | ✅ | ⤢ button next to ✕ (draggable, resizable, docks back); `layoutGrid()` re-expands remaining panes (verified: globe 255→511 px wide when the plot floats) |
| Per-part trace on/off | ✅ | part context menu + inspector "trace" checkbox |
| Selected segment → only that time data shown | ✅ | globe tracks/points, 2D plots, 3D plot all filtered to [t0,t1]; **timeline now highlights it**: segment `.sel`, event markers, topic dots & lifetime lines `.in-sel` (bug fixed 2026-12-11) |
| Data points visible in all views | ✅ | timeline dots (density pills), plot point markers + current-time points, globe track points |
| Hover highlight 3D ↔ timeline | ✅ | `setHoverPart` |
| Right-click a curve to remove it | ✅ | context menu on plot canvas: Remove curve / move to other axis |

## Plots
| Request | Status | Where |
|---|---|---|
| Multiple curves on one 2D plot | ✅ | drop topics onto the same plot pane |
| Combine with 2 y-axes | ✅ | different units → right axis `y1`; inspector can move curves between axes |
| 3D plot from 3 numeric topics in drop order, green/blue/red axes, reject binary/text | ✅ | drop 3 numeric topics by default → 3D plot (drop order = X green, Y blue, Z red); shift-drop also works; binary ({0,1})/text/unknown topics rejected with a toast; matplotlib-style cube surrounds data with outer axes, nice ticks, names/units, and rotation-aware label thinning |
| ParaView transfer-function color mapping | ✅ | `colormap.js` + `plotting_tool.js`: six presets, editable control points, RGB/HSV/Lab interpolation, log mapping, inversion, discrete colors, clamp/grow/manual ranges, below/above/NaN colors, scalar bars on 2D/3D plots, persistence |
| Space Play/Pause and no plot-to-Earth header button | ✅ | `toolbar.js` ignores editable/focused controls and toggles the shared clock otherwise; `panes.js` headers retain only Float/Close (globe hides Float) |
| Current-data point at the selected time in 2D and 3D plots | ✅ | 2D: per-curve dot at T on every curve (cursor plugin); 3D: red ring marker at current time |
| Plot settings in the settings panel when a plot is selected | ✅ | click a plot/3D pane header → inspector shows curves (color, axis, remove), points toggle, or 3D axes (remove) |

## UI style (reference screenshot)
| Request | Status | Where |
|---|---|---|
| Light theme, white right-side settings panel, grouped sections | ✅ | `#sidebar` on the right: Display / Traffic density / Recording / Pinned / Inspector |
| Segmented pill buttons, blue primary actions | ✅ | theme/map/density pills, blue Play + "Reset cameras" |
| Bottom-left profile plot, bottom-center view tabs | ✅ | floating alt-profile pane, house Iso Home/Top/Orbit tabs (cockpit overlay removed 2026-12-12) |
| Minimizable sidebar and timebar | ✅ | ⟨ button + rail; ▾ timebar button (compact) |
| Wrapping top bar + compact bottom status bar | ✅ | menus + six-action SVG transport + rate/mode in the top bar; Space Play/Pause; left-aligned T+/rate status, bright bag pill, square-on-reload and recording controls in a 28 px bottom bar |
| Events as colored shapes (circle/square/triangle/…) customizable per sublevel, top-4 when collapsed, drag&drop to order | ✅ | one sublevel per event `kind`, 8 shapes + color picker (right-click), legend chips draggable, collapsed (or compact mode) shows top 4 only |

## UI refinements (2026-12-11 round 2)
| Request | Status | Where |
|---|---|---|
| Non-compactable timebar part (time/segments/events) has its own color, translucent when compact | ✅ | accent-tinted bg; `#timeline.compact` → 68% translucent + blur |
| Expanded timebar = half the screen height | ✅ | `#app` row `50vh` (compact → auto) |
| Event icons overflow fixed, event sublevels 70% taller | ✅ | 25 px sublevels, 13 px icons, `overflow:hidden` |
| Colliding event names hidden, hover reveals full name | ✅ | `.ev-name.faded {opacity:0}`, hover → 1 + bg |
| Day/night toggle as icon; top MissionViz brand removed | ✅ | sun/moon button in the compact bottom bar; General settings remains available through **Settings → General settings** |
| Custom theme-aware checkboxes | ✅ | shared `input[type="checkbox"]` styling: saturated blue light theme, brighter blue/dark check in night theme, hover/focus/disabled/forced-colors states |
| Top-left 3D overlay customizable: click HUD → settings topic picker; topics stack as name + value@T + units; translucent box, highlight on hover. No default T+/altitude — starts empty | ✅ | `#hud` (z-50, dark translucent, hover ring), `mviz-hud`, settings "HUD overlay" section, `renderHudTopics` in `clock.js` |
| Timebar left column: type icon + name + units per topic (position/quaternion/float/int/bool/text/image/sound/…) | ✅ | `topicDtype` + `typeIcon` in `state.js`, shown in every topic row |

## Round 3 (2026-12-11): orbit, vehicles, map layers, sparse/const data, HUD, segment lanes
| Request | Status | Where |
|---|---|---|
| Simulation runs past SECO: real orbit visible (T+6000 s, ~1.1 orbits, two-body Kepler propagation) | ✅ | generator propagates ECEF after SECO; rates up to 600× |
| Kick stage as its own vehicle (separates at SECO, lower orbit) | ✅ | part `kick_stage` |
| Satellite orbit with finer time step (0.25 s, max_points 24000) | ✅ | part `satellite`, 292–535 km elliptical |
| Better rocket models: TVC gimbal nozzles, engine count, grid fins, landing legs (deploy on low descent), satellite with solar panels, boat, control center building | ✅ | `buildPartModel` in `view3d.js`, model `kind` field |
| TF actually drives orientation (pitch-over, retro flip, tumble, spin) | ✅ | generator emits real quaternions; renderer composes ENU∘TF |
| 3D buildings from OpenStreetMap | ✅ (token-free) | Overpass + Cesium polygon extrusion, height-tagged, colored by height; NOTE: Cesium's official `CesiumOSMBuildings` tileset requires an ion token — that's why we use Overpass |
| Satellite imagery base map | ✅ | Esri World Imagery via UrlTemplateImageryProvider (token-free); pills OSM/Satellite/Bare |
| Sparse data (sample only on change) + per-topic time step | ✅ | `interp: "step"` hold-last-value sampling, stepped plot lines, per-topic `max_points` decimation in `main.py` |
| Constant variables shown with topics, gray 45° zebra | ✅ | `const: true` topics (aero/Cd, satellite name/mass, staff count, fw version) → zebra row + `const` tag |
| Overlapping segments (e.g. return burn during other activities) | ✅ | segments packed into stacked lanes (greedy interval assignment), variable-height sticky row |
| HUD overlay as a table (name\|value\|unit), multi-line for complex vars, draggable anywhere, fully minimizable, dark + translucent, less translucent on hover | ✅ | `#hud` dark rgba(13,15,20,.48→.85 hover), `#hud-table`, `wireHud` drag/minimize (persisted `mviz-hudpos`/`mviz-hudmin`), click row expands components |
| Compact timebar button: left side, pointing down | ✅ | `.tl-min` in the time row's label, ▾/▴ |

## Schema-2 trajectory/TF and compact timeline (verified batch)
| Request | Status | Where |
|---|---|---|
| Absolute `EphemerisSample` and relative/TF `RelativeState` messages, additive schema 2.0-bag with legacy compatibility | ✅ | `missionviz_msgs/msg/`, `bagio.py`, `rosbag.py`, `app/bagstore.py`, `app/encode.py`; 9 ephemeris + 6 relative-state demo topics |
| Settings-activated RViz-style TF tree with RGB axes/labels and flashy green parent-child links | ✅ | `plotting_tools/mapview/tf_tree.js` + `view3d.js`; Firefox verified 81 axis and 12 link entities, all hidden by the master toggle |
| Selected-topic counter bottom-left; density pills bottom-right | ✅ | `index.html`, `timebar.js`, `general.js`, bottom-bar CSS |
| Crowded dots aggregate and zoom restores values | ✅ | visible-window stride + 8 px crowd threshold; Firefox full-window bars and five-second zoom dots |
| Gentler zoom and dedicated event-kind drag handle | ✅ | bounded exponential wheel zoom, frozen-start Ctrl+drag, `.ev-drag-handle` |
| Compact selected periods to ~40 px with left-click menu and right-click toggle | ✅ | pure `timeline_map.js` shared by all geometry/mouse inversion; per-tab `compactPeriods` and config-v2 YAML |
| Portable view-config import/export | ✅ | `yaml.js` `toYaml()`/`fromYaml()`, `tabs.js loadViewConfig()`, `#view-config-input`; malformed input rejected |
| Dateline-safe all-track camera fit | ✅ | `frameAllTracks()` uses ECEF `BoundingSphere` and clears anchor transforms; direct WebGL readback verified a complete globe |
| Deep wiki guides | ✅ | `docs/wiki/trajectory.md`, `tf-tree.md`, `compact-time.md`, linked from the user guide and wiki index |

## Known limitations / open
- 2D plots convert to 3D automatically at the 3rd numeric topic (per spec); more than 2 curves on a 2D plot is done by mixing non-numeric topics (e.g. position) — say the word if you want N-curve 2D plots instead.
- OSM/terrain tiles need internet; the offline container falls back to the bare ellipsoid (by design).
- 3D plot is a custom retained-scene Canvas2D renderer (drag rotate / wheel zoom / double-click reset), not WebGL; its SVG export uses the same projected vector scene.
