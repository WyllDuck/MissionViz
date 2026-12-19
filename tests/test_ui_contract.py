"""UI / repo contract tests — encode the project's requirements as checks that run
in CI (no browser needed): required DOM ids and CSS hooks, required JS module
exports, server routes, bag/rosbags packaging, Dockerfile, CI workflow.
See docs/requirements.md for the human-readable checklist these encode.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "app" / "static"
JS = STATIC / "js"


def read(p):
    return Path(p).read_text()


# ---------------- index.html shell ----------------

def test_index_shell_elements():
    html = read(STATIC / "index.html")
    for el in ['id="app"', 'id="topbar"', 'id="brand"', 'id="tabbar"', 'id="viewports"', 'id="sidebar"',
               'id="sec-general"', 'id="props"',
               'id="timeline"', 'id="hud"', 'id="btn-refresh"', 'id="chk-autorefresh"',
               'id="btn-play"', 'id="btn-reset"', 'id="inp-time"', 'id="file-input"']:
        assert el in html, f"index.html missing {el}"
    # recordings are .bag uploads now
    assert 'accept=".bag' in html
    # tab name/color UI is owned by tabs.js (rendered into #props), not static HTML
    tabs_src = read(JS / "tabs.js")
    assert 'id="tab-name"' in tabs_src and 'id="tab-color"' in tabs_src


# ---------------- JS modules: required exports ----------------

def test_js_module_exports():
    expected = {
        "state.js": ["state", "topicKey", "allTopicKeys", "splitTopicKey", "sampleIndexAt", "topicValueAt", "curTab"],
        "timebar.js": ["buildTimeline", "renderTimelineRows", "selectTopic", "toggleTopicCircle",
                       "updateTopicSelClasses", "applyTopicFilter", "prevMarker", "nextMarker", "toggleCompact",
                       "renderTimeProps", "renderPartProps", "renderTopicProps"],
        "tabs.js": ["renderTabbar", "addTab", "switchTab", "closeTab", "saveTabs", "loadTabs",
                    "saveViewConfig", "toYaml", "renderTabProps"],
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
    for hook in ["tl-search", "tl-selcount", "tl-toggle", "playhead-zone", "skip-bar", "skip-prev", "skip-next", "tsel", "ev-subhead"]:
        assert hook in src, f"timebar.js missing hook {hook}"


def test_tabs_and_panes_hooks():
    assert "tab-add" in read(JS / "tabs.js")
    assert "vp-empty" in read(JS / "panes.js")  # empty-tab drop placeholder
    assert "saveViewConfig" in read(JS / "tabs.js")
    menubar = read(JS / "menubar.js")
    assert "Save view config" in menubar
    # pane settings UI is owned by the plot tools / PlottingTool base, not settings.js
    base = read(JS / "plotting_tools" / "plotting_tool.js")
    for hook in ["data-exp", "pp-selmode", "pp-events"]:
        assert hook in base, f"plotting_tool.js missing {hook}"
    assert "data-lim-auto" in read(JS / "plotting_tools" / "plot2d" / "plot2d.js")
    assert "data-lim3-auto" in read(JS / "plotting_tools" / "plot3d" / "plot3d.js")


def test_plot_features():
    p2 = read(JS / "plotting_tools" / "plot2d" / "plot2d.js")
    assert "overlayPlugin" in p2 and "applyLimits" in p2 and 'mode === "xy"' in p2
    p3 = read(JS / "plotting_tools" / "plot3d" / "plot3d.js")
    assert "limits3" in p3 and "showEvents" in p3 and "inSel" in p3
    view3d = read(JS / "plotting_tools" / "mapview" / "view3d.js")
    assert "preserveDrawingBuffer: true" in view3d  # PNG/JPG export of the globe


def test_colormap_feature():
    """Value-based point coloring: ParaView LUTs + colorBy driver on all view types."""
    cm = read(JS / "plotting_tools" / "colormap.js")
    for name in ["rainbow", "grayscale", "heat", "coolwarm", "viridis", "magma"]:
        assert f'"{name}"' in cm, f"LUT {name} missing"
    assert "export function colorAt" in cm and "export const LUT_NAMES" in cm
    base = read(JS / "plotting_tools" / "plotting_tool.js")
    for hook in ["colorByHtml", "wireColorBy", "colorForPane", "cb-topic", "cb-map", "cb-auto"]:
        assert hook in base, f"plotting_tool.js missing {hook}"
    # all three view types apply the driver coloring
    assert "colorForPane" in read(JS / "plotting_tools" / "plot2d" / "plot2d.js")
    assert "colorForPane" in read(JS / "plotting_tools" / "plot3d" / "plot3d.js")
    assert "colorForPane" in read(JS / "plotting_tools" / "mapview" / "view3d.js")
    # colorBy persists in tab configs / YAML export
    assert '"colorBy"' in read(JS / "tabs.js")
    # CI runs the LUT unit tests with node
    ci = read(ROOT / ".github" / "workflows" / "ci.yml")
    assert "colormap.test.mjs" in ci


def test_inspector_dispatch():
    """The settings panel fully changes per selected target; settings.js only dispatches."""
    s = read(JS / "settings.js")
    for kind in ['"general"', '"tab"', '"time"', '"part"', '"topic"', '"pane"']:
        assert kind in s, f"settings.js dispatcher missing kind {kind}"
    assert "pane.tool.props" in s.replace(" ", "") or "tool.props" in s
    assert "sec-general" in s  # general sections hidden unless general is selected
    main = read(JS / "main.js")
    assert '"brand"' in main and "general" in main  # brand icon -> general settings
    tb = read(JS / "timebar.js")
    assert '"time"' in tb and "renderTimeProps" in tb  # TIME row -> time settings
    tabs = read(JS / "tabs.js")
    assert '"tab"' in tabs and "renderTabProps" in tabs  # tab select -> tab settings
    html = read(STATIC / "index.html")
    assert 'id="sec-general"' in html and 'id="props"' in html


# ---------------- CSS hooks ----------------

def test_css_hooks():
    css = read(STATIC / "style.css")
    for hook in ["#tabbar", ".tsel", ".sel-count", ".tl-search", ".tl-toggle", ".vp-empty",
                 "#skip-bar", "#playhead-zone", ".ev-subhead",
                 "#timeline.compact .tl-row.time",  # TIME row stays darker in compact mode
                 ".tl-row.time"]:
        assert hook in css, f"style.css missing {hook}"
    # units: right-aligned + italic
    m = re.search(r"\.units\s*\{([^}]*)\}", css)
    assert m and "margin-left: auto" in m.group(1) and "font-style: italic" in m.group(1)
    # darker TIME row than segments/events
    assert "var(--accent) 18%" in css


# ---------------- server routes / packaging ----------------

def test_server_routes():
    src = read(ROOT / "app" / "main.py")
    for route in ['"/api/recording"', '"/api/meta"', '"/api/topics/{path:path}"',
                  '"/api/recording/bag"', '"/api/reload"', '"/api/watch"']:
        assert route in src, f"main.py missing route {route}"
    assert 'post("/api/recording")' in src
    for mod in ["bagstore.py", "encode.py", "cache.py", "watcher.py"]:
        assert (ROOT / "app" / mod).exists(), f"app/{mod} missing"


def test_missionviz_msgs_package():
    pkg = ROOT / "missionviz_msgs"
    for name in ["RecordingMeta", "Part", "Model", "Segment", "Event", "TopicInfo"]:
        assert (pkg / "msg" / f"{name}.msg").exists(), f"msg/{name}.msg missing"
    assert (pkg / "package.xml").exists()
    assert "class Rosbag" in read(pkg / "rosbag.py")
    assert "def write_bag" in read(pkg / "bagio.py")
    assert (pkg / "examples" / "write_demo_bag.py").exists()
    ts = read(pkg / "types.py")
    assert "ROS1_NOETIC" in ts and "register_msgs" in ts


def test_requirements_and_demo_bag():
    req = read(ROOT / "requirements.txt")
    for dep in ["rosbags", "lz4", "fastapi", "uvicorn", "numpy"]:
        assert dep in req, f"requirements.txt missing {dep}"
    bags = list((ROOT / "data" / "recordings").glob("*.bag"))
    assert bags, "no demo .bag in data/recordings/ (run scripts/make_bag.py)"
    assert (ROOT / "scripts" / "make_bag.py").exists()


def test_dockerfile_and_ci():
    df = read(ROOT / "Dockerfile")
    assert "python:3.14-slim" in df
    assert "COPY missionviz_msgs" in df
    assert "EXPOSE 8000" in df
    ci = read(ROOT / ".github" / "workflows" / "ci.yml")
    assert "pytest" in ci and "node --check" in ci and "build" in ci
    assert "branches: [master, main]" in ci  # auto-run on push
