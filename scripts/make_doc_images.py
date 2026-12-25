#!/usr/bin/env python3
"""Recompute the documentation screenshots in docs/images/ from the real webapp.

One command regenerates every figure referenced by the documentation:

    pip install -r scripts/requirements-docimages.txt   # pinned Playwright
    python -m playwright install chromium               # once per machine
    python scripts/make_doc_images.py

Node 22/npm is needed once to vendor the pinned web libraries if they are absent.

What it does:
  1. vendors the exact Cesium/Chart.js/Leaflet versions from Dockerfile into the
     gitignored app/static directories when they are missing,
  2. starts the FastAPI server on the committed demo recording,
  3. opens the webapp in headless Chromium (Playwright) with **all** external
     requests blocked (CDN fallbacks, map tiles, terrain, Overpass),
  4. drives the app through the exact UI states defined in
     app/static/js/docshots.js (window.MV.docShots.setup) — fixed playback
     time, fixed pane layouts, fixed theme, bare ellipsoid,
  5. writes one PNG per shot into docs/images/.

The shot list is NOT hardcoded here: scripts/doc_images_manifest.json declares
every shot (setup name, output file, viewport, theme, capture target, globe
requirement, readiness selector, settle time). The four original user-guide
figures keep their stable names and filenames (validated below).

CI runs this on every push to master/main (.github/workflows/doc-images.yml)
and auto-commits changed images back with '[skip ci]', so the docs images
always match the code. Local runs may differ by a few pixels from CI runs
(system fonts and software-WebGL rasterization); the CI-computed images are the reference.

Options:
    --shots overview,plot2d   regenerate only some shots (default: all)
    --list                    print the manifest shot list and exit
    --port 8737               server port (default 8737)
    --out docs/images         output directory (default: docs/images)
    --manifest PATH           alternate manifest (default: scripts/doc_images_manifest.json)
    --allow-fallback          skip globe-required shots if WebGL/Cesium is unavailable
    --headed                  show the browser while developing shots
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MANIFEST = Path(__file__).resolve().parent / "doc_images_manifest.json"
DEMO_BAG = ROOT / "generator" / "cases" / "launch" / "invented-ascent-multipart.bag"

# The four original user-guide figures: stable setup names and output paths
# referenced by docs/user-guide.md. The manifest must keep these mappings;
# renaming them would break every existing documentation reference.
PRESERVED_SHOTS = {
    "overview": "ui-overview.png",
    "plot2d": "ui-plot2d-pane.png",
    "timeline": "ui-timeline.png",
    "plot3d": "ui-plot3d-pane.png",
}

# Exact runtime libraries from Dockerfile/index.html. The first doc-capture run
# vendors these into the gitignored app/static directories; subsequent runs and
# the actual browser captures need no external network access.
WEBLIB_VERSIONS = {"cesium": "1.148.1", "chart.js": "4.6.3", "leaflet": "1.9.4"}
WEBLIB_PACKAGES = tuple(f"{name}@{version}" for name, version in WEBLIB_VERSIONS.items())
WEBLIB_STAMP = ROOT / "app/static/.mviz-weblibs.json"
REQUIRED_WEBLIBS = (
    "app/static/cesium/Cesium.js",
    "app/static/cesium/Widgets/widgets.css",
    "app/static/cesium/Workers/createVectorTileClampedPolylines.js",
    "app/static/cesium/Assets/approximateTerrainHeights.json",
    "app/static/cesium/Assets/Textures/waterNormals.jpg",
    "app/static/chartjs/chart.umd.js",
    "app/static/leaflet/leaflet.js",
    "app/static/leaflet/leaflet.css",
    "app/static/leaflet/images/marker-icon.png",
)

DEFAULT_SETTLE_MS = 1500  # extra render time after each setup before the capture


def log(msg: str) -> None:
    print(f"[doc-images] {msg}", flush=True)


def weblibs_current() -> bool:
    """Accept only a complete install stamped with the exact pinned versions."""
    try:
        stamp = json.loads(WEBLIB_STAMP.read_text())
    except (OSError, ValueError):
        return False
    return stamp == {"versions": WEBLIB_VERSIONS} and all(
        (ROOT / name).is_file() for name in REQUIRED_WEBLIBS
    )


def replace_weblib_dirs(stage: Path) -> None:
    """Replace complete directories by rename, with rollback; never merge trees."""
    static = ROOT / "app/static"
    with tempfile.TemporaryDirectory(prefix=".mviz-weblibs-backup-", dir=static) as tmp:
        backups = Path(tmp)
        replaced: list[tuple[Path, Path]] = []
        try:
            for name in ("cesium", "chartjs", "leaflet"):
                target = static / name
                backup = backups / name
                if target.exists():
                    os.replace(target, backup)
                try:
                    os.replace(stage / name, target)
                except Exception:
                    if backup.exists():
                        os.replace(backup, target)
                    raise
                replaced.append((target, backup))
            stamp = stage / ".mviz-weblibs.json"
            stamp.write_text(json.dumps({"versions": WEBLIB_VERSIONS}, sort_keys=True))
            os.replace(stamp, WEBLIB_STAMP)  # stamp last: incomplete installs never validate
        except Exception:
            for target, backup in reversed(replaced):
                if target.exists():
                    shutil.rmtree(target)
                if backup.exists():
                    os.replace(backup, target)
            raise


def ensure_weblibs() -> None:
    """Vendor the pinned browser libraries once, as the Docker build does."""
    if weblibs_current():
        return
    npm = shutil.which("npm")
    if not npm:
        raise RuntimeError(
            "vendored web libraries are missing, incomplete, or a different version and npm "
            "was not found. Install Node 22/npm, or populate the pinned app/static weblibs."
        )
    log("installing pinned web libraries (version stamp or required assets missing)")
    static = ROOT / "app/static"
    with tempfile.TemporaryDirectory(prefix="mviz-doc-npm-") as npm_tmp, \
            tempfile.TemporaryDirectory(prefix=".mviz-weblibs-stage-", dir=static) as stage_tmp:
        subprocess.run(
            [npm, "install", "--no-audit", "--no-fund", "--package-lock=false",
             "--prefix", npm_tmp, *WEBLIB_PACKAGES],
            check=True,
        )
        modules = Path(npm_tmp) / "node_modules"
        stage = Path(stage_tmp)
        shutil.copytree(modules / "cesium/Build/Cesium", stage / "cesium")
        (stage / "chartjs").mkdir()
        shutil.copy2(modules / "chart.js/dist/chart.umd.js", stage / "chartjs/chart.umd.js")
        (stage / "leaflet").mkdir()
        shutil.copy2(modules / "leaflet/dist/leaflet.js", stage / "leaflet/leaflet.js")
        shutil.copy2(modules / "leaflet/dist/leaflet.css", stage / "leaflet/leaflet.css")
        shutil.copytree(modules / "leaflet/dist/images", stage / "leaflet/images")
        replace_weblib_dirs(stage)
    if not weblibs_current():
        raise RuntimeError("weblib installation failed version/asset verification")
    log("pinned web libraries verified; browser captures will block all external requests")


def load_manifest(path: Path) -> list[dict]:
    data = json.loads(path.read_text())
    shots = data.get("shots")
    if not isinstance(shots, list) or not shots:
        raise SystemExit(f"{path}: manifest needs a non-empty 'shots' list")
    names, files = set(), set()
    for shot in shots:
        for key in ("name", "file", "width", "height", "capture", "theme", "requiresGlobe"):
            if key not in shot:
                raise SystemExit(f"{path}: shot missing {key!r}: {shot}")
        name = shot["name"]
        capture = shot["capture"]
        if not isinstance(shot["width"], int) or shot["width"] <= 0:
            raise SystemExit(f"{path}: {name}: bad width {shot['width']!r}")
        if not isinstance(shot["height"], int) or shot["height"] <= 0:
            raise SystemExit(f"{path}: {name}: bad height {shot['height']!r}")
        if shot["theme"] not in ("light", "night"):
            raise SystemExit(f"{path}: {name}: theme must be 'light' or 'night'")
        if not isinstance(shot["requiresGlobe"], bool):
            raise SystemExit(f"{path}: {name}: requiresGlobe must be a boolean")
        if capture != "page" and not capture.startswith(("pane:", "selector:")):
            raise SystemExit(f"{path}: {name}: bad capture {capture!r}")
        if name in names:
            raise SystemExit(f"{path}: duplicate shot name {name!r}")
        if shot["file"] in files:
            raise SystemExit(f"{path}: duplicate file {shot['file']!r}")
        names.add(name)
        files.add(shot["file"])
    by_name = {s["name"]: s for s in shots}
    for name, filename in PRESERVED_SHOTS.items():
        if by_name.get(name, {}).get("file") != filename:
            raise SystemExit(
                f"{path}: preserved shot {name!r} must keep file {filename!r} "
                f"(docs reference it); found {by_name.get(name, {}).get('file')!r}"
            )
    return shots


def start_server(port: int) -> subprocess.Popen:
    log(f"starting server on 127.0.0.1:{port} (committed demo, watcher disabled)")
    env = os.environ.copy()
    env["MVIZ_BAG"] = str(DEMO_BAG)  # ignore a developer's alternate-bag setting
    env["MVIZ_WATCH"] = "0"         # the recording cannot change during captures
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
         "--port", str(port), "--log-level", "warning"],
        cwd=ROOT,
        env=env,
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
                meta = json.load(r)
                if r.status == 200:
                    if meta.get("bag") != DEMO_BAG.name:
                        proc.terminate()
                        proc.wait(timeout=10)
                        raise RuntimeError(f"capture server opened unexpected recording: {meta}")
                    return proc
        except RuntimeError:
            raise
        except Exception:
            time.sleep(0.5)
    proc.kill()
    raise RuntimeError("server did not become ready within 60 s")


def make_context(browser, port: int, shot: dict):
    ctx = browser.new_context(
        viewport={"width": shot["width"], "height": shot["height"]},
        device_scale_factor=1,
        locale="en-US",
        timezone_id="UTC",
        color_scheme="dark" if shot["theme"] == "night" else "light",
        reduced_motion="reduce",
    )

    def route_handler(route):
        url = route.request.url
        if url.startswith(f"http://127.0.0.1:{port}"):
            route.continue_()
        else:
            # Pinned JS/CSS/assets are vendored before launch. Block every
            # external request, including CDN fallbacks, tiles, terrain, Overpass.
            route.abort()

    ctx.route("**/*", route_handler)
    return ctx


def shoot(browser, port: int, shot: dict, out_dir: Path, allow_fallback: bool) -> Path | None:
    name = shot["name"]
    out = out_dir / shot["file"]
    ctx = make_context(browser, port, shot)
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    def raise_for_page_errors() -> None:
        if errors:
            raise RuntimeError("page errors: " + " | ".join(errors[-10:]))

    viewer_ready = (
        "() => window.state.panes.some(p => p.type === 'globe' && "
        "p.viewer && !p.viewer.isDestroyed())"
    )

    def require_viewer() -> bool:
        if not shot["requiresGlobe"] or page.evaluate(viewer_ready):
            return True
        if allow_fallback:
            return False
        page.wait_for_function(viewer_ready, timeout=30_000)
        return True

    try:
        page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
        page.wait_for_function("() => window.state && window.state.started === true", timeout=120_000)
        raise_for_page_errors()
        # Globe-dependent setups are skipped explicitly in fallback mode; this
        # avoids ready-selector waits for UI that can only exist with a viewer.
        if not require_viewer():
            log(f"skipped {name}: real Cesium viewer unavailable")
            return None
        # run the deterministic setup for this shot (async in the page; the
        # evaluate awaits it, so async setups are fully awaited before capture)
        page.evaluate(f"window.MV.docShots.setup({json.dumps(name)})")
        # A setup can rebuild panes, so check the real viewer again afterwards.
        if not require_viewer():
            log(f"skipped {name}: real Cesium viewer unavailable after setup")
            return None
        raise_for_page_errors()
        if shot.get("readySelector"):
            page.wait_for_selector(shot["readySelector"], timeout=30_000)
        page.wait_for_timeout(int(shot.get("settleMs", DEFAULT_SETTLE_MS)))
        # WebGL presentation is asynchronous and a fixed sleep is not sufficient
        # on a loaded CI runner: a capture can otherwise catch the globe before its
        # tracks/models are presented. Stop each continuous render loop and force
        # one final synchronous render after every setup/readiness wait (clocks paused).
        page.evaluate(
            """() => {
              for (const p of window.state.panes) {
                if (!p.viewer || p.viewer.isDestroyed()) continue;
                // Stop the continuous loop so no later frame can replace the
                // deterministic capture while Chromium takes the screenshot.
                p.viewer.useDefaultRenderLoop = false;
                p.viewer.cesiumWidget.resize();
                p.viewer.render();  // full Viewer render updates entities/data sources
              }
            }"""
        )
        raise_for_page_errors()
        capture = shot["capture"]
        if capture == "page":
            page.screenshot(path=str(out))
        elif capture.startswith("pane:"):
            ptype = capture.split(":", 1)[1]
            handle = page.evaluate_handle(
                "() => window.state.panes.find(p => p.type === %s)?.el || null" % json.dumps(ptype)
            )
            el = handle.as_element()
            if el is None:
                raise RuntimeError(f"no pane of type {ptype!r} found for shot {name!r}")
            el.screenshot(path=str(out))
        else:
            page.locator(capture.split(":", 1)[1]).screenshot(path=str(out))
        # A screenshot is not valid if the page reported an uncaught error while
        # it was being produced. Remove it so a failed run cannot leave a fresh,
        # broken PNG that looks successful in the output directory.
        if errors:
            out.unlink(missing_ok=True)
        raise_for_page_errors()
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
    ap.add_argument("--shots", default=None, help="comma-separated shot names (default: all)")
    ap.add_argument("--list", action="store_true", help="print the manifest shot list and exit")
    ap.add_argument("--port", type=int, default=8737)
    ap.add_argument("--out", default=str(ROOT / "docs" / "images"))
    ap.add_argument("--manifest", default=str(DEFAULT_MANIFEST))
    ap.add_argument("--allow-fallback", action="store_true")
    ap.add_argument("--headed", action="store_true")
    args = ap.parse_args()

    shots = load_manifest(Path(args.manifest))
    by_name = {s["name"]: s for s in shots}
    if args.list:
        for s in shots:
            print(f"{s['name']:22s} -> {s['file']:32s} {s['width']}x{s['height']} "
                  f"{s['capture']:24s} theme={s['theme']:5s} globe={s['requiresGlobe']}")
        return 0
    if args.shots:
        names = [n.strip() for n in args.shots.split(",") if n.strip()]
        unknown = [n for n in names if n not in by_name]
        if unknown:
            ap.error(f"unknown shots: {unknown} (have: {', '.join(by_name)})")
        shots = [by_name[n] for n in names]
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Playwright is not installed. Run:\n"
              "  pip install -r scripts/requirements-docimages.txt\n"
              "  python -m playwright install chromium", file=sys.stderr)
        return 2

    ensure_weblibs()
    server = start_server(args.port)
    try:
        captured = 0
        skipped = 0
        with sync_playwright() as p:
            # One browser reduces SwiftShader variation. Contexts isolate app
            # state; vendored local assets prevent per-browser CDN startup stalls.
            browser = p.chromium.launch(
                headless=not args.headed,
                # software WebGL so the real Cesium globe renders without a GPU
                # (required on headless CI runners; harmless with a GPU)
                args=["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--hide-scrollbars",
                      "--disable-lcd-text"],  # grayscale font AA: no intermittent RGB fringes
            )
            try:
                failures = []
                for shot in shots:
                    try:
                        result = shoot(browser, args.port, shot, out_dir, args.allow_fallback)
                        if result is None:
                            skipped += 1
                        else:
                            captured += 1
                    except Exception as exc:
                        failures.append(str(exc))
                        log(f"FAILED: {exc}")
                if failures:
                    log(f"{len(failures)} shot(s) failed")
                    return 1
            finally:
                browser.close()
    finally:
        server.terminate()
        try:
            server.wait(timeout=10)
        except subprocess.TimeoutExpired:
            server.kill()
    if skipped:
        log(f"done ({captured} captured, {skipped} skipped; skipped outputs were not regenerated)")
    else:
        log(f"done ({captured} shots)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
