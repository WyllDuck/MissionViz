"""Regression tests for the timeline fixes and the single-message dot inspection.

Behavioral core: the pure helpers in app/static/js/timeline_map.js, executed
here through the node suites (tests/timebar_regressions.test.mjs plus the
pre-existing tests/timeline_map.test.mjs) so CI's pytest matrix runs them;
ci.yml's wildcard Node job runs the same files independently as well.

Wiring contracts: source-level checks that timebar.js / clock.js / tabs.js /
reload.js actually use those node-tested helpers (map-cache key covering the
active tab's compact records, AbortController listener generations in
buildTimeline, clear-selection-before-seek ordering, drag-guarded pure
auto-centering, finite seek targets) and that topic dots call
messageinspect.js selectMessage with data-message-t/data-message-index while
crowd bars stay non-interactive and topic multi-selection is untouched.
"""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
JS = ROOT / "app" / "static" / "js"
NODE = shutil.which("node")


def read(p):
    return Path(p).read_text()


def body_of(src, signature):
    """Source of a top-level function starting at `signature`, up to the next
    top-level function declaration (nested code is indented, so a column-0
    `function`/`export function` line always starts a new top-level function)."""
    start = src.index(signature)
    m = re.search(r"\n(?:export\s+)?function\s+\w", src[start + len(signature):])
    end = start + len(signature) + m.start() if m else len(src)
    return src[start:end]


def run_node(script):
    if NODE is None:
        pytest.skip("node is not available on this runner")
    proc = subprocess.run(
        [NODE, str(ROOT / "tests" / script)], capture_output=True, text=True, timeout=180
    )
    assert proc.returncode == 0, f"node tests/{script} failed:\n{proc.stdout}\n{proc.stderr}"
    return proc


# ---------------- node suites (behavioral core) ----------------

def test_node_timebar_regression_suite():
    """Cache-key, seek/click, centering, geometry and message-selection regressions."""
    run_node("timebar_regressions.test.mjs")


def test_node_timeline_map_suite_still_passes():
    """The pre-existing compact-map suite must keep passing after the helper additions."""
    run_node("timeline_map.test.mjs")


def test_owned_js_modules_parse():
    if NODE is None:
        pytest.skip("node is not available on this runner")
    for name in ["timebar.js", "clock.js", "timeline_map.js", "tabs.js", "reload.js"]:
        proc = subprocess.run(
            [NODE, "--check", str(JS / name)], capture_output=True, text=True, timeout=60
        )
        assert proc.returncode == 0, f"node --check {name} failed:\n{proc.stderr}"


# ---------------- wiring contracts ----------------

def test_buildtimeline_listeners_are_aborted_between_reloads():
    """In-place reloads rebuild on the same #timeline element: every build must
    abort the previous generation's tl/window listeners, otherwise handlers
    stack (double scrubs, self-cancelling compact toggles, dblclick zoom reset)."""
    tb = read(JS / "timebar.js")
    body = body_of(tb, "function buildTimeline")
    assert "new AbortController()" in body
    assert "timelineAbort.abort()" in body
    assert body.index("timelineAbort.abort()") < body.index("addEventListener("), \
        "the previous listener generation must be aborted before new ones register"
    calls = [m.start() for m in re.finditer(r"addEventListener\(", body)]
    assert len(calls) >= 8, "resize/wheel/click/contextmenu/mousedown/dblclick/mousemove/mouseup must stay wired"
    for i, start in enumerate(calls):
        end = calls[i + 1] if i + 1 < len(calls) else len(body)
        assert "signal" in body[start:end], "every buildTimeline listener must carry the abort signal"


def test_map_cache_key_covers_active_tab_compact_records():
    """syncTimelineMap must key on the active tab's compact records, not only
    width/tView — otherwise a tab switch or reload reuses stale geometry."""
    tb = read(JS / "timebar.js")
    body = body_of(tb, "function syncTimelineMap")
    assert "compactRecordsSignature" in body
    assert "timelineMapKey" in body
    tm = read(JS / "timeline_map.js")
    assert "export function compactRecordsSignature" in tm
    assert re.search(r"import\s*\{[^}]*\bcompactRecordsSignature\b[^}]*\}\s*from\s*['\"]\./timeline_map\.js['\"]", tb)


def test_click_outside_selection_clears_before_seek():
    """seek() clamps to state.timeSel, so a click outside the selection must
    clear it first — otherwise the click snaps to the old selection's edge."""
    tb = read(JS / "timebar.js")
    body = body_of(tb, "function buildTimeline")
    assert "resolveSeekClick" in body
    mouseup = body[body.index('addEventListener("mouseup"'):]
    assert mouseup.index("state.timeSel = null") < mouseup.index("seek(decision.t)"), \
        "state.timeSel must be cleared BEFORE seek() in the click handler"
    tm = read(JS / "timeline_map.js")
    assert "export function resolveSeekClick" in tm
    assert "export function clampSeekTime" in tm


def test_center_time_view_uses_pure_helper_and_guards_drags():
    """Auto-centering must be the pure node-tested decision, must not rerender
    mid-gesture (frozen drag geometry + piecewise compact map), and seek/tick
    must never propagate non-finite times into the timeline geometry."""
    clock = read(JS / "clock.js")
    body = body_of(clock, "function centerTimeView")
    assert "stableCenteredView" in body
    assert "compactPeriods" in body and "allowOutside" in body
    assert "state.timeDrag" in body and "state.selDrag" in body
    assert "setTView" in body
    seek_body = body_of(clock, "function seek(")
    assert "clampSeekTime" in seek_body and "state._lastCenterAt = 0" in seek_body
    assert "centerTimeView(true)" in seek_body  # explicit seeks may recenter from outside
    tick_body = body_of(clock, "function onTick")
    assert "Number.isFinite(t)" in tick_body and "centerThrottleDue" in tick_body
    assert "performance.now()" in tick_body
    tm = read(JS / "timeline_map.js")
    assert "export function centeredView" in tm
    assert "export function stableCenteredView" in tm
    assert "allowOutside = false" in tm
    assert "export function compactIntersectsView" in tm
    assert "export function centerThrottleDue" in tm
    assert re.search(r"import\s*\{[^}]*\bclampSeekTime\b[^}]*\bstableCenteredView\b[^}]*\}\s*from\s*['\"]\./timeline_map\.js['\"]", clock)


def test_geometry_helpers_wired_into_timebar():
    """Playhead and lifetime-line geometry must come from the pure helpers so
    the node tests exercise the code the app actually runs."""
    tb = read(JS / "timebar.js")
    playhead = body_of(tb, "function updatePlayhead")
    assert "playheadFraction" in playhead and "clampPlayheadX" in playhead
    assert "tl.scrollTop" in playhead and "tl.clientHeight" in playhead
    assert "playheadFraction" in body_of(tb, "function pct")
    assert "spanToPixels" in body_of(tb, "function renderTimelineRows")
    assert 'tl.addEventListener("scroll"' in body_of(tb, "function buildTimeline")
    tm = read(JS / "timeline_map.js")
    assert "export function playheadFraction" in tm
    assert "export function clampPlayheadX" in tm
    assert "export function spanToPixels" in tm


def test_tab_switch_and_reload_invalidate_the_map():
    tb = read(JS / "timebar.js")
    assert "invalidateTimelineMap" in tb.split("export {")[-1], "timebar.js must export invalidateTimelineMap"
    tabs = read(JS / "tabs.js")
    assert "invalidateTimelineMap" in body_of(tabs, "function refreshTimeline")
    reload = read(JS / "reload.js")
    assert "invalidateTimelineMap" in reload
    assert re.search(r"import\s*\{[^}]*\binvalidateTimelineMap\b[^}]*\}\s*from\s*['\"]\./timebar\.js['\"]", reload)


def test_compact_marker_menu_does_not_arm_playback_selection():
    """Opening compact options is display-only: it must not create timeSel or
    reapply clock bounds, which previously made playback snap/loop unexpectedly."""
    tb = read(JS / "timebar.js")
    body = body_of(tb, "function renderCompactMarkers")
    assert "showCompactPeriodMenu(period" in body
    assert "state.timeSel" not in body
    assert "renderTimeSel" not in body
    assert "applyClockConfig" not in body


def test_topic_dots_inspect_one_ros_message():
    """Each .topic-dot selects exactly one ROS message via messageinspect.js;
    the value tooltip is gone, crowd bars stay non-interactive, and the topic
    multi-selection used for plotting is unchanged."""
    tb = read(JS / "timebar.js")
    assert 'import("./messageinspect.js")' in tb
    assert "selectMessage(part.id, topic.name, tk, k)" in tb
    assert 'pt.addEventListener("click"' in tb
    assert 'setAttribute("data-message-t", tk)' in tb
    assert 'setAttribute("data-message-index", k)' in tb
    assert "Click to inspect this ROS message" in tb
    assert "valStr" not in tb, "the value-bearing dot tooltip must be removed"
    assert 'classList.toggle("message-sel", messageSelMatches(state.messageSel, part.id, topic.name, tk))' in tb
    assert "bar.addEventListener" not in tb, "crowd bars must remain non-interactive"
    assert "selectTopic(key, e)" in tb and "toggleTopicCircle(key)" in tb
    tm = read(JS / "timeline_map.js")
    for fn in ["messageSelKey", "messageSelMatches", "messageSelSamplePresent"]:
        assert f"export function {fn}" in tm, f"timeline_map.js missing {fn}"


def test_reload_clears_vanished_message_selection():
    """reload.js drops state.messageSel when its topic disappears or its sample
    is no longer present in the reloaded series."""
    reload = read(JS / "reload.js")
    assert "state.messageSel" in reload
    assert "messageSelSamplePresent" in reload
    assert "findTopic(sel.partId, sel.topicName)" in reload
    assert re.search(r"import\s*\{[^}]*\bmessageSelSamplePresent\b[^}]*\}\s*from\s*['\"]\./timeline_map\.js['\"]", reload)
