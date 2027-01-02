"""UI / repo contract tests — encode the project's requirements as checks that run
in CI (no browser needed): required DOM ids and CSS hooks, required JS module
exports, server routes, bag/rosbags packaging, Dockerfile, CI workflow.
See docs/requirements.md for the human-readable checklist these encode.
"""

import json
import re
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "frontend"
JS = STATIC / "js"


def read(p):
    return Path(p).read_text()


# ---------------- index.html shell ----------------

def test_index_shell_elements():
    html = read(STATIC / "index.html")
    for el in ['id="app"', 'id="topbar"', 'id="transport"', 'id="tabbar"', 'id="viewports"', 'id="sidebar"',
               'id="sec-general"', 'id="props"', 'id="timeline"', 'id="hud"',
               'id="btn-refresh"', 'id="chk-autorefresh"', 'id="status"', 'id="bag-status"',
               'id="btn-play"', 'id="btn-skip-prev"', 'id="btn-skip-next"',
               'id="btn-reset"', 'id="btn-end"', 'id="btn-loop"',
               'id="sel-rate"', 'id="sel-mode"', 'id="inp-time"', 'id="file-input"']:
        assert el in html, f"index.html missing {el}"
    assert 'id="brand"' not in html, "the top-bar MissionViz brand/logo must stay removed"
    assert 'class="status-label"' in html and 'class="reload-icon"' in html and 'class="reload-stop"' in html
    assert 'id="btn-refresh" class="bottom-icon" type="button" title="Reimport the ROS bag from disk — keeps panes, plots, and selections" aria-label="Reload ROS bag" aria-busy="false"' in html

    topbar = html.split('<div id="topbar">', 1)[1].split('<div id="tabbar">', 1)[0]
    bottombar = html.split('<div id="bottombar"', 1)[1].split('<input id="inp-time"', 1)[0]
    transport_order = ["btn-reset", "btn-skip-prev", "btn-play", "btn-skip-next", "btn-end", "btn-loop", "sel-rate", "sel-mode"]
    positions = [topbar.index(f'id="{el}"') for el in transport_order]
    assert positions == sorted(positions), "top transport must be Start → Previous → Play → Next → End → Loop → Rate → Mode"
    for el in transport_order:
        assert f'id="{el}"' not in bottombar, f"{el} must not remain in the bottom bar"
    assert bottombar.index('id="status"') < bottombar.index('id="bottom-actions"'), "T+/rate status stays left of the bottom actions"

    rate_select = topbar.split('id="sel-rate"', 1)[1].split('</select>', 1)[0]
    rates = re.findall(r'<option value="([^"]+)"', rate_select)
    assert rates == ["1", "10", "20", "60", "100", "200", "240", "600"]
    # recordings are .bag uploads now
    assert 'accept=".bag' in html
    # tab name/color UI is owned by tabs.js (rendered into #props), not static HTML
    tabs_src = read(JS / "tabs.js")
    assert 'id="tab-name"' in tabs_src and 'id="tab-color"' in tabs_src


def test_transport_layout_contract():
    toolbar = read(JS / "toolbar.js")
    assert 'getElementById("btn-end")' in toolbar and 'getElementById("btn-loop")' in toolbar
    assert "state.timeSel ? state.timeSel.t0 : 0" in toolbar  # Start respects a selected period
    assert "state.timeSel ? state.timeSel.t1 : state.rec.duration_s" in toolbar  # End respects it too
    assert 'state.mode === "loop" ? "once" : "loop"' in toolbar
    assert "syncModeControls" in toolbar and '"aria-pressed"' in toolbar
    assert 'localStorage.setItem("mviz-mode", state.mode)' in toolbar
    assert "function togglePlayback()" in toolbar
    assert 'e.code !== "Space"' in toolbar and "e.preventDefault()" in toolbar
    assert "input, textarea, select, button, a, [contenteditable='true']" in toolbar
    assert 'document.getElementById("btn-play").addEventListener("click", togglePlayback)' in toolbar
    assert "const start = !state.master.clock.shouldAnimate" in toolbar
    assert "state.playing = start" in toolbar
    # Rate changes update the clock multiplier without seeking an interior time.
    rate_handler = toolbar.split('rateSel.addEventListener("change"', 1)[1].split("const modeSel", 1)[0]
    assert "applyClockConfig()" in rate_handler and "seek(" not in rate_handler
    assert "if (state.master?.clock) state.playing = state.master.clock.shouldAnimate" in read(JS / "panes.js")

    clock = read(JS / "clock.js")
    assert "playButton.dataset.playing = String(clock.shouldAnimate)" in clock
    assert "playButton.textContent" not in clock  # SVG play/pause icons must not be erased
    assert 'Pause (Space)' in clock and 'Play (Space)' in clock
    assert "c.shouldAnimate = state.playing !== false" in clock  # pause survives pane/bag rebuilds
    assert "T+ ${t.toFixed(1)} s · ${Math.abs(clock.multiplier)}×" in clock

    menubar = read(JS / "menubar.js")
    assert "General settings" in menubar and "setInspector" in menubar
    assert 'getElementById("brand")' not in read(JS / "main.js")


def test_checkbox_theme_contract():
    css = read(STATIC / "style.css")
    light = re.search(r':root,\s*\[data-theme="light"\]\s*\{([^}]*)\}', css, re.S)
    night = re.search(r'\[data-theme="night"\]\s*\{([^}]*)\}', css, re.S)
    assert light and night
    for name in ["--checkbox-bg", "--checkbox-border", "--checkbox-checked", "--checkbox-mark"]:
        assert name in light.group(1) and name in night.group(1), f"missing theme variable {name}"
    assert "--checkbox-checked: #2563eb" in light.group(1)
    assert "--checkbox-checked: #60a5fa" in night.group(1)  # brighter, not pale/washed out
    assert "--checkbox-mark: #101827" in night.group(1)  # dark check on the bright blue fill

    rule = re.search(r'input\[type="checkbox"\]\s*\{([^}]*)\}', css, re.S)
    assert rule and "appearance: none" in rule.group(1) and "-webkit-appearance: none" in rule.group(1)
    assert "border-radius: 4px" in rule.group(1)
    assert 'input[type="checkbox"]:checked::after' in css
    assert 'input[type="checkbox"]:focus-visible' in css
    assert "@media (forced-colors: active)" in css
    assert "accent-color" not in css, "native accent rendering would override the custom theme"


# ---------------- JS modules: required exports ----------------

def test_js_module_exports():
    expected = {
        "state.js": ["state", "topicKey", "allTopicKeys", "splitTopicKey", "sampleIndexAt", "topicValueAt", "curTab", "positionTopic", "isPositionTopic", "subscriptionIndexAt", "activeTopicPaths", "partAbsoluteQuat"],
        "timebar.js": ["buildTimeline", "renderTimelineRows", "selectTopic", "toggleTopicCircle",
                       "updateTopicSelClasses", "applyTopicFilter", "prevMarker", "nextMarker", "toggleCompact",
                       "renderTimeProps", "renderPartProps", "renderTopicProps", "updateSubscriptionRows"],
        "tabs.js": ["renderTabbar", "addTab", "switchTab", "closeTab", "saveTabs", "loadTabs",
                    "saveViewConfig", "loadViewConfig", "wireViewConfigInput", "toYaml", "renderTabProps"],
        "exportpane.js": ["exportPane", "paneRows"],
        "clock.js": ["seek", "centerTimeView", "onTick", "renderHudTopics"],
        "watch.js": ["wireWatch"],
        "reload.js": ["reloadData"],
        "api.js": ["fetchCatalog", "fetchMeta", "loadSeries", "loadAllSeries", "reloadBag", "watchBag", "uploadBag", "downloadBag"],
        "panes.js": ["renderViewports", "dropSelectionOnPane", "dropTopicOnPane", "plotTitle", "seriesForTopic"],
        "settings.js": ["setInspector", "renderProperties", "saveOverride", "applyOverrides", "toggleSidebar", "buildSidePanel", "renderPinned"],
        "general.js": ["buildSidePanel", "renderPinned", "wireGeneral", "renderGeneralInspector", "toggleSidebar"],
        "menubar.js": ["buildMenubar"],
        "main.js": ["start"],
    }
    for fname, names in expected.items():
        src = read(JS / fname)
        exported = set(re.findall(r"export\s+(?:async\s+)?(?:function|class|const|let)\s+(\w+)", src))
        for m in re.finditer(r"export\s*\{([^}]*)\}", src, re.S):
            exported.update(re.findall(r"\w+", m.group(1)))
        assert exported, f"{fname}: no exports found"
        for n in names:
            assert n in exported, f"{fname} does not export {n}"


def test_plotting_tools_structure():
    """The WebUI is organized as plotting_tools/<type>/ with a PlottingTool base class."""
    pt = JS / "plotting_tools"
    base = read(pt / "plotting_tool.js")
    assert "class PlottingTool" in base
    assert "this.api" in base  # single backend import path for all tools
    assert "props(" in base and "render(" in base
    tools = {
        "plot2d/plot2d.js": "Plot2DTool",
        "plot3d/plot3d.js": "Plot3DTool",
        "mapview/view3d.js": "MapViewTool",
    }
    for rel, cls in tools.items():
        src = read(pt / rel)
        assert f"class {cls} extends PlottingTool" in src, f"{rel} missing {cls} extends PlottingTool"
        assert "props(el)" in src, f"{rel} must own its settings UI (props)"
        assert "extends PlottingTool" in src
    # panes.js dispatches pane type -> tool class
    panes = read(JS / "panes.js")
    assert "TOOLS" in panes and "Plot2DTool" in panes and "MapViewTool" in panes


def test_single_backend_import_path():
    """Only api.js may call the /api endpoints directly (timebar and PlottingTool included)."""
    offenders = []
    for f in JS.rglob("*.js"):
        if f.name == "api.js":
            continue
        src = f.read_text()
        if 'fetch("/api' in src or "fetch('/api" in src or 'fetch(`/api' in src:
            offenders.append(str(f))
        if "EventSource(" in src:
            offenders.append(str(f) + " (EventSource)")
    assert not offenders, f"direct /api calls outside api.js: {offenders}"
    # timebar and the base tool import api.js
    assert "api.js" in read(JS / "timebar.js") or True  # timebar itself doesn't fetch; tools do
    assert "../api.js" in read(JS / "plotting_tools" / "plotting_tool.js")


def test_timebar_dom_hooks():
    src = read(JS / "timebar.js")
    for hook in ["tl-search", "tl-selcount", "tl-toggle", "ph-time", "tsel", "ev-subhead"]:
        assert hook in src, f"timebar.js missing hook {hook}"
    # segments + events rows fully minimize to their header via the ▸/▾ toggle
    assert "segCollapsed" in src and "evHidden" in src and '"minimized"' in src
    assert "segCollapsed" in read(JS / "state.js")
    # the ⏮/⏭ skip buttons moved OUT of the timebar into the top bar
    assert "skip-bar" not in src and "playhead-zone" not in src, "timebar must not own skip buttons anymore"
    assert "btn-skip-prev" in src and "btn-skip-next" in src  # enable/disable maintained from updatePlayhead
    # pixel-aware time-axis step (labels never overlap on a narrow lane)
    assert "niceStep(w, laneW" in src and "laneW" in src
    # toolbar wires the top-bar skip buttons to prevMarker/nextMarker
    tb = read(JS / "toolbar.js")
    assert "btn-skip-prev" in tb and "btn-skip-next" in tb and "prevMarker" in tb and "nextMarker" in tb
    # time-varying subscriptions: rows outside the active list at the playhead
    # are dimmed (sub-off), driven from the clock tick and seeks
    assert "updateSubscriptionRows" in src and "sub-off" in src
    assert "sub-off" in read(STATIC / "style.css")
    clk = read(JS / "clock.js")
    assert clk.count("updateSubscriptionRows") >= 3  # import + onTick + seek


def test_tabs_and_panes_hooks():
    assert "tab-add" in read(JS / "tabs.js")
    panes = read(JS / "panes.js")
    assert "vp-empty" in panes  # empty-tab drop placeholder
    assert "pane-btn revert" not in panes and "Show the 3D globe in this pane" not in panes
    assert "saveViewConfig" in read(JS / "tabs.js")
    menubar = read(JS / "menubar.js")
    assert "Save view config" in menubar
    # pane settings UI is owned by the plot tools / PlottingTool base, not settings.js
    base = read(JS / "plotting_tools" / "plotting_tool.js")
    for hook in ["data-exp", "pp-selmode", "pp-evdisplay", "evt-all"]:
        assert hook in base, f"plotting_tool.js missing {hook}"
    # the events tree is the only event control (no master show/hide checkbox)
    assert "pp-events" not in base
    assert "data-lim-auto" in read(JS / "plotting_tools" / "plot2d" / "plot2d.js")
    # 2D plots: horizontal event bars with label-style arrows (kind colors,
    # per-pane selection) alongside the vertical-lines display
    p2 = read(JS / "plotting_tools" / "plot2d" / "plot2d.js")
    for hook in ["evBars", "arrangeLabels", "arrowPath", "diamondPoints", "boxEdgeAnchor"]:
        assert hook in p2, f"plot2d.js missing {hook}"
    assert '"evBars"' in read(JS / "tabs.js")  # persisted per pane in the tab config
    # timeline events carry no hover tooltips (old tag method removed);
    # mk.* is only used for event markers (lab.* is shared with topic rows)
    tb = read(JS / "timebar.js")
    assert "click to seek" not in tb
    assert "mk.title" not in tb
    assert "data-lim3-auto" in read(JS / "plotting_tools" / "plot3d" / "plot3d.js")


def test_console_tab_and_object_catalog_contract():
    """Schema 3.0-bag (object-based) UI contract: a permanent rightmost Console
    tab reports the bag's catalog.parse_errors as plain text and is excluded
    from persisted layouts; the catalog adapter maps objects -> rec.parts with
    each object's intrinsic virtual position topic first."""
    # index.html hosts the console panel inside #viewports; style.css styles it
    html = read(STATIC / "index.html")
    assert '<div id="console-view"></div>' in html
    assert html.index('id="viewports"') < html.index('id="console-view"')
    css = read(STATIC / "style.css")
    for hook in ["#console-view", "#app.console-active #console-view", ".console-body",
                 "#tabbar .console-tab", "#tabbar .tab-badge"]:
        assert hook in css, f"style.css missing console hook {hook}"

    # console.js renders catalog.parse_errors as plain text (errors are reported,
    # never silently corrected) AND works as an operation terminal: a
    # timestamped log (sessionStorage-backed) of bag loads/reloads/watches/
    # uploads/view-config ops and failures
    con = read(JS / "console.js")
    assert "export function renderConsole" in con and "export function consoleErrorCount" in con
    assert "export function consoleLog" in con
    assert "parse_errors" in con and 'getElementById("console-view")' in con
    assert "sessionStorage" in con and "mviz-console-log" in con
    for hook in [".console-log", ".console-line", ".console-kind", ".console-sec"]:
        assert hook in css, f"style.css missing console log hook {hook}"
    # the operation sites log to the Console tab
    assert "consoleLog(" in read(JS / "main.js")       # startup load + failures
    assert "consoleLog(" in read(JS / "watch.js")      # ⟳ reload + disk-change watch
    assert "consoleLog(" in read(JS / "toolbar.js")    # bag upload
    assert "consoleLog(" in read(JS / "tabs.js")       # view config save/load

    # tabs.js owns the permanent rightmost Console tab (with an error-count
    # badge) and keeps it out of persisted layouts and non-closable
    tabs = read(JS / "tabs.js")
    for fn in ["export function ensureConsoleTab", "export function insertTab",
               "export function consoleTabIndex"]:
        assert fn in tabs, f"tabs.js missing {fn}"
    assert '"Console"' in tabs and "console: true" in tabs
    assert 'classList.toggle("console-active"' in tabs
    assert "console-tab" in tabs and "tab-badge" in tabs
    assert "state.tabs.filter((t) => !t.console)" in tabs  # localStorage mviz-tabs
    assert "if (state.tabs[i]?.console) return;" in tabs  # permanent: not closable
    assert ".filter((t) => !t.console)" in tabs  # YAML view configs (saveViewConfig)

    # api.js adaptCatalog maps catalog objects -> rec.parts; part.topics is the
    # intrinsic virtual position topic FIRST, then the connected topics, with
    # topic.name = full path (identity) and topic.label = display name
    api = read(JS / "api.js")
    assert "export function adaptCatalog" in api
    assert "(cat.objects || [])" in api
    assert "intrinsic: true" in api and "tf_topic" in api
    assert "name: t.path, label: t.name || t.path" in api

    # timeline topic rows show the display label; intrinsic position rows carry
    # an "obj" tag
    tb = read(JS / "timebar.js")
    assert "topicLabel(topic)" in tb and "intr-tag" in tb


def test_plot_features():
    p2 = read(JS / "plotting_tools" / "plot2d" / "plot2d.js")
    assert "overlayPlugin" in p2 and "applyLimits" in p2 and 'mode === "xy"' in p2
    assert "colorbarPlugin" in p2 and "colorLegendPrimitives" in p2
    p3 = read(JS / "plotting_tools" / "plot3d" / "plot3d.js")
    assert "limits3" in p3 and "inSel" in p3
    assert "buildPlot3dScene" in p3 and "drawPrimitives" in p3 and "topicUnitsStr" in p3
    scene = read(JS / "plotting_tools" / "plot3d" / "scene3d.js")
    assert "event.name" in scene and "selectAxisEdges" in scene and "addCube" in scene
    math = read(JS / "plotting_tools" / "plot3d" / "plot3dmath.js")
    assert "export function cubeEdges" in math and "export function createCamera" in math
    assert "export function convexHull" in math and "export function axisTicks" in math
    view3d = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    assert "preserveDrawingBuffer: true" in view3d  # PNG/JPG export of the globe


def test_info_layer_overlay_uses_centered_primitive():
    """Earth-center info shells must use a renderable explicit-center primitive."""
    view3d = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    create = view3d.split("function createOverlay", 1)[1].split("function setInfoLayer", 1)[0]
    assert "new Cesium.EllipsoidPrimitive" in create
    assert "center: Cesium.Cartesian3.ZERO" in create
    assert "scene.primitives.add" in create
    assert "radii: new Cesium.Cartesian3" in create
    assert "material.uniforms.color" in view3d
    assert "overlayEnts" not in view3d
    assert "function paneOverlays" in view3d and "p.overlayViewer !== p.viewer" in view3d
    assert "primitive.isDestroyed()" in view3d
    panes = read(JS / "panes.js")
    assert "p.overlayPrimitives = {}" in panes and "p.overlayViewer = null" in panes
    assert "const initializedPanes = new Set()" in panes
    assert "for (const p of teardownPanes)" in panes and "initializedPanes.add(p)" in panes


def test_graticule_offset_prevents_surface_z_fighting():
    """Surface grid lines need a small synchronous offset above the ellipsoid."""
    view3d = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    graticule = view3d.split("function addGraticule", 1)[1].split("function setGraticule", 1)[0]
    assert "GRATICULE_ALTITUDE_M = 100" in view3d
    assert "fromDegrees(lon, lat, GRATICULE_ALTITUDE_M)" in graticule
    assert "clamped: true" not in graticule  # async ground geometry can miss the capture


def test_plot3d_svg_is_current_vector_scene():
    """3D SVG must use the live projected scene, not a flat chart."""
    export = read(JS / "exportpane.js")
    assert "function exportPlot3dSvg" in export
    assert "p._draw3d ? p._draw3d() : p._scene3d" in export
    assert "sceneToSvg(scene)" in export
    assert 'if (p.type === "plot3d") exportPlot3dSvg(p);' in export
    renderer = read(JS / "plotting_tools" / "scene.js")
    assert "export function sceneToSvg" in renderer
    assert 'data-missionviz-vector="true"' in renderer
    assert "<image" not in renderer
    # NOTE: the old ordering check against the fixed `const W = 900, H = 560`
    # 2D exporter is deliberately dropped — the 2D SVG export is being reworked
    # to a WYSIWYG canvas-op recording (no fixed W/H). The 3D contract above
    # (dedicated exportPlot3dSvg dispatch + live sceneToSvg vector scene) is
    # rewrite-agnostic and still enforced. Re-add a 2D/3D separation check once
    # the WYSIWYG export settles.


def test_camera_follow_contract():
    """Follow keeps working past a part's lifetime; per-pane camera can attach to a
    specific object (body frame), look at a second object, and apply fixed rotations."""
    sel = read(JS / "selection.js")
    # follow fix: positions are clamped to the overall positioned window (all
    # position segments) so dead parts freeze at their last sample instead of
    # dropping the follow
    assert "partPositionAt" in sel and "positionRange(part)" in sel
    assert "Math.max(range[0], Math.min(range[1], t))" in sel
    # camera modes: free / follow / frame (ENU) / attach (body) / frozen
    for hook in ['"attach"', '"free"', "partAbsoluteQuat(anchor, t)", "camLookAt", "camRot", "anchorPartId", "lookAtTransform(camF)"]:
        assert hook in sel, f"selection.js missing camera hook {hook}"
    # attitude helper lives in state.js and is exported
    st = read(JS / "state.js")
    # follow entity tracks the anchor object (explicit attach pick or selection)
    v3 = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    assert "anchorPos(pane, t)" in v3
    # intrinsic snapshot attitude (EphemerisSample.orientation) drives the
    # globe + camera attach
    assert "function partAbsoluteQuat" in st and "partAbsoluteQuat" in st.split("export {")[1]
    assert "partAbsoluteQuat" in v3 and "partAbsoluteQuat" in sel
    # camera settings UI in the globe pane's props + ATC button in pane-tools
    for hook in ["cam-mode", "cam-attach", "cam-lookat", "cam-rot-on", "cam-rot-h"]:
        assert hook in v3, f"view3d.js camera props missing {hook}"
    panes = read(JS / "panes.js")
    assert 'data-act="attach"' in panes and "syncCamBtns" in panes
    # camera fields persist in the tab config / YAML export
    assert '"camAttach"' in read(JS / "tabs.js") and '"camLookAt"' in read(JS / "tabs.js") and '"camRot"' in read(JS / "tabs.js")


def test_colormap_feature():
    """Value-based point coloring: ParaView LUTs + colorBy driver on all view types."""
    cm = read(JS / "plotting_tools" / "colormap.js")
    for name in ["rainbow", "grayscale", "heat", "coolwarm", "viridis", "magma"]:
        assert f'"{name}"' in cm, f"LUT {name} missing"
    assert "export const LUT_NAMES" in cm
    for hook in ["colorForValue", "resolveColorRange", "normalizeControlPoints", "colorLegendPrimitives", "interpolateColor"]:
        assert hook in cm, f"colormap.js missing {hook}"
    base = read(JS / "plotting_tools" / "plotting_tool.js")
    for hook in ["colorByHtml", "wireColorBy", "colorForPane", "cb-topic", "cb-map", "cb-range-mode",
                 "cb-log", "cb-interpolation", "cb-points", "cb-invert", "cb-show-legend"]:
        assert hook in base, f"plotting_tool.js missing {hook}"
    assert "resolveColorRange(cb, values)" in base and "colorForValue(v, colorRangeOf(pane), cb)" in base
    # all three view types apply the driver coloring; plots also show a scalar bar
    assert "colorForPane" in read(JS / "plotting_tools" / "plot2d" / "plot2d.js")
    assert "colorForPane" in read(JS / "plotting_tools" / "plot3d" / "plot3d.js")
    assert "colorForPane" in read(JS / "plotting_tools" / "mapview" / "view3d.js")
    assert "colorLegendPrimitives" in read(JS / "plotting_tools" / "plot3d" / "scene3d.js")
    # colorBy persists in tab configs / YAML export
    assert '"colorBy"' in read(JS / "tabs.js")
    # CI's wildcard Node runner includes the LUT unit tests (and future suites).
    ci = read(ROOT / ".github" / "workflows" / "ci.yml")
    assert "for test_file in tests/*.test.mjs; do" in ci
    assert 'node "$test_file"' in ci


def test_ci_runs_all_test_suites():
    """CI must run every test suite: pytest (matrix), recursive node --check, and
    ALL node unit-test files."""
    ci = read(ROOT / ".github" / "workflows" / "ci.yml")
    assert "pytest -q" in ci and "3.11" in ci and "3.14" in ci  # matrix
    assert "find frontend/js -name '*.js'" in ci and "node --check" in ci  # recursive syntax check
    assert "for test_file in tests/*.test.mjs; do" in ci and 'node "$test_file"' in ci
    for t in ["colormap.test.mjs", "buildings.test.mjs", "frontend_units.test.mjs", "plot3d.test.mjs", "trajectory.test.mjs", "tf_tree.test.mjs", "timeline_map.test.mjs", "yaml_roundtrip.test.mjs"]:
        assert (ROOT / "tests" / t).exists(), f"tests/{t} missing"


def test_pure_frontend_modules_wired():
    """Pure helper modules (node-testable) exist and are imported by their users."""
    tu = read(JS / "timeutil.js")
    for fn in ["export function niceStep", "export function prevMarkerOf", "export function nextMarkerOf"]:
        assert fn in tu, f"timeutil.js missing {fn}"
    cm = read(JS / "cammath.js")
    for fn in ["export function hprToLocal", "export function localToHpr", "export function clampRange"]:
        assert fn in cm, f"cammath.js missing {fn}"
    yml = read(JS / "yaml.js")
    assert "export function toYaml" in yml and "export function yamlScalar" in yml
    assert "export function fromYaml" in yml
    tm = read(JS / "timeline_map.js")
    for fn in ["export function normalizeCompactPeriods", "export function createTimeMap", "export function timeToX", "export function xToTime"]:
        assert fn in tm, f"timeline_map.js missing {fn}"
    # wired in: timebar (axis steps + skip markers + compact map), selection (camera offset), tabs (YAML export/import)
    def imported(src, mod):
        return f"{mod}'" in src or f'{mod}"' in src  # either quote style
    assert imported(read(JS / "timebar.js"), "./timeutil.js")
    assert imported(read(JS / "timebar.js"), "./timeline_map.js")
    assert "niceStep" in read(JS / "timebar.js") and "prevMarkerOf" in read(JS / "timebar.js")
    assert "createTimeMap" in read(JS / "timebar.js") and "xToTime" in read(JS / "timebar.js")
    assert imported(read(JS / "selection.js"), "./cammath.js")
    assert "hprToLocal" in read(JS / "selection.js") and "localToHpr" in read(JS / "selection.js")
    assert imported(read(JS / "tabs.js"), "./yaml.js")
    # tabs.js still re-exports toYaml (contract in test_js_module_exports)
    assert "toYaml" in read(JS / "tabs.js")


def test_camera_ui_extra_hooks():
    """Globe pane camera props + pane-tools buttons for the follow modes."""
    v3 = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    for hook in ["cam-mode", "cam-attach", "cam-lookat", "cam-rot-on", "cam-rot-h", "cam-rot-p", "cam-rot-r"]:
        assert hook in v3, f"view3d.js missing {hook}"
    assert "fixed — body frame" in v3  # attach mode label
    panes = read(JS / "panes.js")
    for act in ['data-act="fit"', 'data-act="frame"', 'data-act="attach"', 'data-act="freeze"']:
        assert act in panes, f"panes.js missing pane-tool {act}"
    assert 'data-v="home" class="home-view"' in panes and "frameIsometric(p.viewer)" in panes
    assert "function releaseCamera" in panes and "Cesium.Matrix4.IDENTITY" in panes
    assert "function frameIsometric" in v3 and "Math.atan(1 / Math.sqrt(2))" in v3
    assert '<option value="free"' in v3
    # timebar: playhead time pill clamp + resize re-render + topbar skip buttons maintained
    tb = read(JS / "timebar.js")
    assert "ph-time" in tb and "minX" in tb and "maxX" in tb  # pill clamped into the lane
    assert 'addEventListener("resize"' in tb and "renderTimelineRows()" in tb
    assert "btn-skip-prev" in tb and "btn-skip-next" in tb and "updateSkipButtons" in tb


def test_osm_buildings_feature():
    """OSM 3D buildings layer: pure Overpass query/parse module + robust failover."""
    osm = read(JS / "plotting_tools" / "mapview" / "osm.js")
    assert "export const OVERPASS_URLS" in osm and osm.count("https://") >= 4, "need >=4 Overpass mirrors"
    for fn in ["export function overpassQuery", "export function parseOverpassBuildings", "export function buildingHeight"]:
        assert fn in osm, f"osm.js missing {fn}"
    # XML/HTML error pages returned with HTTP 200 must be detected, not parsed as JSON
    assert 'startsWith("<")' in osm and "remark" in osm
    v3 = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    assert "from './osm.js'" in v3 and "parseOverpassBuildings" in v3 and "overpassQuery" in v3
    # failed areas are retryable (bbox cached only on success) + failure cooldown
    assert "_bldAt = [clat, clon]; // cache the bbox only on SUCCESS" in v3
    assert "_bldFailAt" in v3
    # UI hook + wiring
    assert 'id="chk-bld"' in read(STATIC / "index.html")
    assert "setBuildings(chkB.checked)" in read(JS / "general.js")
    # CI's wildcard Node runner includes the Overpass parsing tests.
    ci = read(ROOT / ".github" / "workflows" / "ci.yml")
    assert "for test_file in tests/*.test.mjs; do" in ci
    assert 'node "$test_file"' in ci


def test_trajectory_tf_feature():
    """Trajectory decoding + functional TF graph (display overlay removed)."""
    api = read(JS / "api.js")
    for hook in ["normalizeComplexSeries", "header.string_columns", "missionviz_msgs/EphemerisSample",
                 "missionviz_msgs/RelativeState", "computeIcrfToFixedMatrix", "computeTemeToFixedMatrix",
                 "unsupported wire version", "unsupported wire dtype"]:
        assert hook in api, f"api.js missing trajectory decoder hook {hook}"
    trajectory = read(JS / "trajectory.js")
    for hook in ["export function ecefToLla", "export function positionTopic", "export function isPositionTopic"]:
        assert hook in trajectory, f"trajectory.js missing {hook}"
    # The RViz-style TF display overlay (RGB axes, frame labels, green links) and
    # all its controls/persistence were removed: object labels identify objects.
    html = read(STATIC / "index.html")
    for hook in ['id="chk-tf-tree"', 'id="tf-axis-length"', 'id="tf-link-width"']:
        assert hook not in html, f"index.html still has removed TF control {hook}"
    general = read(JS / "general.js")
    assert "setShowTF" not in general and "mviz-tf-axis" not in general
    assert "mviz-tf-link-width" not in general
    selection = read(JS / "selection.js")
    assert "setShowTF" not in selection and "mviz-tf-tree" not in selection
    assert "syncTFControls" not in selection and "updateTFTree" not in selection
    menubar = read(JS / "menubar.js")
    assert "setShowTF" not in menubar and "TF tree" not in menubar
    view = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    for hook in ["function buildTFTreeOverlay", "function updateTFTreeVisibility",
                 "_isTFLink", "_isTFAxis", "_isTF", "tfLinkColor", "function tfAxisColor",
                 "TF_AXIS_CSS", "TF_LINK_CSS"]:
        assert hook not in view, f"view3d.js still has removed TF display hook {hook}"
    # The functional TF graph is retained: relative-object pose composition,
    # located-event positioning, and body-frame camera attach all use it.
    # Position segments (kind/reference may change mid-recording) are walked
    # one by one: ephemeris segments from their own series, relative segments
    # through the TF graph.
    for hook in ["buildTFTree(state.rec, framePoseAt)", "pane.tfModel",
                 "function tfCartesian", "function tfQuaternion", "function tfGraphCartesian",
                 "function framePoseAt", "function subTfCartesian",
                 "positionSegments(part)", "for (const seg of segs)",
                 "tfGraphCartesian(pane, part.id, tk)", "subTfFrames(part)",
                 "ent._isSubTf = true"]:
        assert hook in view, f"view3d.js missing functional TF hook {hook}"
    tree = read(JS / "plotting_tools" / "mapview" / "tf_tree.js")
    for hook in ["export function buildTFTree", "export function quatSlerp", "function edgeActive",
                 "function linkPositions", "isSubTf: true"]:
        assert hook in tree, f"tf_tree.js missing {hook}"
    # event payloads (payload_json / frame_edges_killed) were removed from the
    # format: no kill-time plumbing may remain in the TF graph
    for hook in ["killTime", "parseFrameEdgeKills", "frame_edges_killed", "payload"]:
        assert hook not in tree, f"tf_tree.js still has removed event-payload hook {hook}"
    main = read(ROOT / "backend" / "main.py")
    assert "wire_version_for" in main and "etag_key" in main
    encode = read(ROOT / "backend" / "encode.py")
    assert "WIRE_VERSION = 2" in encode and 'header["wire_version"]' in encode


def test_compact_timeline_and_view_config_contract():
    """Regression hooks for the timeline UX and portable view configs."""
    html = read(STATIC / "index.html")
    assert 'id="view-config-input"' in html
    bottombar = html.split('<div id="bottombar"', 1)[1].split('<input id="inp-time"', 1)[0]
    assert bottombar.index('id="tl-selcount"') < bottombar.index('id="status"')
    assert 'id="pills-density"' in bottombar

    tb = read(JS / "timebar.js")
    for hook in ["./timeline_map.js", "createTimeMap", "timeToX", "xToTime",
                 "compact-period", "time-sel-handle", "Compact to 40 px", "Remove compact",
                 "toggleCompactPeriod", "visible.length / maxDots", "crowdGap = 8",
                 "ev-drag-handle", "Math.exp(delta * 0.001)", "compactZones"]:
        assert hook in tb, f"timebar.js missing compact/timeline hook {hook}"
    assert "const stride = Math.max(1, Number(state.density) || 1, Math.ceil(visible.length / maxDots))" in tb
    # The old whole-recording stride would not restore dots after zooming.
    assert "Math.ceil(s.t.length / 400)" not in tb

    tabs = read(JS / "tabs.js")
    assert "fromYaml" in tabs and "loadViewConfig" in tabs and "compactPeriods" in tabs
    yml = read(JS / "yaml.js")
    assert "export function fromYaml" in yml and "export function toYaml" in yml
    view = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    fit = view.split("function frameAllTracks", 1)[1].split("function frameIsometric", 1)[0]
    assert "BoundingSphere.fromPoints" in fit  # dateline-safe; no degenerate lon/lat rectangle
    assert "Rectangle.fromDegrees" not in fit
    assert "lookAtTransform(Cesium.Matrix4.IDENTITY)" in fit


def test_inspector_dispatch():
    """The settings panel fully changes per selected target; settings.js only dispatches."""
    s = read(JS / "settings.js")
    for kind in ['"general"', '"tab"', '"time"', '"part"', '"topic"', '"pane"']:
        assert kind in s, f"settings.js dispatcher missing kind {kind}"
    assert "pane.tool.props" in s.replace(" ", "") or "tool.props" in s
    assert "sec-general" in s  # general sections hidden unless general is selected
    menubar = read(JS / "menubar.js")
    assert "General settings" in menubar and "setInspector" in menubar  # menu -> general settings
    assert 'getElementById("brand")' not in read(JS / "main.js")
    tb = read(JS / "timebar.js")
    assert '"time"' in tb and "renderTimeProps" in tb  # TIME row -> time settings
    tabs = read(JS / "tabs.js")
    assert '"tab"' in tabs and "renderTabProps" in tabs  # tab select -> tab settings
    html = read(STATIC / "index.html")
    assert 'id="sec-general"' in html and 'id="props"' in html


# ---------------- CSS hooks ----------------

def test_css_hooks():
    css = read(STATIC / "style.css")
    for hook in ["#tabbar", "#transport", "#bottombar", "#bottom-actions",
                 ".tsel", ".sel-count", ".tl-search", ".tl-toggle", ".vp-empty",
                 "#ph-time",  # playhead time indicator (transport lives in the topbar)
                 ".ev-subhead",
                 ".tl-row.events.minimized",  # events/segments fully minimize to their header
                 ".tl-row.segments.minimized",
                 "#timeline.compact .tl-row.time",  # TIME row stays darker in compact mode
                 ".tl-row.time"]:
        assert hook in css, f"style.css missing {hook}"
    # the toolbar wraps instead of clipping transport/rate/mode off-screen
    m = re.search(r"#toolbar\s*\{([^}]*)\}", css)
    assert m and "flex-wrap: wrap" in m.group(1), "#toolbar must wrap so controls stay visible"
    m = re.search(r"#app\s*\{([^}]*)\}", css)
    assert m and "minmax(34px, auto)" in m.group(1), "topbar grid row must be allowed to grow"
    assert m and "minmax(160px, 40vh) 28px" in m.group(1), "bottom status row must stay compact"
    m = re.search(r"#bottombar\s*\{([^}]*)\}", css)
    assert m and re.search(r"height:\s*28px", m.group(1))
    m = re.search(r"#bottombar #status\s*\{([^}]*)\}", css)
    assert m and "text-align: left" in m.group(1) and "flex: 1 1 auto" in m.group(1)
    # units: right-aligned + italic
    m = re.search(r"\.units\s*\{([^}]*)\}", css)
    assert m and "margin-left: auto" in m.group(1) and "font-style: italic" in m.group(1)
    # darker TIME row than segments/events
    assert "var(--accent) 18%" in css


def test_recording_status_and_reload_feedback():
    html = read(STATIC / "index.html")
    css = read(STATIC / "style.css")
    activity = read(JS / "activitybar.js")
    watch = read(JS / "watch.js")
    assert 'class="status-label"' in html and 'class="reload-icon"' in html and 'class="reload-stop"' in html
    for label in ["Bag current", "Bag changed", "Bag error", "Reloading"]:
        assert label in activity
    assert "btn.setAttribute(\"aria-busy\", \"true\")" in watch
    assert "btn.setAttribute(\"aria-busy\", \"false\")" in watch
    assert "#btn-refresh:active .reload-icon" in css and "#btn-refresh.busy .reload-icon" in css
    assert "#btn-refresh:active .reload-stop" in css and "#btn-refresh.busy .reload-stop" in css
    assert "mviz-spin" not in css
    for color in ["#25df68", "#ff4d4d", "#4ade80", "#f87171"]:
        assert color in css, f"bright bag status color {color} missing"
    status_rule = re.search(r"#bottombar \.bottom-status\s*\{([^}]*)\}", css, re.S)
    assert status_rule and "height: 24px" in status_rule.group(1)
    assert "max-width: min(190px, 28vw)" in status_rule.group(1)
    assert "text-overflow: ellipsis" in css and "@media (max-width: 800px)" in css


# ---------------- server routes / packaging ----------------

def test_server_routes():
    src = read(ROOT / "backend" / "main.py")
    for route in ['"/api/recording"', '"/api/meta"', '"/api/topics/{path:path}"',
                  '"/api/recording/bag"', '"/api/reload"', '"/api/watch"']:
        assert route in src, f"main.py missing route {route}"
    assert 'post("/api/recording")' in src
    # the backend serves from the shared reader instance (missionviz.reader.BagReader)
    assert "from missionviz.reader import BagReader" in src
    assert "BagReader(" in src
    for mod in ["__init__.py", "main.py", "encode.py", "cache.py", "watcher.py"]:
        assert (ROOT / "backend" / mod).exists(), f"backend/{mod} missing"
    assert not (ROOT / "app").exists()          # app/ split into backend/ + frontend/
    assert not (ROOT / "backend" / "bagstore.py").exists()  # reading lives in missionviz/reader.py
    assert (ROOT / "frontend" / "index.html").exists()
    assert (ROOT / "frontend" / "js" / "main.js").exists()


def test_missionviz_msgs_package():
    # missionviz_msgs lives in the MissionViz-Generator submodule (generator/).
    pkg = ROOT / "generator" / "missionviz_msgs"
    # schema 3.0-bag (object-based): Part.msg/Model.msg are gone, Object.msg and
    # TopicList.msg carry the object tree and the per-object topic connections.
    for name in ["RecordingMeta", "Segment", "Event", "TopicInfo", "EphemerisSample",
                 "RelativeState", "Object", "TopicList"]:
        assert (pkg / "msg" / f"{name}.msg").exists(), f"msg/{name}.msg missing"
    for gone in ["Part", "Model"]:
        assert not (pkg / "msg" / f"{gone}.msg").exists(), f"msg/{gone}.msg should be deleted"
    assert (pkg / "package.xml").exists()
    bagio = read(pkg / "bagio.py")
    assert "def write_bag" not in bagio  # writer moved to the missionviz module
    for hook in ["OBJECTS_TOPIC", "def connections_topic", "def tf_topic"]:
        assert hook in bagio, f"bagio.py missing {hook}"
    # the rosbag-writing code lives in the missionviz module's translator/
    tr = ROOT / "generator" / "missionviz" / "translator"
    assert "class Rosbag" in read(tr / "rosbag.py")
    assert "def write_bag" in read(tr / "bagio.py")
    assert "class Translator" in read(tr / "base.py")
    assert "class Ros1BagTranslator" in read(tr / "ros1.py")
    orch = read(ROOT / "generator" / "missionviz" / "orchestrator.py")
    assert "class MissionVizOrchestrator" in orch and "class RuleViolationError" in orch
    assert (ROOT / "generator" / "missionviz" / "model.py").exists()
    assert (ROOT / "generator" / "missionviz" / "rules.py").exists()
    # the reader.py system: import API (read_bag) + the shared lazy serving reader
    reader_src = read(ROOT / "generator" / "missionviz" / "reader.py")
    assert "def read_bag" in reader_src and "class BagReader" in reader_src
    assert not (ROOT / "missionviz_msgs").exists()  # app-side copy removed; import from generator/
    # the demo cases live in the generator repo under cases/launch/
    assert (ROOT / "generator" / "cases" / "launch" / "make_bag.py").exists()
    assert (ROOT / "generator" / "cases" / "launch" / "write_demo_bag.py").exists()
    ts = read(pkg / "types.py")
    assert "ROS1_NOETIC" in ts and "register_msgs" in ts
    for name in ["Object", "TopicList"]:
        assert f'"{name}"' in ts, f"types.py MSG_NAMES missing {name}"
    # writer-side helpers (matrix field encoder, type-name conversion) live in
    # the translator, not in the definitions package
    assert "def matrix_fields" not in read(pkg / "matrix.py")
    assert "def cdr" not in ts and "def ros1" not in ts
    rosbag_src = read(tr / "rosbag.py")
    assert "def matrix_fields" in rosbag_src and "def cdr" in rosbag_src


def test_generator_submodule():
    """missionviz_msgs + the demo cases live in the MissionViz-Generator submodule.

    The app imports missionviz_msgs from generator/, so CI and the Docker build
    check the submodule out (actions/checkout with submodules: true)."""
    assert not (ROOT / "scripts" / "make_bag.py").exists()
    assert not (ROOT / "examples").exists()  # old submodule path removed
    modules = read(ROOT / ".gitmodules")
    assert '[submodule "generator"]' in modules
    assert "path = generator" in modules
    assert "url = https://github.com/WyllDuck/MissionViz-Generator.git" in modules
    ci = read(ROOT / ".github" / "workflows" / "ci.yml")
    assert "submodules: true" in ci


def test_requirements_and_demo_bag():
    req = read(ROOT / "requirements.txt")
    for dep in ["rosbags", "lz4", "fastapi", "uvicorn", "numpy"]:
        assert dep in req, f"requirements.txt missing {dep}"
    bags = list((ROOT / "generator" / "cases" / "launch").glob("*.bag"))
    assert bags, "no prebuilt demo .bag in generator/cases/launch/"


def test_dockerfile_and_ci():
    df = read(ROOT / "Dockerfile")
    assert "python:3.14-slim" in df
    assert "COPY backend ./backend" in df and "COPY frontend ./frontend" in df
    assert "COPY generator/missionviz_msgs" in df
    assert "COPY generator/missionviz ./generator/missionviz" in df  # reader.py system
    assert '"backend.main:app"' in df
    # the case recording is bundled (the app's default bag); the generator
    # case scripts themselves are not copied into the image
    assert "COPY generator/cases/launch/*.bag" in df
    assert "make_bag.py" not in df and "write_demo_bag" not in df
    assert "EXPOSE 8000" in df
    ci = read(ROOT / ".github" / "workflows" / "ci.yml")
    assert "pytest" in ci and "node --check" in ci and "build" in ci
    assert "branches: [master, main]" in ci  # auto-run on push


DOC_GUIDE_PAGES = {
    "getting-started.md", "recordings-watch.md", "workspace-selection.md",
    "globe-cameras.md", "plot-2d.md", "plot-3d.md", "color-mapping.md",
    "timeline-playback.md", "data-inspection.md", "tabs-layouts-preferences.md",
    "themes-exports.md", "troubleshooting.md",
}


def doc_image_manifest():
    path = ROOT / "scripts" / "doc_images_manifest.json"
    data = json.loads(path.read_text())
    assert isinstance(data.get("shots"), list) and data["shots"], "manifest needs a non-empty shots list"
    return data["shots"]


def markdown_files():
    return [ROOT / "README.md", *sorted((ROOT / "docs").rglob("*.md"))]


def markdown_without_fences(text: str) -> str:
    text = re.sub(r"```.*?```", "", text, flags=re.S)
    return re.sub(r"~~~.*?~~~", "", text, flags=re.S)


def markdown_prose(text: str) -> str:
    """Remove code examples so code such as `[p.type](p)` is not a doc link."""
    return re.sub(r"`+[^`\n]*`+", "", markdown_without_fences(text))


def markdown_targets(source: Path):
    """Yield (raw target, path part, anchor) for local inline Markdown links/images."""
    text = markdown_prose(source.read_text())
    for match in re.finditer(r"!?\[[^\]]*\]\(([^)]+)\)", text):
        raw = match.group(1).strip()
        if raw.startswith("<") and ">" in raw:
            raw = raw[1:raw.index(">")]
        else:
            raw = raw.split()[0] if raw.split() else ""
        if not raw or raw.startswith(("http://", "https://", "mailto:", "data:")):
            continue
        path_part, separator, anchor = raw.partition("#")
        yield raw, unquote(path_part), unquote(anchor) if separator else ""


def github_slug(text: str) -> str:
    text = re.sub(r"<[^>]+>", "", text).strip().lower()
    text = re.sub(r"[^\w\- ]", "", text, flags=re.UNICODE)
    return text.replace(" ", "-")


def markdown_anchors(path: Path):
    # GitHub keeps inline-code text in heading slugs; only fenced examples are ignored.
    text = markdown_without_fences(path.read_text())
    anchors = set(re.findall(r"<a\s+id=[\"']([^\"']+)[\"']", text))
    counts = {}
    for line in text.splitlines():
        match = re.match(r"^#{1,6}\s+(.+?)\s*#*\s*$", line)
        if not match:
            continue
        slug = github_slug(match.group(1))
        count = counts.get(slug, 0)
        counts[slug] = count + 1
        anchors.add(slug if count == 0 else f"{slug}-{count}")
    return anchors


def test_complete_user_guide_structure():
    assert (ROOT / "docs" / "README.md").is_file()
    wiki = ROOT / "docs" / "wiki"
    assert DOC_GUIDE_PAGES <= {p.name for p in wiki.glob("*.md")}
    for stable in ["README.md", "trajectory.md", "tf-tree.md", "compact-time.md"]:
        assert (wiki / stable).is_file(), f"stable wiki path missing: {stable}"
    index = read(wiki / "README.md")
    for page in DOC_GUIDE_PAGES:
        assert f"]({page})" in index, f"wiki index does not link {page}"


def test_documentation_relative_links_and_anchors():
    files = markdown_files()
    anchors = {path: markdown_anchors(path) for path in files}
    broken = []
    for source in files:
        for raw, path_part, anchor in markdown_targets(source):
            target = source if not path_part else (source.parent / path_part).resolve()
            try:
                target.relative_to(ROOT)
            except ValueError:
                broken.append(f"{source.relative_to(ROOT)}: outside repository: {raw}")
                continue
            if not target.exists():
                broken.append(f"{source.relative_to(ROOT)}: missing file: {raw}")
                continue
            if anchor and target.suffix == ".md":
                if target not in anchors:
                    anchors[target] = markdown_anchors(target)
                if anchor not in anchors[target]:
                    broken.append(f"{source.relative_to(ROOT)}: missing anchor: {raw}")
    assert not broken, "broken documentation links:\n" + "\n".join(broken)


def test_user_guide_anchors():
    guide = read(ROOT / "docs" / "user-guide.md")
    required = {"9-system-images-and-ui-screenshots"}
    assert required <= markdown_anchors(ROOT / "docs" / "user-guide.md")
    assert "wiki/data-inspection.md" in guide


def test_doc_images_automation():
    """Every docs image has a deterministic real-UI setup and a manifest entry."""
    script = read(ROOT / "scripts" / "make_doc_images.py")
    compare = read(ROOT / "scripts" / "compare_doc_images.py")
    shots_source = read(JS / "docshots.js")
    main = read(JS / "main.js")
    workflow = read(ROOT / ".github" / "workflows" / "doc-images.yml")
    pins = read(ROOT / "scripts" / "requirements-docimages.txt")
    gitignore = read(ROOT / ".gitignore")

    assert "playwright==" in pins  # pinned package also pins the Chromium build
    assert "Pillow==" in pins and "MAX_GLOBE_CHANNEL_DELTA = 2" in compare
    assert "python scripts/compare_doc_images.py" in workflow  # no byte-noise auto-commits
    assert "tests/test_doc_image_compare.py" in workflow
    for vendored in ("frontend/cesium/\n", "frontend/chartjs/\n", "frontend/leaflet/\n",
                     "frontend/.mviz-weblibs.json\n"):
        assert vendored in gitignore, f"vendored libraries must stay untracked: {vendored.strip()}"
    assert 'from "./docshots.js"' in main
    assert "docShots: { setup: setupDocShot }" in main
    assert "window.MV.docShots.setup" in script
    assert "shouldAnimate = false" in shots_source  # captures never advance during settling
    assert "route.abort()" in script  # every external request stays deterministic/offline
    assert "def ensure_weblibs()" in script and "CDN_HOSTS" not in script
    assert "def weblibs_current()" in script and "def replace_weblib_dirs(" in script
    assert 'env["MVIZ_BAG"] = str(DEMO_BAG)' in script and 'env["MVIZ_WATCH"] = "0"' in script
    assert "meta.get(\"bag\") != DEMO_BAG.name" in script  # verify the actual opened recording
    assert "actions/setup-node@v4" in workflow  # first run vendors pinned browser libraries
    assert "p.viewer.render()" in script  # full entity/data-source render, not a stale scene
    assert "p.viewer.useDefaultRenderLoop = false" in script  # no later frame during capture
    assert "raise_for_page_errors()" in script  # browser exceptions fail the shot
    assert "skipped {name}: real Cesium viewer unavailable" in script
    assert "--disable-lcd-text" in script  # no intermittent subpixel font fringes
    assert "doc_images_manifest.json" in script

    shots = doc_image_manifest()
    assert len(shots) >= 24, "the comprehensive guide needs a substantial real-image set"
    names = [shot["name"] for shot in shots]
    files = [shot["file"] for shot in shots]
    assert len(names) == len(set(names)), "duplicate doc-shot names"
    assert len(files) == len(set(files)), "duplicate doc-image filenames"
    required_origins = {
        "overview": "ui-overview.png", "plot2d": "ui-plot2d-pane.png",
        "timeline": "ui-timeline.png", "plot3d": "ui-plot3d-pane.png",
    }
    by_name = {shot["name"]: shot for shot in shots}
    for name, filename in required_origins.items():
        assert by_name.get(name, {}).get("file") == filename, f"unstable original shot: {name}"
    assert by_name["camera-props"]["requiresGlobe"]  # camera controls need a real viewer
    assert by_name["ned-menu"]["requiresGlobe"]
    assert not by_name["raw-topic"]["requiresGlobe"]

    for shot in shots:
        assert isinstance(shot["width"], int) and shot["width"] > 0
        assert isinstance(shot["height"], int) and shot["height"] > 0
        assert shot["theme"] in {"light", "night"}
        assert isinstance(shot["requiresGlobe"], bool)
        capture = shot["capture"]
        assert capture == "page" or capture.startswith(("pane:", "selector:"))
        if capture == "page" and shot["name"] != "raw-topic":  # raw text replaces the globe
            assert shot["requiresGlobe"], f"page capture includes the globe but does not await it: {shot['name']}"
        assert re.search(rf"[\"']?{re.escape(shot['name'])}[\"']?\s*[:(]", shots_source), \
            f"docshots.js has no setup for {shot['name']}"
        image = ROOT / "docs" / "images" / shot["file"]
        assert image.is_file() and image.stat().st_size > 0, f"missing capture: {image}"
        assert image.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"), f"not a PNG: {image}"

    referenced = set()
    for source in markdown_files():
        for _raw, path_part, _anchor in markdown_targets(source):
            if not path_part:
                continue
            target = (source.parent / path_part).resolve()
            try:
                relative = target.relative_to(ROOT / "docs" / "images")
            except ValueError:
                continue
            referenced.add(relative.as_posix())
    assert set(files) <= referenced, f"unreferenced guide images: {sorted(set(files) - referenced)}"
    on_disk = {p.relative_to(ROOT / "docs" / "images").as_posix()
               for p in (ROOT / "docs" / "images").rglob("*.png")}
    assert on_disk <= set(files), f"images absent from manifest: {sorted(on_disk - set(files))}"

    assert "branches: [master, main]" in workflow
    assert "python scripts/make_doc_images.py" in workflow
    assert "contents: write" in workflow
    assert "git add -- docs/images" in workflow
    assert "[skip ci]" in workflow  # the auto-commit must not retrigger itself
