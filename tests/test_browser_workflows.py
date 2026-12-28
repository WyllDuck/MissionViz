"""Real-Chromium user workflows for the latest MissionViz regression batch.

The normal pytest job skips this module when Playwright is not installed. CI's
browser job installs the pinned Playwright/Chromium and runs ``-m browser``.
"""

import base64
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

import pytest

sync_playwright = pytest.importorskip("playwright.sync_api").sync_playwright

pytestmark = pytest.mark.browser
ROOT = Path(__file__).resolve().parent.parent


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="module")
def app_port():
    port = free_port()
    env = os.environ.copy()
    env["MVIZ_WATCH"] = "0"
    log = tempfile.TemporaryFile()
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "backend.main:app", "--host", "127.0.0.1", "--port", str(port)],
        cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT,
    )
    try:
        deadline = time.time() + 60
        while time.time() < deadline:
            if proc.poll() is not None:
                log.seek(0)
                raise RuntimeError("uvicorn exited:\n" + log.read().decode(errors="replace"))
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/meta", timeout=1) as response:
                    if response.status == 200:
                        break
            except Exception:
                time.sleep(0.1)
        else:
            raise RuntimeError("uvicorn did not become ready")
        yield port
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        log.close()


@pytest.fixture(scope="module")
def browser(app_port):
    with sync_playwright() as playwright:
        instance = playwright.chromium.launch(
            headless=True,
            args=["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--hide-scrollbars"],
        )
        yield instance
        instance.close()


@pytest.fixture
def page(browser, app_port, request):
    color_scheme = getattr(request, "param", "light")
    context = browser.new_context(
        viewport={"width": 1440, "height": 900},
        device_scale_factor=1,
        locale="en-US",
        timezone_id="UTC",
        color_scheme=color_scheme,
        reduced_motion="reduce",
        permissions=["clipboard-read", "clipboard-write"],
    )

    def route_handler(route):
        url = route.request.url
        if url.startswith(f"http://127.0.0.1:{app_port}") or url.startswith("https://cdn.jsdelivr.net/") or url.startswith("https://unpkg.com/"):
            route.continue_()
        else:
            route.abort()

    context.route("**/*", route_handler)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{app_port}/", wait_until="domcontentloaded")
    page.wait_for_function("() => window.state && window.state.started === true", timeout=120_000)
    pause(page)
    yield page
    context.close()
    assert errors == [], "browser page errors: " + "\n".join(errors)


def pause(page):
    page.evaluate("""() => {
      state.playing = false;
      if (state.master?.clock) state.master.clock.shouldAnimate = false;
      if (state.fallbackClock) state.fallbackClock.shouldAnimate = false;
      for (const p of state.panes) if (p.viewer?.clock) p.viewer.clock.shouldAnimate = false;
    }""")


def set_view(page, t0, t1, periods=None):
    page.evaluate("""async ({t0, t1, periods}) => {
      const tb = await import('/static/js/timebar.js');
      state.tabs[state.activeTab].compactPeriods = periods || [];
      tb.invalidateTimelineMap();
      tb.setTView(t0, t1);
      state.timeSel = null;
      tb.renderTimeSel();
    }""", {"t0": t0, "t1": t1, "periods": periods or []})
    pause(page)


def apply_theme(page, name):
    page.evaluate("""async (name) => {
      const theme = await import('/static/js/theme.js');
      theme.applyTheme(name);
    }""", name)


def setup_shot(page, name, settle=250):
    page.evaluate("(name) => window.MV.docShots.setup(name)", name)
    pause(page)
    page.wait_for_timeout(settle)


def export_file(page, pane_type, fmt):
    # Software WebGL can occasionally take far longer on a loaded CI runner.
    # This is only a wait ceiling; all content/byte-identity assertions stay strict.
    with page.expect_download(timeout=90_000) as info:
        page.evaluate("""async ({paneType, fmt}) => {
          const exporter = await import('/static/js/exportpane.js');
          const pane = state.panes.find((p) => p.type === paneType);
          if (!pane) throw new Error('missing pane ' + paneType);
          exporter.exportPane(pane, fmt);
        }""", {"paneType": pane_type, "fmt": fmt})
    download = info.value
    return Path(download.path()).read_bytes()


def png_corner(page, data):
    encoded = base64.b64encode(data).decode()
    return page.evaluate("""async (encoded) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + encoded;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    }""", encoded)


@pytest.mark.parametrize("page", ["dark"], indirect=True)
def test_system_theme_default_live_updates_and_explicit_override(page):
    assert page.evaluate("() => [state.themePref, state.theme]") == ["system", "night"]
    assert page.locator("html").get_attribute("data-theme") == "night"
    page.emulate_media(color_scheme="light")
    page.wait_for_function("() => state.theme === 'light'")
    page.emulate_media(color_scheme="dark")
    page.wait_for_function("() => state.theme === 'night'")

    apply_theme(page, "light")
    page.emulate_media(color_scheme="light")
    page.wait_for_timeout(100)
    page.emulate_media(color_scheme="dark")
    page.wait_for_timeout(100)
    assert page.evaluate("() => [state.themePref, state.theme]") == ["light", "light"]
    apply_theme(page, "system")
    page.wait_for_function("() => state.theme === 'night'")
    assert "active" in page.locator('#pills-theme button[data-v="system"]').get_attribute("class")


def test_compact_playhead_lifetime_scroll_and_transport(page):
    periods = [
        {"id": "c", "t0": 100, "t1": 200, "width": 40, "collapsed": True},
        {"id": "k", "t0": 460, "t1": 520, "width": 40, "collapsed": True},
    ]
    set_view(page, 0, 600, periods)
    positions = []
    for t in [0, 100, 150, 200, 460, 500, 520, 600]:
        geometry = page.evaluate("""(t) => {
          window.MV.seek(t);
          const timeline = document.querySelector('#timeline');
          const lane = timeline.querySelector('.tl-lane').getBoundingClientRect();
          const playhead = document.querySelector('#playhead').getBoundingClientRect();
          return {laneLeft: lane.left, laneRight: lane.right,
                  left: playhead.left, right: playhead.right,
                  top: playhead.top, bottom: playhead.bottom,
                  timelineTop: timeline.getBoundingClientRect().top,
                  timelineBottom: timeline.getBoundingClientRect().bottom};
        }""", t)
        assert geometry["left"] >= geometry["laneLeft"] - 1
        assert geometry["right"] <= geometry["laneRight"] + 1
        assert geometry["right"] > geometry["left"]
        positions.append(geometry["left"])
    assert positions == sorted(positions), positions

    lifetime = page.evaluate("""() => {
      const row = [...document.querySelectorAll('.tl-row.topic')]
        .find((r) => r.dataset.topic === 'kick_stage|/propulsion/kick_stage/thrust');
      const line = row?.querySelector('.topic-line');
      const rect = line?.getBoundingClientRect();
      const lane = document.querySelector('#timeline .tl-lane').getBoundingClientRect();
      return rect ? {width: rect.width, left: rect.left, right: rect.right,
                     laneLeft: lane.left, laneRight: lane.right} : null;
    }""")
    assert lifetime and lifetime["width"] >= 2
    assert lifetime["left"] >= lifetime["laneLeft"] - 1
    assert lifetime["right"] <= lifetime["laneRight"] + 1

    page.evaluate("() => { document.querySelector('#timeline').scrollTop = 500; }")
    page.wait_for_function("""() => document.querySelector('#playhead').style.top ===
      `${document.querySelector('#timeline').scrollTop}px`""", timeout=5000)
    scrolled = page.evaluate("""() => {
      const element = document.querySelector('#timeline');
      const timeline = element.getBoundingClientRect();
      const indicator = document.querySelector('#playhead');
      const playhead = indicator.getBoundingClientRect();
      return {timelineTop: timeline.top, timelineBottom: timeline.bottom,
              top: playhead.top, bottom: playhead.bottom,
              scrollTop: element.scrollTop, styleTop: indicator.style.top,
              offsetParent: indicator.offsetParent?.id};
    }""")
    assert scrolled["top"] >= scrolled["timelineTop"] - 1, scrolled
    assert scrolled["bottom"] <= scrolled["timelineBottom"] + 1, scrolled

    page.evaluate("() => window.MV.seek(150)")
    page.select_option("#sel-rate", "100")
    assert page.evaluate("() => state.currentT") == 150
    assert page.evaluate("() => state.master.clock.multiplier") == 100
    page.select_option("#sel-mode", "back")
    assert page.evaluate("() => state.currentT") == 150
    assert page.evaluate("() => state.master.clock.multiplier") == -100

    page.evaluate("""async () => {
      state.timeSel = null;
      const tb = await import('/static/js/timebar.js');
      tb.renderTimeSel();
      document.querySelector('.compact-period').click();
    }""")
    page.wait_for_selector("#ctx-menu")
    assert page.evaluate("() => state.timeSel") is None
    assert page.evaluate("() => state.currentT") == 150


def test_actual_playback_recenters_backward_and_freezes_around_compact(page):
    set_view(page, 0, 100)
    page.evaluate("() => window.MV.seek(90)")
    page.select_option("#sel-mode", "back")
    page.select_option("#sel-rate", "20")
    page.evaluate("() => { state.playing = true; state.master.clock.shouldAnimate = true; }")
    page.wait_for_function("() => state.tView.t0 !== 0", timeout=5000)
    pause(page)
    assert page.evaluate("() => state.currentT") <= 90

    periods = [{"id": "c", "t0": 100, "t1": 200, "width": 40, "collapsed": True}]
    set_view(page, 0, 600, periods)
    page.evaluate("() => window.MV.seek(150)")
    before = page.evaluate("() => ({...state.tView})")
    page.select_option("#sel-mode", "loop")
    page.select_option("#sel-rate", "600")
    page.evaluate("() => { state.playing = true; state.master.clock.shouldAnimate = true; }")
    page.wait_for_function("() => state.currentT > 150", timeout=5000)
    playback = page.evaluate("""() => ({t: state.currentT, playing: state.playing,
      animate: state.master?.clock?.shouldAnimate, multiplier: state.master?.clock?.multiplier,
      clockT: state.master?.clock ? Cesium.JulianDate.secondsDifference(state.master.clock.currentTime, state.epoch) : null,
      hasTick: !!state.tickHandler, sameViewer: state.master === window.viewer,
      mode: state.mode, view: {...state.tView}})""")
    pause(page)
    assert playback["t"] > 150, playback
    assert page.evaluate("() => ({...state.tView})") == before


def test_matrix_raw_tab_persistence_and_single_message_clipboard(page):
    set_view(page, 0, 10)
    page.evaluate("""() => {
      const row = [...document.querySelectorAll('.tl-row.topic')]
        .find((r) => r.dataset.topic === 'vehicle|/aero/vehicle/Cd');
      row.querySelector('.tl-label').click();
    }""")
    page.wait_for_selector("#prop-inspect")
    assert page.locator(".matrix-table tbody tr").count() == 3
    assert "0.32" in page.locator(".matrix-table").inner_text()
    page.click("#prop-inspect")
    page.wait_for_function("""() => {
      const pane = state.panes.find((p) => p.type === 'raw');
      return pane && pane.rawText && pane.rawText.includes('Float64MultiArray');
    }""")
    # schema 3.0: the tab title is the topic's display label (catalog name),
    # while topic.name stays the full-path identity used in rawTopic.
    assert page.evaluate("() => state.tabs[state.activeTab].name") == "Cd"
    assert page.evaluate("() => state.panes.find((p) => p.type === 'raw').rawTopic.topicName") == "/aero/vehicle/Cd"
    stored = page.evaluate("() => localStorage.getItem('mviz-tabs')")
    assert "rawTopic" in stored and "rawText" not in stored

    # A full startup restores the reference, not the cached text; opening the tab
    # fetches fresh content from the bag.
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("() => window.state && window.state.started === true", timeout=120_000)
    pause(page)
    raw_index = page.evaluate("() => state.tabs.findIndex((t) => t.panes.some((p) => p.type === 'raw'))")
    assert raw_index >= 0
    page.evaluate("""async (index) => {
      const tabs = await import('/static/js/tabs.js');
      tabs.switchTab(index);
    }""", raw_index)
    page.wait_for_function("""() => {
      const pane = state.panes.find((p) => p.type === 'raw');
      return pane && pane.rawText && pane.rawText.includes('mviz-row-labels');
    }""")

    page.evaluate("""async () => {
      const tabs = await import('/static/js/tabs.js');
      tabs.switchTab(0);
    }""")
    set_view(page, 0, 10)
    page.wait_for_function("""() => {
      const row = [...document.querySelectorAll('.tl-row.topic')]
        .find((r) => r.dataset.topic === 'vehicle|/status/vehicle/speed');
      return row && row.querySelectorAll('.topic-dot').length > 1;
    }""")
    dots = page.locator('.tl-row.topic[data-topic="vehicle|/status/vehicle/speed"] .topic-dot')
    dots.nth(0).click()
    page.wait_for_function("""() => state.inspector.kind === 'message' &&
      document.querySelector('#message-text')?.value.includes('data:')""")
    first = page.locator("#message-text").input_value()
    assert page.locator(".topic-dot.message-sel").count() == 1
    # One dot = one ROS message. The browser receives a server-decimated series
    # (max_points cap), so dot times depend on the decimation stride and the
    # visible window rather than the raw bag sampling: read the second dot's
    # own timestamp and assert the inspector shows exactly that message.
    second_t = float(dots.nth(1).get_attribute("data-message-t"))
    assert second_t > 0
    dots.nth(1).click()
    page.wait_for_function("""({old, t}) => {
      const area = document.querySelector('#message-text');
      return state.messageSel?.t === t && area && area.value !== old &&
        area.value.includes(`# t: ${t.toFixed(9)}`) && !area.value.startsWith('Loading');
    }""", arg={"old": first, "t": second_t})
    second = page.locator("#message-text").input_value()
    assert first != second
    assert page.locator(".topic-dot.message-sel").count() == 1
    assert page.evaluate("() => state.messageSel.t") == second_t

    page.click("#message-copy")
    page.wait_for_timeout(100)
    assert page.evaluate("() => navigator.clipboard.readText()") == second
    partial = page.evaluate("""() => {
      const area = document.querySelector('#message-text');
      area.setSelectionRange(2, 12);
      return area.value.slice(area.selectionStart, area.selectionEnd);
    }""")
    assert partial == second[2:12]


@pytest.mark.parametrize("page", ["dark"], indirect=True)
def test_exports_are_light_and_svg_is_transparent(page):
    assert page.evaluate("() => state.theme") == "night"
    for shot, pane_type, fmt in [
        ("plot3d", "plot3d", "svg"),
        ("plot3d", "plot3d", "png"),
        ("plot3d", "plot3d", "jpg"),
        ("plot2d", "plot", "svg"),
        ("plot2d", "plot", "png"),
    ]:
        setup_shot(page, shot)
        apply_theme(page, "night")
        night = export_file(page, pane_type, fmt)
        assert page.evaluate("() => state.theme") == "night"
        apply_theme(page, "light")
        light = export_file(page, pane_type, fmt)
        assert page.evaluate("() => state.theme") == "light"
        assert night == light, f"{shot} {fmt} differs by UI theme"
        if fmt == "svg":
            text = night.decode()
            assert "<image" not in text
            assert 'data-missionviz-vector="true"' in text
            if pane_type == "plot3d":
                pass  # marker asserted above; scene SVG has no canvas rects
            else:
                # WYSIWYG 2D export records the exact canvas ops, so legit
                # content rects exist (selection highlight, legend boxes...).
                # The contract is: no OPAQUE full-canvas background rect.
                vb = re.search(r'viewBox="0 0 ([\d.]+) ([\d.]+)"', text)
                assert vb, "svg viewBox missing"
                vw, vh = float(vb.group(1)), float(vb.group(2))
                for rm in re.finditer(r"<rect\b[^>]*>", text):
                    tag = rm.group(0)
                    wm = re.search(r'width="([\d.]+)"', tag)
                    hm = re.search(r'height="([\d.]+)"', tag)
                    fm = re.search(r'fill="([^"]+)"', tag)
                    if not (wm and hm and fm):
                        continue
                    w, h, fill = float(wm.group(1)), float(hm.group(1)), fm.group(1)
                    opaque = fill not in ("none", "transparent") and 'fill-opacity="0' not in tag
                    assert not (opaque and w * h >= 0.98 * vw * vh), \
                        f"opaque full-canvas background rect in 2D SVG: {tag}"
        if fmt == "png" and pane_type == "plot3d":
            assert png_corner(page, night) == [255, 255, 255, 255]

    # Same settled camera for both captures: resetting it would change Cesium's
    # level-of-detail state and is not the user workflow being tested here.
    setup_shot(page, "overview", settle=1500)
    apply_theme(page, "night")
    night = export_file(page, "globe", "png")
    assert page.evaluate("() => state.theme") == "night"
    apply_theme(page, "light")
    light = export_file(page, "globe", "png")
    assert night == light
    assert png_corner(page, night) == [255, 255, 255, 255]


def test_viewer_teardown_covers_rebuild_replacement_and_tab_switch(page):
    result = page.evaluate("""async () => {
      const key = 'earth|/environment/sun/elevation_deg';
      const view = await import('/static/js/plotting_tools/mapview/view3d.js');
      const panes = await import('/static/js/panes.js');
      const tabs = await import('/static/js/tabs.js');
      window.MV.seek(480.2);
      view.setInfoLayer(key, true);
      const before = state.panes.find((p) => p.type === 'globe');
      const oldViewer = before.viewer;
      const oldPrimitive = before.overlayPrimitives[key];

      panes.renderViewports();
      const after = state.panes.find((p) => p.type === 'globe');
      view.updateInfoLayers();
      const primitive = after.overlayPrimitives?.[key];
      const color = primitive?.material?.uniforms?.color;
      const out = {
        newViewer: after.viewer !== oldViewer,
        oldDestroyed: oldViewer.isDestroyed(),
        viewerKeyed: after.overlayViewer === after.viewer,
        freshPrimitive: !!primitive && primitive !== oldPrimitive && !primitive.isDestroyed(),
        inNewScene: !!primitive && after.viewer.scene.primitives.contains(primitive),
        alpha: color?.alpha ?? 0,
      };
      view.setInfoLayer(key, false);
      out.removed = !after.overlayPrimitives?.[key] &&
        !after.viewer.scene.primitives.contains(primitive);

      // docshots and drop/replace workflows splice in new objects BEFORE render.
      view.setInfoLayer(key, true);
      const replacedViewer = after.viewer;
      const replacement = {id: 987654, type: 'globe'};
      state.panes.splice(0, state.panes.length, replacement);
      panes.renderViewports();
      out.replacementDestroyed = replacedViewer.isDestroyed() && after.viewer === null;
      out.replacementLive = !!replacement.viewer && !replacement.viewer.isDestroyed();
      out.replacementOverlay = replacement.overlayViewer === replacement.viewer &&
        !!replacement.overlayPrimitives?.[key];

      // Tab switching re-points state.panes before render; the old tab must still
      // be torn down through the initialized-pane registry.
      const previousTab = state.activeTab;
      const tabViewer = replacement.viewer;
      tabs.addTab();
      out.tabSwitchDestroyed = tabViewer.isDestroyed() && replacement.viewer === null;
      out.emptyTab = state.activeTab === previousTab + 1 && state.panes.length === 0;
      tabs.switchTab(previousTab);
      const restored = state.panes.find((p) => p.type === 'globe');
      out.tabRestoreLive = !!restored?.viewer && restored.viewer !== tabViewer &&
        !restored.viewer.isDestroyed();
      out.tabRestoreOverlay = restored?.overlayViewer === restored?.viewer &&
        !!restored?.overlayPrimitives?.[key];
      view.setInfoLayer(key, false);
      return out;
    }""")
    pause(page)
    assert result["newViewer"] and result["oldDestroyed"]
    assert result["viewerKeyed"] and result["freshPrimitive"] and result["inNewScene"]
    assert result["alpha"] > 0, result
    assert result["removed"], result
    for key in (
        "replacementDestroyed", "replacementLive", "replacementOverlay",
        "tabSwitchDestroyed", "emptyTab", "tabRestoreLive", "tabRestoreOverlay",
    ):
        assert result[key], (key, result)
