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
    for el in ['id="app"', 'id="topbar"', 'id="tabbar"', 'id="viewports"', 'id="sidebar"',
               'id="timeline"', 'id="hud"', 'id="btn-refresh"', 'id="chk-autorefresh"',
               'id="btn-play"', 'id="btn-reset"', 'id="inp-time"',
               'id="tab-name"', 'id="tab-color"', 'id="file-input"']:
        assert el in html, f"index.html missing {el}"
    # recordings are .bag uploads now
    assert 'accept=".bag' in html


# ---------------- JS modules: required exports ----------------

def test_js_module_exports():
    expected = {
        "state.js": ["state", "topicKey", "allTopicKeys", "splitTopicKey", "sampleIndexAt", "topicValueAt", "curTab"],
        "timebar.js": ["buildTimeline", "renderTimelineRows", "selectTopic", "toggleTopicCircle",
                       "updateTopicSelClasses", "applyTopicFilter", "prevMarker", "nextMarker", "toggleCompact"],
        "tabs.js": ["renderTabbar", "addTab", "switchTab", "closeTab", "saveTabs", "loadTabs",
                    "saveViewConfig", "toYaml", "wireTabSection"],
        "exportpane.js": ["exportPane", "paneRows"],
        "clock.js": ["seek", "centerTimeView", "onTick", "renderHudTopics"],
        "watch.js": ["wireWatch"],
        "reload.js": ["reloadData"],
        "topicfetch.js": ["loadSeries", "loadAllSeries"],
        "panes.js": ["renderViewports", "dropSelectionOnPane", "dropTopicOnPane", "plotTitle", "seriesForTopic"],
        "plot2d.js": ["buildPlotInto", "rebuildPlotData", "plotDatasets"],
        "plot3d.js": ["buildPlot3dInto", "plot3dPoints"],
        "settings.js": ["buildSidePanel", "renderProperties", "renderPaneProps", "renderPinned"],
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
    settings = read(JS / "settings.js")
    for hook in ["data-exp", "pp-selmode", "pp-events", "data-lim-auto", "data-lim3-auto"]:
        assert hook in settings, f"settings.js missing {hook}"


def test_plot_features():
    p2 = read(JS / "plot2d.js")
    assert "overlayPlugin" in p2 and "applyLimits" in p2 and 'mode === "xy"' in p2
    p3 = read(JS / "plot3d.js")
    assert "limits3" in p3 and "showEvents" in p3 and "inSel" in p3
    view3d = read(JS / "view3d.js")
    assert "preserveDrawingBuffer: true" in view3d  # PNG/JPG export of the globe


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
