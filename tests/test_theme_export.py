"""Theme + export contract tests — source-level checks that run in CI without a
browser (pytest auto-discovers this file; the pure node suite
tests/theme_export.test.mjs is also executed here as a subprocess whenever a
node runtime is available, so it is exercised by the pytest CI job too).

Encodes three requirements:
1. System theme preference: the default follows prefers-color-scheme (with live
   OS changes) until the user explicitly chooses Light/Dark; existing stored
   light/night preferences still win; a clear System choice exists in General
   (pills) and the Settings menu; the bottom toggle flips the effective theme.
2. PNG/JPG pane exports always render light-theme colors on a white background
   even while the UI is night: pixels are composited SYNCHRONOUSLY onto an
   independent canvas and the user theme is restored in the same JavaScript
   turn (try/finally) immediately after drawImage and BEFORE the async toBlob.
   JPG stays white. Export theme changes are never persisted.
3. SVG exports use a transparent background (no opaque white/dark rect). The 3D
   export forces the light theme, synchronously rebuilds the scene via
   _draw3d() so every primitive (grid/text) is light-themed, clones it with
   background:null, restores the user theme immediately, then serializes —
   preserving the exact retained current-view vector geometry. The 2D export is
   WYSIWYG: canvas_svg.js records the exact canvas operations of a forced
   redraw (including Chart.js's cached Path2D line geometry, built during
   chart.update() under a recording Path2D substitution) and translates them
   1:1 to SVG — same axes, legend, grid, curves, points, events, cursor and
   selection shading as on screen, with no opaque background rect.
"""

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "app" / "static"
JS = STATIC / "js"


def read(p):
    return Path(p).read_text()


def fn_body(src, name):
    """Extract a top-level `function name(...)` body (up to the next top-level
    function/export) for ordered source-contract assertions."""
    m = re.search(rf"^function {re.escape(name)}\b", src, re.M)
    assert m, f"function {name} not found"
    rest = src[m.start():]
    nxt = re.search(r"^(function |export |async function )", rest[1:], re.M)
    return rest[: nxt.start() + 1] if nxt else rest


# ---------------- 1. System theme preference ----------------

def test_theme_preference_resolution_contract():
    theme = read(JS / "theme.js")
    # stored explicit light/night preferences still win; anything else = system
    assert 'localStorage.getItem("mviz-theme")' in theme
    assert 'stored === "light" || stored === "night"' in theme
    assert '? stored : "system"' in theme, "missing/unknown stored value must default to System"
    # system resolves through prefers-color-scheme
    assert 'matchMedia("(prefers-color-scheme: dark)")' in theme
    resolve = fn_body(theme, "resolveTheme")
    assert "systemTheme()" in resolve
    # state.theme stays the EFFECTIVE light/night theme for all renderers
    # (view3d.js / plot2d.js / plot3d.js branch on it directly)
    assert "state.theme = effective;" in theme
    assert "document.documentElement.dataset.theme = effective;" in theme
    assert 'state.theme === "night"' in read(JS / "plotting_tools" / "mapview" / "view3d.js")


def test_theme_live_system_changes_until_explicit_choice():
    theme = read(JS / "theme.js")
    init = fn_body(theme, "initTheme")
    # a matchMedia change listener is registered...
    assert 'addEventListener("change"' in init
    # ...but only applies while the preference is still "system"
    listener = re.search(r"onSystemChange = \(e\) => \{([^}]*)\}", init)
    assert listener and 'state.themePref === "system"' in listener.group(1)
    # explicit choices persist; "system" is a persistable choice too
    apply = fn_body(theme, "applyTheme")
    assert 'localStorage.setItem("mviz-theme", state.themePref)' in apply
    assert 'pref === "light" || pref === "night" ? pref : "system"' in apply


def test_theme_export_helpers_do_not_persist():
    theme = read(JS / "theme.js")
    for name in ["forceLightTheme", "restoreUserTheme"]:
        body = fn_body(theme, name)
        assert "localStorage.setItem" not in body, f"{name} must not touch the stored preference"
    assert 'applyEffective("light")' in fn_body(theme, "forceLightTheme")
    # restore re-resolves the preference (System included) and redraws
    assert "resolveTheme(state.themePref)" in fn_body(theme, "restoreUserTheme")
    exported = set()
    for m in re.finditer(r"export\s*\{([^}]*)\}", theme, re.S):
        exported.update(re.findall(r"\w+", m.group(1)))
    for name in ["initTheme", "applyTheme", "forceLightTheme", "restoreUserTheme"]:
        assert name in exported, f"theme.js does not export {name}"


def test_system_choice_in_general_and_settings_menu():
    html = read(STATIC / "index.html")
    pills = re.search(r'<div class="seg-pills" id="pills-theme".*?</div>', html, re.S)
    assert pills, "#pills-theme group missing"
    for v in ["system", "light", "night"]:
        assert f'data-v="{v}"' in pills.group(0), f"General theme pills missing {v}"
    # general.js wires every pill click to applyTheme(b.dataset.v), including System
    general = read(JS / "general.js")
    assert "#pills-theme button" in general and "applyTheme(b.dataset.v)" in general

    menubar = read(JS / "menubar.js")
    assert "Theme: System" in menubar and 'applyTheme("system")' in menubar
    # exactly one menu entry is checked: the stored PREFERENCE, not the
    # effective theme (System can resolve to the opposite effective theme)
    assert 'checked: () => state.themePref === "system"' in menubar
    assert 'checked: () => state.themePref === "light"' in menubar
    assert 'checked: () => state.themePref === "night"' in menubar


def test_bottom_toggle_flips_effective_theme():
    toolbar = read(JS / "toolbar.js")
    # toggles from the EFFECTIVE theme (sensible from System: lands on the
    # opposite of what the OS currently shows) and pins it via applyTheme
    assert 'applyTheme(state.theme === "light" ? "night" : "light")' in toolbar


def test_theme_applied_before_first_paint():
    html = read(STATIC / "index.html")
    script = re.search(r"<script>\s*// Set the theme before first paint.*?</script>", html, re.S)
    assert script, "index.html must set data-theme in an inline head script"
    body = script.group(0)
    assert 'localStorage.getItem("mviz-theme")' in body
    assert "prefers-color-scheme" in body
    assert "document.documentElement.dataset.theme" in body
    # the inline script must run before the stylesheet so first paint matches
    assert script.start() < html.index('<link rel="stylesheet" href="/static/style.css"')


# ---------------- 2. PNG/JPG exports: light theme + white background ----------------

def test_png_jpg_export_forces_light_and_restores_same_turn():
    export = read(JS / "exportpane.js")
    assert 'import { forceLightTheme, restoreUserTheme } from "./theme.js";' in export
    body = fn_body(export, "exportImage")
    # light theme is forced BEFORE the pane canvas is captured...
    assert body.index("forceLightTheme()") < body.index("paneCanvas(p)")
    # ...both formats are composited onto an opaque white background...
    assert body.count('x.fillStyle = "#ffffff";') == 1, "one shared white composite for PNG and JPG"
    assert body.index('x.fillStyle = "#ffffff";') < body.index("x.drawImage(c, 0, 0)")
    # ...and the user theme is restored in the SAME turn: after drawImage and
    # before toBlob, guarded by try/finally so errors still restore. The tmp
    # canvas already holds the pixels, so no async interval runs in the wrong
    # theme (no restore inside the async toBlob callback).
    assert "try {" in body and "finally {" in body
    assert body.index("x.drawImage(c, 0, 0)") < body.index("finally") < body.index("tmp.toBlob")
    assert "restoreUserTheme()" in body[body.index("finally"):]
    assert body.count("restoreUserTheme()") == 1, "restore only in the finally, never in a callback"
    # toBlob only downloads the already-composited tmp canvas
    assert 'tmp.toBlob((b) => b && downloadFile(`${base}.jpg`, b), "image/jpeg", 0.95)' in body  # JPG stays white
    assert 'tmp.toBlob((b) => b && downloadFile(`${base}.png`, b), "image/png")' in body


def test_png_jpg_export_is_supersampled_and_restores_density():
    """Raster exports re-render at EXPORT_SCALE× the on-screen pixel density
    (true re-render, not an upscale) and restore the render density in the
    same turn, before the theme restore redraws at normal density."""
    export = read(JS / "exportpane.js")
    body = fn_body(export, "exportImage")
    assert "EXPORT_SCALE = 2" in export and "MAX_EXPORT_PIXELS" in export  # capped supersampling
    assert "exportScaleFor" in export
    # density hooks per renderer, all restored inside the finally
    assert "Chart.helpers.retinaScale" in body      # 2D Chart.js plots
    assert "resolutionScale" in body                # Cesium globe
    assert "_exportScale" in body                   # custom 3D plot + 2D canvas globe
    assert body.index("finally") < body.index("restoreUserTheme()")
    fin = body[body.index("finally"):]
    assert fin.index("retinaScale") < fin.index("restoreUserTheme()")
    assert fin.index("resolutionScale") < fin.index("restoreUserTheme()")
    # the density hooks exist in the renderers
    p3 = read(JS / "plotting_tools" / "plot3d" / "plot3d.js")
    assert "pane._exportScale" in p3
    cg = read(JS / "plotting_tools" / "mapview" / "canvas_globe.js")
    assert "pane._exportScale" in cg


def test_png_jpg_export_still_exports_all_pane_types():
    export = read(JS / "exportpane.js")
    canvas = fn_body(export, "paneCanvas")
    for hook in ["p.viewer.render()", "p.chart.canvas", "p._canvas3"]:
        assert hook in canvas, f"paneCanvas lost {hook}"
    # the 2D fallback globe is re-rendered synchronously with the export theme
    assert "p._canvasGlobeDraw?.()" in canvas
    assert 'if (fmt === "png" || fmt === "jpg") exportImage(p, fmt);' in export


def test_globe_png_export_composites_dom_overlays():
    """The WebGL canvas alone loses the HTML label overlay (vehicle tags,
    located-event labels, arrows, diamonds) and the NED widget — the globe
    PNG/JPG export must composite them onto the capture."""
    export = read(JS / "exportpane.js")
    body = fn_body(export, "exportImage")
    hook = "drawGlobeOverlays(x, p, tmp)"
    assert hook in body, "globe export no longer composites the DOM overlays"
    # after the WebGL canvas is drawn, still inside the same synchronous turn
    assert body.index("x.drawImage(c, 0, 0)") < body.index(hook) < body.index("finally")
    overlays = fn_body(export, "drawGlobeOverlays")
    for h in [".globe-labels", ".globe-label", "canvas.ned", "nedCanvas", "getComputedStyle", "fillText"]:
        assert h in overlays, f"drawGlobeOverlays lost {h}"


# ---------------- 3. SVG exports: transparent background ----------------

def test_plot3d_svg_export_forces_light_scene_and_restores_same_turn():
    export = read(JS / "exportpane.js")
    body = fn_body(export, "exportPlot3dSvg")
    # exact retained current-view scene (existing contract, must not regress)
    assert "p._draw3d ? p._draw3d() : p._scene3d" in body
    # exports must not consider dark mode: force light BEFORE rebuilding the
    # scene via _draw3d(), so every primitive (grid, axes, text) is generated
    # with light-theme colors — not just the background swapped
    assert body.index("forceLightTheme()") < body.index("p._draw3d ? p._draw3d() : p._scene3d")
    # transparent background: serialize a COPY without scene.background (the
    # retained scene itself is never mutated) — no opaque white/dark rect
    assert "scene = { ...scene, background: null };" in body
    # user theme restored in the same turn (try/finally), before serializing
    assert "try {" in body and "finally {" in body
    assert body.index("finally") < body.index("sceneToSvg(scene)")
    assert "restoreUserTheme()" in body[body.index("finally"):]
    assert body.count("restoreUserTheme()") == 1
    assert "sceneToSvg(scene)" in body
    assert body.index("background: null") < body.index("sceneToSvg(scene)")


def test_plot2d_svg_export_is_wysiwyg_and_transparent():
    export = read(JS / "exportpane.js")
    body = fn_body(export, "exportPlot2dSvg")
    # light-theme normalization around the recorded redraw, restored same turn
    assert body.index("forceLightTheme()") < body.index("chartToSvg(chart")
    assert "try {" in body and "finally {" in body
    assert "restoreUserTheme()" in body[body.index("finally"):]
    # WYSIWYG: exact canvas-operation recording (not a rebuilt simplified chart)
    svg = read(JS / "plotting_tools" / "plot2d" / "canvas_svg.js")
    assert "export function chartToSvg(chart" in svg
    for hook in ["chart.draw()", 'chart.update("none")', "RecPath2D", "window.Path2D = RecPath2D",
                 "bezierCurveTo", "fillText", "clipPath", "function parseFont",
                 'data-missionviz-vector="true"', "viewBox="]:
        assert hook in svg, f"canvas_svg.js lost {hook}"
    # the Path2D substitution must wrap the update: Chart.js builds and caches
    # the dataset line geometry during chart.update(), later draw() reuses it
    # (semicolon needles skip the header comment mentions)
    assert svg.index("window.Path2D = RecPath2D") < svg.index('chart.update("none");') < svg.index("chart.draw();")
    # parseFont must accept Chart.js's "normal 12px 'Helvetica Neue', ..."
    # shorthand (leading normal keywords), not fall back to 10px sans-serif
    assert "normal|italic|oblique" in svg and "normal|bold|bolder" in svg
    # transparent background: the recorder emits only what the chart draws —
    # no hardcoded opaque full-canvas white rect anywhere in the export path
    assert 'fill="#ffffff"' not in svg
    assert 'fill="#fff"' not in svg
    assert "<image" not in svg


def test_scene_to_svg_default_background_behavior_preserved():
    scene = read(JS / "plotting_tools" / "scene.js")
    # sceneToSvg still emits scene.background by default — the existing node
    # suite tests/plot3d.test.mjs counts on that rect; transparency is achieved
    # in exportpane.js by dropping background on a copy (test above)
    assert "export function sceneToSvg(scene)" in scene
    assert "if (scene.background)" in scene
    assert 'data-missionviz-vector="true"' in scene
    assert "<image" not in scene


# ---------------- node suite wiring ----------------

def test_theme_export_node_suite_runs():
    """Run the pure node suite (SVG transparent-background geometry tests).
    Skipped only when no node runtime exists; CI's pytest job has node, so the
    suite is exercised there and independently by ci.yml's wildcard Node job."""
    suite = ROOT / "tests" / "theme_export.test.mjs"
    assert suite.exists()
    src = suite.read_text()
    assert "sceneToSvg" in src and "transparent" in src
    node = shutil.which("node")
    if not node:
        pytest.skip("node runtime not available")
    proc = subprocess.run([node, str(suite)], capture_output=True, text=True, timeout=120)
    assert proc.returncode == 0, f"theme_export.test.mjs failed:\n{proc.stdout}\n{proc.stderr}"
    assert "theme_export tests passed" in proc.stdout
