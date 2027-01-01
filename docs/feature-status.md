# MissionViz — feature status report (user requests vs. implementation)

Last updated: 2026-12-25. Statuses: ✅ done & browser-verified · 🟡 partial · ⬜ not started

Maintainer-facing status log, not a user guide — the documentation home is
[docs/README.md](README.md); user workflows live in the [wiki task pages](wiki/README.md)
(`docs/user-guide.md` is the landing page); for the verification mapping
see [requirements.md](requirements.md). "Browser-verified" notes record manual
verification at the time of the change; the CI-automated checks are listed in
requirements.md.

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
| One data file → server → webapp | ✅ | ROS1 `.bag` now: recordings live in the MissionViz-Generator repo (`generator/cases/launch/*.bag`) via `missionviz_msgs` + rosbags; `backend/main.py` + `missionviz/reader.py (BagReader)` (catalog + windowed binary series) |
| ROS1 .bag storage with typed topics + `missionviz_msgs` package | ✅ | `generator/missionviz_msgs/` definitions (msg/*.msg, types.py, matrix.py, bagio.py constants) + the `generator/missionviz/` generation module (model/rules/orchestrator/translator + reader for read-back round-trips); **schema 3.0-bag** (object-based): flat data topics under their own free-form paths (never `/mviz/`), latched RecordingMeta on `/mviz/meta`, Event per message on `/mviz/events`, object snapshots on `/mviz/objects`; the `missionviz_msgs` package and the demo generator live in the `generator/` MissionViz-Generator submodule (`missionviz_msgs/` + `cases/launch/make_bag.py` + `write_demo_bag.py`), with the prebuilt bag committed at `generator/cases/launch/invented-ascent-multipart.bag` (the app default) |
| Schema 3.0-bag object model + Console tab | ✅ | Objects = time series of `missionviz_msgs/Object` snapshots on `/mviz/objects` written only on state change (id, label, `parent` = object tree ≠ TF tree, state active/deactivated, `visualization_msgs/Marker` geometry — no position fields); position lives in module-generated stored topics under `/mviz/position/<id>[/n]` (one per position segment, declared in `/mviz/meta`, flagged `generated: true` in the catalog) linked from the object via `PositionRef` records on `/mviz/objects/<id>/position`; topic membership via reserved `/mviz/objects/<id>/topics` TopicList (shared topics → repeated timeline rows); abstract objects need no position and have no generated topic; parse errors reported as plain text (never corrected) in `catalog.parse_errors` → permanent rightmost **Console** tab with error-count badge. Files: `missionviz_msgs/msg/Object.msg`/`TopicList.msg`/`PositionRef.msg`, `missionviz/reader.py (BagReader)`, `frontend/js/console.js`, `adaptCatalog` in `frontend/js/api.js`; normative doc `docs/schema-v3-bag.md`; tests `tests/test_objects_schema.py` |
| Server-side loading/decimation, binary series to browser | ✅ | `GET /api/topics/<path>?t0&t1&max_points` (uint32+JSON header + raw f8 columns, ETag/immutable), LRU in `backend/cache.py`, `topicfetch.js` in the frontend |
| Append-style bag builder for producers/notebooks | ✅ | `missionviz_msgs/rosbag.py` `Rosbag`: `append(topic, t, msg_type=..., fields={...})` / `append_series(...)`, auto `header.stamp`, latching, atomic publish on close; demo example rewritten to use it; `bagio.write_bag` wraps it |
| Refresh button + auto-refresh on .bag change (notebook recompute) | ✅ | `POST /api/reload` + `GET /api/watch` SSE with diff (added/removed topics, per-topic t0/t1/msg-count) in `backend/watcher.py`; bottom-bar ⟳ (`#btn-refresh`, arrow becomes a square while pressed/busy) + bright bag-status pill + auto toggle (`mviz-autorefresh`), `js/watch.js`/`activitybar.js`; refresh swaps data **in place** (`js/reload.js` — no page reload, panes/plots/selections/theme survive). Producers replace the bag atomically (tmp file + `os.replace`, see the builder below), so watch/reload picks up notebook recomputes — a server restart is not routinely required; compose volume `./generator/cases/launch` + `MVIZ_BAG` |
| Topic multi-selection with circle indicators + Excel ctrl/shift dynamics + X/Y counter | ✅ | `.tsel` circle left-most in topic rows (`timebar.js`: `selectTopic`/`toggleTopicCircle`/`updateTopicSelClasses`, `state.topicSel`); plain click = exclusive, ctrl = toggle, shift = range from anchor; circle click = toggle. The `X/Y selected` counter (`#tl-selcount`) is the **bottom status bar's left-most item** (moved out of the TIME row); density pills sit at the bottom bar's right |
| Dragging 2–3 selected topics onto a pane auto-plots: 1 vs time, 2 X-vs-Y, 3 → 3D | ✅ | `application/x-mviz-topics` drag payload, `dropSelectionOnPane` in `panes.js`; `pane.mode="xy"`/`pane.xy` rendered by `plot2d.js` (X sampled on its t grid, Y sampled at those times; click seeks to nearest point's t); 3 topics → `plot3d` pane. The multi-selection payload is built in **recording/timeline order** (`allTopicKeys()` filtered by the selection), so XY/3D axes follow timeline order — not click/selection order |
| Topic filter search bar in the TIME row (replaces the "TIME" text) | ✅ | `#tl-search` in the TIME row label next to the `.tl-toggle` compact button, `applyTopicFilter()` in `timebar.js`, persisted `mviz-search`; matches part id/label, topic name, topic path. The selected-topic counter is no longer in this row — it lives in the bottom bar (see above) |
| View tabs, name+color in settings, persisted | ✅ | `#tabbar` grid row 2, `tabs.js` (`state.tabs[]`, `state.panes` = active tab's array, mutated in place), `mviz-tabs` localStorage. **First run** (no saved `mviz-tabs`) opens a default "Tab 1" with a globe pane + floating altitude-profile pane (`main.js`); the `+` button creates a new **empty** tab (no 3D view) whose placeholder accepts drops |
| Save view configuration as YAML from the File menu (this tab / all tabs, one entry per tab) | ✅ | File ▸ "Save view config — this/all tabs (.yaml)", `saveViewConfig` + `toYaml` in `tabs.js` |
| Per-pane export from the settings inspector: PNG/JPG (any view), CSV+SVG (2D/3D plots) | ✅ | pane header click selects the pane; export buttons in each tool's `props()` (`data-exp`), `exportpane.js` (globe uses `preserveDrawingBuffer`; CSV via `paneRows`; 3D forces `_draw3d()` and serializes the exact retained current-camera scene through `scene.js` as absolute vector geometry). **Fidelity rules (CI-tested):** PNG/JPG always render light-theme on an opaque white background regardless of UI theme; SVG exports use light geometry on a transparent background; the user theme and Cesium capture state are restored synchronously (`forceLightTheme`/`restoreUserTheme` in `theme.js`). Scope: CSV and the fixed 900×560 single-scale 2D SVG use the loaded, potentially decimated browser series and are not WYSIWYG (no dual axes/cursor/events/selection/step/ParaView colors/scalar bar); the raw-tab TXT download is the undecimated full text; the File menu adds view-config YAML and .bag download |
| 2D/3D plot settings: axis min/max auto-vs-fixed; selection filter-vs-highlight (segment name shown); events overlay | ✅ | `pane.limits`/`pane.limits3` (auto checkbox + min/max inputs), `pane.selMode` filter/highlight (`overlayPlugin` shades the selection + `timeSel.name`; 3D dims out-of-selection points), `pane.showEvents` (2D vertical lines per event kind, 3D/X-Y rings on nearest point) |
| Timebar playhead auto-centers (clamped at 0/end) + skip buttons ⏮/⏭ to prev/next event or segment boundary | ✅ | `centerTimeView` in `clock.js` (throttled while playing, on every seek). Around active compact geometry only the **automatic visible-window recentering** is suppressed (`stableCenteredView` in `timeline_map.js`) — the clock, playback, and playhead keep running, with no delayed catch-up jump in either direction; explicit seeks may still recenter. The playhead `#playhead` carries the clamped `#ph-time` pill. Prev/next marker skipping lives in the **top transport** (`#btn-skip-prev`/`#btn-skip-next`, wired in `toolbar.js`, enabled/disabled by `updateSkipButtons()` in `timebar.js` over `prevMarker`/`nextMarker` = event times + segment boundaries); the old hover-revealed `#playhead-zone`/`#skip-bar` was removed |
| TIME row darker also in compact mode | ✅ | `#timeline.compact .tl-row.time` keeps the 18% accent tint (rule placed after the shared compact rule) |
| Electronics bay with power + datalink, no visual | ✅ | object `electronics_bay` (object-tree child of `vehicle`, position in the generated relative-state topic `/mviz/position/electronics_bay`): connected `/electrical/electronics_bay/power_consumption`, `/telecom/electronics_bay/datalink_throughput` |
| Time/segments/events always visible while scrolling | ✅ | sticky rows in `#timeline` |
| Compact timebar keeping time/segments/events | ✅ | `.tl-toggle` ▾ button in the sticky TIME row label / View menu; **also frees the grid row** (`#app.compact-tl` → `auto` height, the freed space goes to the 3D view) |
| Upload recording (File > Open) | ✅ | `POST /api/recording?filename=x.bag` (raw .bag upload) |

## Map / 3D view
| Request | Status | Where |
|---|---|---|
| OpenStreetMap base map (like the screenshot) | ✅ | `OpenStreetMapImageryProvider` (constructor API in Cesium 1.148), OSM/Bare pills, bare-ellipsoid fallback offline |
| Additional map features: inclination/trajectory/profile overlays | ✅ | tracks + track data points, terrain with depth, graticule; info layers are **six hardcoded whole-ellipsoid tint shells** (`LAYER_STYLE` in `view3d.js`: sun illumination night shading, sun elevation dusk glow, humidity, wind speed, pressure, temperature) — not per-region data overlays |
| KSP-style 3D view options | ✅ | bottom-center house **Iso** Home (true 45° / −35.264° free camera), Top view/Orbit tabs + Labels/Traces/Points chips per globe pane |
| NED indicator, changeable standard on click | ✅ | click the widget → an NED / ENU / ECEF **chooser menu** opens (it does not cycle directly); choice persisted as `mviz-ned` (`panes.js` context menu, `drawNED` in `view3d.js` uses the camera `viewMatrix`) |
| Floating views over the globe; 3D view reclaims the freed space | ✅ | ⤢ button next to ✕ (draggable, resizable, docks back); `layoutGrid()` re-expands remaining panes (verified: globe 255→511 px wide when the plot floats) |
| Per-part trace on/off | ✅ | part context menu + inspector "trace" checkbox; part visibility (`partVis`) and trace state are **session-only** — deliberately not persisted across reloads |
| Selected segment → only that time data shown | ✅ | globe tracks/points, 2D plots, 3D plot all filtered to [t0,t1]; **timeline now highlights it**: segment `.sel`, event markers, topic dots & lifetime lines `.in-sel` (bug fixed 2026-12-11) |
| Data points visible in all views | ✅ | timeline dots (density pills), plot point markers + current-time points, globe track points |
| Hover highlight 3D ↔ timeline | ✅ | `setHoverPart` |
| Right-click a curve to remove it | ✅ | context menu on plot canvas: Remove curve / move to other axis |

## Plots
| Request | Status | Where |
|---|---|---|
| Multiple curves on one 2D plot | ✅ | drop topics onto the same plot pane |
| Combine with 2 y-axes | ✅ | different units → right axis `y1`; inspector can move curves between axes |
| 3D plot from 3 numeric topics, green/blue/red axes, reject binary/text | ✅ | two creation paths with different axis ordering: **sequential single-topic drops** (plain drop converts a 2D plot at the 3rd numeric topic; shift-drop starts/extends a 3D plot) assign axes in **drop order** (X green, Y blue, Z red); dragging a **multi-selection** of 3 topics assigns axes in **recording/timeline order** (payload built from `allTopicKeys()`). Binary ({0,1})/text/matrix/quaternion/relative-state topics rejected with a toast; matplotlib-style cube surrounds data with outer axes, nice ticks, names/units, and rotation-aware label thinning |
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
| Wrapping top bar + compact bottom status bar | ✅ | menus + six-action SVG transport (Start → Previous → Play/Pause → Next → End → Loop) + rate (1/10/20/60/100/200/240/600×) + mode (Loop/Once/Backwards) in the wrapping top bar; Space Play/Pause outside editable controls; bottom bar (28 px): selected-topic counter left-most, then left-aligned Playing/Paused · T+ · rate · mode status, density pills, theme, bright bag pill, square-on-reload ⟳ and auto-refresh at the right |
| Events as colored shapes (circle/square/triangle/…) customizable per sublevel, top-4 when collapsed, drag&drop to order | ✅ | one sublevel per event `kind`, 8 shapes + color picker (right-click), legend chips draggable, collapsed (or compact mode) shows top 4 only |

## UI refinements (2026-12-11 round 2)
| Request | Status | Where |
|---|---|---|
| Non-compactable timebar part (time/segments/events) has its own color, translucent when compact | ✅ | accent-tinted bg; `#timeline.compact` → 68% translucent + blur |
| Expanded timebar = up to 40% of the screen height | ✅ | `#app` grid row `minmax(160px, 40vh)` (compact → `auto` via `#app.compact-tl`; CI-enforced by `test_css_hooks`) |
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
| Kick stage as its own vehicle (separates at SECO, lower orbit) | ✅ | object `kick_stage` (deactivated at T+6000 s) |
| Satellite orbit with finer time step (0.25 s, max_points 24000) | ✅ | object `satellite` (object-tree child of `kick_stage`), 292–535 km elliptical |
| Better rocket models: TVC gimbal nozzles, engine count, grid fins, landing legs (deploy on low descent), satellite with solar panels, boat, control center building | ✅ | object geometry = `visualization_msgs/Marker` in `Object` snapshots, rendered by `buildMarkerModel` in `view3d.js` (CUBE/SPHERE/CYLINDER primitives, MESH_RESOURCE glTF/GLB; scale × `MODEL_SCALE=100` display exaggeration) |
| TF actually drives orientation (pitch-over, retro flip, tumble, spin) | ✅ | generator emits real quaternions; renderer composes ENU∘TF |
| 3D buildings from OpenStreetMap | ✅ (token-free) | Overpass + Cesium polygon extrusion, height-tagged, colored by height; NOTE: Cesium's official `CesiumOSMBuildings` tileset requires an ion token — that's why we use Overpass |
| Satellite imagery base map | ✅ | Esri World Imagery via UrlTemplateImageryProvider (token-free); pills OSM/Satellite/Bare |
| Sparse data (sample only on change) + per-topic time step | ✅ | `interp: "step"` hold-last-value sampling, stepped plot lines, per-topic `max_points` decimation in `main.py` |
| Constant variables shown with topics, gray 45° zebra | ✅ | `const: true` topics (aero/Cd, aero/Cm, satellite name/mass, staff count, fw version) → zebra row + `const` tag |
| Overlapping segments (e.g. return burn during other activities) | ✅ | segments packed into stacked lanes (greedy interval assignment), variable-height sticky row |
| HUD overlay as a table (name\|value\|unit), multi-line for complex vars, draggable anywhere, fully minimizable, dark + translucent, less translucent on hover | ✅ | `#hud` dark rgba(13,15,20,.48→.85 hover), `#hud-table`, `wireHud` drag/minimize (persisted `mviz-hudpos`/`mviz-hudmin`), click row expands components |
| Compact timebar button: left side, pointing down | ✅ | `.tl-toggle` chip in the TIME row's label (▾ expanded / ▸ compact), plus the View menu "Compact timeline" entry |

## Trajectory/TF and compact timeline (verified batch)
| Request | Status | Where |
|---|---|---|
| Absolute `EphemerisSample` and relative/TF `RelativeState` messages | ✅ | `missionviz_msgs/msg/`, `bagio.py`, `rosbag.py`, `missionviz/reader.py (BagReader)`, `backend/encode.py`; 9 ephemeris + 5 relative-state free-form demo topics + 11 generated object position topics under `/mviz/position/<id>` |
| RViz-style TF display overlay (RGB frame axes/labels, green parent-child links) | ❌ Removed | Display overlay removed at user request — object labels identify objects on the globe. The functional TF graph (`plotting_tools/mapview/tf_tree.js`) is retained for relative-object poses, located events, and ATC camera attach |
| Selected-topic counter bottom-left; density pills bottom-right | ✅ | `index.html`, `timebar.js`, `general.js`, bottom-bar CSS |
| Crowded dots aggregate and zoom restores clickable dots | ✅ | dot stride from visible-window samples + 8 px crowd threshold; adjacent samples merge into **non-interactive crowd bars** (deliberately no per-sample hover tooltip), zooming back in restores individual clickable dots; Firefox full-window bars and five-second zoom dots |
| Gentler zoom and dedicated event-kind drag handle | ✅ | bounded exponential wheel zoom, frozen-start Ctrl+drag, `.ev-drag-handle` |
| Compact selected periods to ~40 px with left-click menu and right-click toggle | ✅ | pure `timeline_map.js` shared by all geometry/mouse inversion; per-tab `compactPeriods` and config-v2 YAML |
| Portable view-config import/export | ✅ | `yaml.js` `toYaml()`/`fromYaml()`, `tabs.js loadViewConfig()`, `#view-config-input`; malformed input rejected |
| Dateline-safe all-track camera fit | ✅ | `frameAllTracks()` uses ECEF `BoundingSphere` and clears anchor transforms; direct WebGL readback verified a complete globe |
| Deep wiki guides | ✅ | `docs/wiki/trajectory.md`, `tf-tree.md`, `compact-time.md`, linked from the user guide and wiki index |

## Matrix/raw/message inspection, System theme, export fidelity (verified batch)
| Request | Status | Where |
|---|---|---|
| Matrix constants (`std_msgs/Float64MultiArray`) render as labeled tables with dimensions/units; rejected as scalar plot inputs | ✅ | `missionviz_msgs/matrix.py` layout/label codec (`mviz-row-labels:`/`mviz-column-labels:` namespaced dimension labels), `matrixview.js` table renderer, JSON wire envelope with aligned decimation; demo `aero/Cd` and `aero/Cm` are labeled body-frame 3×3 matrices |
| **Inspect topic** opens/reuses a named raw tab with every undecimated ROS message (nested fields, deterministic text), Refresh, and Download .txt; only the topic identity persists | ✅ | `GET /api/topic-text/<path>` in `backend/main.py` + `missionviz/reader.py` (BagReader); `topicinspect.js` + `plotting_tools/rawtopic/rawtopic.js` (`RawTopicTool`, stale-request protection); `rawTopic: {partId, topicName}` serialization in `tabs.js` — fetched text is never persisted |
| Clicking a timeline data dot selects exactly one ROS message (never a multi-selection); Settings shows complete deterministic plain text with Copy full message and native partial-text selection/copy; reload drops vanished samples and stale requests cannot render | ✅ | `GET /api/topic-message/<path>?t=` (1.1 µs match); `state.messageSel` (exactly one) kept independent from the topic multi-selection; `messageinspect.js` + `messageSelMatches()`/request-sequence checks in `timebar.js`. Dots are the **loaded/retained browser samples** (server-decimated per topic `max_points`), not every raw message, and have **no value-hover tooltip** — clicking is the inspection gesture |
| Fresh profiles default to **System** theme and follow live OS light/dark changes; explicit Light/Dark choices persist and override the OS; pre-paint resolution avoids a theme flash | ✅ | `theme.js` (`state.themePref` = "system" default, `matchMedia` listener, `mviz-theme`); System/Light/Dark pills in General settings. The bottom-bar sun/moon button **pins an explicit effective Light/Dark choice and thereby leaves System** (`toolbar.js` → `applyTheme`) |
| PNG/JPG exports always light-on-white; SVG exports light geometry on transparent backgrounds; 3D SVG is the exact current projected vector scene; user theme restored synchronously | ✅ | `exportpane.js` + `forceLightTheme`/`restoreUserTheme` (`theme.js`); verified byte-identical across themes in the CI Chromium workflow. Scope notes: PNG/JPG are light on **opaque white** (only SVG omits the background); the raw-tab TXT download is **undecimated** full text, while CSV and the 2D SVG use the **loaded, potentially server-decimated** browser series (`paneRows`); the 2D SVG is a fixed 900×560 lightweight single-scale vector chart — **not WYSIWYG** (no dual axes, cursor, events, selection shading, step lines, ParaView colors, or scalar bar); the 3D SVG is the exact current view |
| Globe PNG/JPG export includes the full current map status: labels, dots, NED widget | ✅ | `drawGlobeOverlays()` in `exportpane.js` composites the DOM overlays that live outside the WebGL canvas onto the capture: the label overlay (SVG arrows/diamond tips/boxes + HTML label text, objects and events) and the NED widget canvas; tracks, track-point dots, models, TF axes, graticule and info layers are Cesium entities already in the canvas. UI chrome (pane header, tool buttons, view-tab chips) and the global draggable HUD are deliberately excluded. Contract-tested in `tests/test_theme_export.py` |
| Real-browser workflows run in CI, not manual-only | ✅ | `.github/workflows/ci.yml` `browser` job: six real-Chromium workflows in `tests/test_browser_workflows.py` (System theme live updates, compact playhead/scroll/transport, actual forward/backward playback with recentering suppressed around compact spans, matrix/raw-tab + single-message clipboard, byte-identical light exports, viewer/overlay teardown across rebuild/replacement/tab switch); `build-image` waits for `test` + `js-syntax` + `browser` |
| Documentation screenshots recomputed from the real UI | ✅ | `scripts/doc_images_manifest.json` (28 deterministic real-Chromium captures) driven by `scripts/make_doc_images.py` + `frontend/js/docshots.js` states; `.github/workflows/doc-images.yml` runs on pushes to `master`/`main` **and manual dispatch only** (not tags/PRs), auto-commits changed `docs/images/` with `[skip ci]`; wiring checked by `test_doc_images_automation` |

## Event locations + movable arrow labels (verified batch)
| Request | Status | Where |
|---|---|---|
| Events can carry a location inside the .bag, assigned as one of the two position messages (`EphemerisSample` absolute / `RelativeState` TF-relative) | ✅ | `missionviz_msgs/msg/Event.msg` `position_kind` + `ephemeris`/`relative` fields; `bagio.event_fields()` writes them, `missionviz/reader.py` `BagReader._read_events` serves `events[].position`; demo events: liftoff/max-Q/satellite-separation/booster-impact (ephemeris), fairing-impact (relative to the vehicle body) |
| Located events on the earth view | ✅ | `eventCartesian()` in `plotting_tools/mapview/view3d.js` (ephemeris with ICRF/TEME→ECEF conversion; relative resolved through the pane TF graph at the event time, `earth` = ECEF origin), drawn by the HTML label overlay |
| Event selection tree (folders by timebar kind, "visualize all" at top) in the 3D view, 2D and 3D plots | ✅ | `PlottingTool.eventTreeHtml()/wireEventTree()` (`plotting_tool.js`) — the single home for a pane's event controls (master "show events" toggle + tree; the old "events" row in "Data & selection" was removed); shown in `MapViewTool.props`, `Plot2DTool` and `Plot3DTool` props; selection is **per pane** (`pane.evSel`, null = all) persisted in the tab config (`mviz-tabs`), and toggles redraw in place (`refreshEventViews()`) so the globe camera never resets |
| 2D plots: events as horizontal bars (alternative to vertical lines) | ✅ | pane option `evBars` (persisted in the tab config), chosen in the pane's "Events in this view" section via the **display** select (`#pp-evdisplay`: vertical lines / horizontal bars); bars use the timebar kind colors with white bold names and a darker outline, are auto-arranged in rows so they never stack (`arrangeLabels` with extended ring `distances`), and each bar is tied to its exact time by a label-style arrow (H/V/45° segments + diamond tip, `arrowPath`/`boxEdgeAnchor`/`diamondPoints`); X-vs-Y plots keep their rings; same per-pane event selection applies |
| Timeline events show no hover tooltips (old tag method removed) | ✅ | the `title` attributes on `.ev-mark` markers and `.ev-name` labels in `timebar.js` were removed; event info comes from the colored name labels, click still seeks, right-click still opens the shape/color menu |
| Crisp (non-pixelated) earth-view labels: HTML overlay instead of the Cesium label texture | ✅ | `.globe-labels` overlay in `view3d.js` (`updateLabelOverlay`), updated on clock tick / camera change / resize; vehicle tags + located event labels |
| Labels movable by dragging, tied to the anchor by an arrow of horizontal/vertical/45° segments with a diamond at the tip; letters translucent white (65%) | ✅ | `labelarrow.js` (`arrowPath`, `diamondPoints`, `shapePrimitives` — pure, node-tested by `tests/labelarrow.test.mjs`); globe drag offsets persist in `mviz-labeloff`, 3D-plot offsets in the tab config (`evLabelOff` in `tabs.js` PANE_FIELDS); double-click resets |
| Object vs event labels are visually distinct | ✅ | object tags (vehicles, satellites…) are **rectangles** with bold upright white letters; event labels are **parallelograms** (top edge shifted right, `LABEL_SLANT`) with a darker outline (`darkenColor`) and white italic letters — `labelBoxPoints()` in `labelarrow.js`, drawn as vector SVG polygons on the globe and canvas/SVG polygons in 3D plots; arrows attach to the slanted edge (`boxEdgeAnchor(..., slant)`) |
| Labels arrange automatically so they never overlap | ✅ | `arrangeLabels()` (greedy: desired spot first, then candidate rings around the anchor; dragged labels are fixed obstacles); off-screen anchors are skipped instead of piling up at pane edges |
| Globe camera frames the tracks on load even for global/orbital recordings | ✅ | `frameAllTracks()`/`frameIsometric()` place the camera manually in ECEF (`setViewEcef()`) when the track bounding sphere is centred deep inside the Earth (degenerate local frame made `flyToBoundingSphere` land on an arbitrary longitude — possibly the antipode, hiding every track and label) |
| Event + vehicle colors match the timebar (kind `evStyle` color / part color) | ✅ | arrow + diamond + marker use the kind/part color; label text stays translucent white |
| 3D-plot event markers use the timebar-selected shape per kind (not a circle) | ✅ | `shapePrimitives()` in `scene3d.js` draws the selected shape (circle/square/triangle/diamond/star/cross/pentagon/hexagon) at the nearest data point, plus the draggable arrow label |

## Known limitations / open
- 2D plots convert to 3D automatically at the 3rd numeric topic (per spec); more than 2 curves on a 2D plot is done by mixing non-numeric topics (e.g. position) — say the word if you want N-curve 2D plots instead.
- OSM/terrain tiles need internet; the offline container falls back to the bare ellipsoid (by design).
- 3D plot is a custom retained-scene Canvas2D renderer (drag rotate / wheel zoom / double-click reset), not WebGL; its SVG export uses the same projected vector scene.
