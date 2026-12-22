#!/usr/bin/env python3
"""Recompute the documentation screenshots in docs/images/ from the real webapp.

One command regenerates every figure referenced by docs/user-guide.md section 9:

    pip install -r scripts/requirements-docimages.txt   # pinned Playwright
    python -m playwright install chromium               # once per machine
    python scripts/make_doc_images.py

What it does:
  1. starts the FastAPI server on the committed demo recording,
  2. opens the webapp in headless Chromium (Playwright) with all external
     requests blocked (map tiles, terrain, Overpass) except the pinned CDN
     fallbacks for Cesium/Chart.js/Leaflet, so captures are deterministic,
  3. drives the app through the exact UI states defined in
     app/static/js/docshots.js (window.MV.docShots.setup) — fixed playback
     time, fixed pane layouts, light theme, bare ellipsoid,
  4. writes one PNG per figure into docs/images/.

CI runs this on every push to master/main (.github/workflows/doc-images.yml)
and auto-commits changed images back with '[skip ci]', so the docs images
always match the code. Local runs may differ by a few pixels from CI runs
(system fonts); the CI-computed images are the reference.

Options:
    --shots overview,plot2d   regenerate only some figures (default: all)
    --port 8737               server port (default 8737)
    --out docs/images         output directory (default: docs/images)
    --allow-fallback          don't fail when WebGL/Cesium is unavailable
    --headed                  show the browser while developing shots
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# figure name -> (viewport width, height, how to capture)
# capture: "page" = whole viewport, "pane:<type>" = the pane element of that
# type, "selector:<css>" = that element.
SHOTS = {
    "overview": (1280, 640, "page"),
    "plot2d": (1600, 1000, "pane:plot"),
    "timeline": (1600, 1000, "selector:#timeline"),
    "plot3d": (1600, 1000, "pane:plot3d"),
}

# Output names are the stable paths referenced by docs/user-guide.md; the
# setup names above intentionally stay short and match docshots.js.
FILENAMES = {
    "overview": "ui-overview.png",
    "plot2d": "ui-plot2d-pane.png",
    "timeline": "ui-timeline.png",
    "plot3d": "ui-plot3d-pane.png",
}

# External hosts the app may still contact: the pinned CDN fallbacks in
# index.html (cesium@1.148.1 / chart.js@4.6.3 / leaflet@1.9.4) for dev
# checkouts without the vendored app/static/{cesium,chartjs,leaflet}.
# Everything else (OSM tiles, Esri imagery/terrain, Overpass) is blocked.
CDN_HOSTS = ("cdn.jsdelivr.net", "unpkg.com")

SETTLE_MS = 1500  # extra render time after each setup before the capture


def log(msg: str) -> None:
    print(f"[doc-images] {msg}", flush=True)


def start_server(port: int) -> subprocess.Popen:
    log(f"starting server on 127.0.0.1:{port} (demo recording)")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
         "--port", str(port), "--log-level", "warning"],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.time() + 60
    url = f"http://127.0.0.1:{port}/api/meta"
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"server exited early with code {proc.returncode}")
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    return proc
        except Exception:
            time.sleep(0.5)
    proc.kill()
    raise RuntimeError("server did not become ready within 60 s")


def make_context(browser, port: int, width: int, height: int, headed: bool):
    ctx = browser.new_context(
        viewport={"width": width, "height": height},
        device_scale_factor=1,
        locale="en-US",
        timezone_id="UTC",
        color_scheme="light",
        reduced_motion="reduce",
    )

    def route_handler(route):
        url = route.request.url
        if url.startswith(f"http://127.0.0.1:{port}") or any(h in url for h in CDN_HOSTS):
            route.continue_()
        else:
            route.abort()

    ctx.route("**/*", route_handler)
    return ctx


def shoot(browser, port: int, name: str, out_dir: Path, allow_fallback: bool, headed: bool) -> Path:
    width, height, how = SHOTS[name]
    out = out_dir / FILENAMES[name]
    ctx = make_context(browser, port, width, height, headed)
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
        page.wait_for_function("() => window.state && window.state.started === true", timeout=120_000)
        # run the deterministic setup for this figure (async in the page)
        page.evaluate(f"window.MV.docShots.setup({json.dumps(name)})")
        # Captures show the real Cesium globe — fail loudly instead of
        # silently shooting the Leaflet/canvas fallback.
        if not allow_fallback:
            page.wait_for_function(
                "() => window.state.panes.some(p => p.type === 'globe' && p.viewer)",
                timeout=30_000,
            )
        page.wait_for_timeout(SETTLE_MS)
        if how == "page":
            page.screenshot(path=str(out))
        elif how.startswith("pane:"):
            ptype = how.split(":", 1)[1]
            handle = page.evaluate_handle(
                f"() => window.state.panes.find(p => p.type === {json.dumps(ptype)}).el"
            )
            el = handle.as_element()
            if el is None:
                raise RuntimeError(f"no pane of type {ptype!r} found for shot {name!r}")
            el.screenshot(path=str(out))
        else:
            page.locator(how.split(":", 1)[1]).screenshot(path=str(out))
    except Exception as exc:
        if errors:
            log(f"page errors during {name}:")
            for e in errors[-10:]:
                log(f"  {e}")
        raise RuntimeError(f"shot {name!r} failed: {exc}") from exc
    finally:
        ctx.close()
    try:
        shown = out.relative_to(ROOT)
    except ValueError:
        shown = out
    log(f"wrote {shown} ({out.stat().st_size} bytes)")
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--shots", default=",".join(SHOTS), help="comma-separated figure names")
    ap.add_argument("--port", type=int, default=8737)
    ap.add_argument("--out", default=str(ROOT / "docs" / "images"))
    ap.add_argument("--allow-fallback", action="store_true")
    ap.add_argument("--headed", action="store_true")
    args = ap.parse_args()

    names = [n.strip() for n in args.shots.split(",") if n.strip()]
    unknown = [n for n in names if n not in SHOTS]
    if unknown:
        ap.error(f"unknown shots: {unknown} (have: {', '.join(SHOTS)})")
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Playwright is not installed. Run:\n"
              "  pip install -r scripts/requirements-docimages.txt\n"
              "  python -m playwright install chromium", file=sys.stderr)
        return 2

    server = start_server(args.port)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                headless=not args.headed,
                # software WebGL so the real Cesium globe renders without a GPU
                # (required on headless CI runners; harmless with a GPU)
                args=["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--hide-scrollbars"],
            )
            try:
                for name in names:
                    shoot(browser, args.port, name, out_dir, args.allow_fallback, args.headed)
            finally:
                browser.close()
    finally:
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
    log("done")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
