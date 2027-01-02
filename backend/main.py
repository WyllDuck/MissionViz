"""MissionViz server.

Serves one ROS1 .bag recording (schema 3.0-bag, object-based — see
missionviz_msgs/ and the shared reader missionviz/reader.py, BagReader):
  GET  /api/recording              typed catalog (JSON, no series): flat topic
                                   list + objects + connections + parse_errors
  GET  /api/meta                   recording summary
  GET  /api/topics/<path>?t0&t1&max_points   windowed series, binary column envelope
                                   (user topics and generated /mviz/tf/<id> main-TF topics)
  GET  /api/topic-text/<path>     full undecimated ROS message text for a topic
  GET  /api/topic-message/<path>?t=<s>       one complete ROS message at time t
  GET  /api/recording/bag          download the current .bag
  POST /api/recording?filename=x.bag          upload a .bag (raw body), swaps the active recording
  POST /api/reload                 re-read the active .bag from disk; returns a diff
  GET  /api/watch                  SSE stream; pushes a `bag` event with the diff when the
                                   .bag file changes on disk (notebook recompute workflow)
  GET  / + /static/*               webapp

The bag is loaded once at startup into a BagReader instance (path from
MVIZ_BAG, default generator/cases/launch/invented-ascent-multipart.bag —
regenerate with `git submodule update --init generator && python
generator/cases/launch/make_bag.py`); that instance is what the backend
serves the frontend from. Series are read lazily per window through the
instance and cached (backend/cache.py); the browser receives compact binary
columns, not JSON arrays. The webapp itself lives in frontend/.
"""

import asyncio
import json
import math
import os
import sys
import tempfile
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent
_ROOT = BASE_DIR.parent
# missionviz_msgs lives in the MissionViz-Generator submodule (generator/).
for _p in (str(_ROOT), str(_ROOT / "generator")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from missionviz.reader import BagReader  # noqa: E402  (the reader.py system, generator submodule)
from backend.cache import LRU  # noqa: E402
from backend.encode import encode_window, wire_version_for  # noqa: E402
from backend.watcher import BagWatcher, format_sse  # noqa: E402

STATIC_DIR = _ROOT / "frontend"
DEFAULT_BAG = _ROOT / "generator" / "cases" / "launch" / "invented-ascent-multipart.bag"
DEFAULT_MAX_POINTS = 2000  # per-topic series cap served to the browser (LOD)


def load_bag(path) -> BagReader:
    path = Path(path)
    if not path.exists():
        raise RuntimeError(f"recording bag not found: {path} (run `git submodule update --init generator && python generator/cases/launch/make_bag.py`)")
    return BagReader(path)


RECORDING = load_bag(os.environ.get("MVIZ_BAG", DEFAULT_BAG))
CACHE = LRU(capacity=64)

app = FastAPI(title="MissionViz", version="3.0.0")


@app.middleware("http")
async def revalidate_static(request, call_next):
    """Static ES modules must revalidate on every load: browsers otherwise
    cache them heuristically and keep running stale JS after an image rebuild.
    no-cache still answers 304 via ETag when nothing changed."""
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response


def reload_recording() -> dict:
    """Re-open the active bag from disk, swap it in, clear caches, return the
    diff against the previous revision (which topics / time ranges changed)."""
    global RECORDING
    old = RECORDING
    new = load_bag(old.path)
    diff = old.diff(new)
    RECORDING = new
    CACHE.clear()
    return diff


def _watcher_reload() -> dict:
    try:
        return reload_recording()
    except Exception:
        raise  # watcher turns this into an SSE error event


WATCHER = BagWatcher(get_path=lambda: RECORDING.path, on_reload=_watcher_reload)
if os.environ.get("MVIZ_WATCH", "1") != "0":
    WATCHER.start()


@app.get("/api/recording")
def get_recording() -> dict:
    """The typed catalog: flat topics, objects (+ connections), events, segments, parse_errors."""
    return RECORDING.catalog


@app.get("/api/meta")
def get_meta() -> dict:
    return RECORDING.meta()


@app.get("/api/topic-text/{path:path}")
def get_topic_text(path: str) -> dict:
    """Full, undecimated rostopic-echo-like text for every message on a topic."""
    topic = "/" + path
    try:
        return RECORDING.read_topic_text(topic)
    except KeyError:
        raise HTTPException(404, f"unknown topic: {topic}")


@app.get("/api/topic-message/{path:path}")
def get_topic_message(path: str, t: float) -> dict:
    """One complete ROS message at bag time ``t`` (seconds from epoch)."""
    if not math.isfinite(t):
        raise HTTPException(400, "t must be a finite number of seconds")
    topic = "/" + path
    try:
        return RECORDING.read_topic_message(topic, t)
    except KeyError as exc:
        raise HTTPException(404, str(exc.args[0]) if exc.args else f"message not found: {topic}")


@app.get("/api/topics/{path:path}")
def get_topic(request: Request, path: str, t0: float = 0.0, t1: float | None = None, max_points: int = DEFAULT_MAX_POINTS):
    """Windowed series for one topic as a binary column envelope (see backend/encode.py)."""
    topic = "/" + path
    t1 = RECORDING.duration_s if t1 is None else min(t1, RECORDING.duration_s)
    t0 = max(0.0, t0)
    key = (topic, round(t0, 6), round(t1, 6), max_points)
    win = CACHE.get(key)
    if win is None:
        try:
            win = RECORDING.read_window(topic, t0, t1, max_points)
        except KeyError as exc:
            raise HTTPException(404, str(exc.args[0]) if exc.args else f"unknown topic: {topic}")
        CACHE.put(key, win)
    # Complex responses include topic/type/wire version so an immutable response
    # cannot be reused by an incompatible decoder. Simple-type ETags are unchanged.
    wire_version = wire_version_for(win["ros_type"])
    etag_key = (f"v{wire_version}-{win['ros_type']}-{topic}-{t0}-{t1}-{max_points}"
                if wire_version >= 2 else f"{t0}-{t1}-{max_points}")
    etag = RECORDING.etag(etag_key)
    # recordings are immutable: honor If-None-Match with a 304
    if request.headers.get("if-none-match", "").strip('"') == etag.strip('"'):
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "public, max-age=31536000, immutable"})
    body, ctype = encode_window(topic, win["ros_type"], win["columns"])
    return Response(
        content=body,
        media_type=ctype,
        headers={
            "ETag": etag,
            "Cache-Control": "public, max-age=31536000, immutable",  # recordings are immutable
        },
    )


@app.get("/api/recording/bag")
def get_bag_file():
    return FileResponse(RECORDING.path, media_type="application/octet-stream",
                        filename=RECORDING.path.name)


@app.post("/api/recording")
async def upload_recording(request: Request, filename: str = "upload.bag") -> dict:
    """Replace the active recording with an uploaded ROS1 .bag (raw body; File > Open)."""
    global RECORDING
    data = await request.body()
    if not data.startswith(b"#ROSBAG"):
        raise HTTPException(400, "body must be a ROS1 .bag file (starts with #ROSBAG)")
    if not filename.lower().endswith(".bag"):
        raise HTTPException(400, "filename must end with .bag")
    tmp = Path(tempfile.mkdtemp(prefix="mviz-upload-")) / Path(filename).name
    tmp.write_bytes(data)
    try:
        rec = BagReader(tmp)
    except Exception as exc:
        tmp.unlink(missing_ok=True)
        raise HTTPException(400, f"not a valid MissionViz bag: {exc}")
    RECORDING = rec
    CACHE.clear()
    WATCHER.reset_baseline()
    return rec.meta()


@app.post("/api/reload")
def reload() -> dict:
    """Force re-read of the active .bag from disk (the toolbar ⟳ button)."""
    return reload_recording()


@app.get("/api/watch")
async def watch():
    """SSE stream: pushes `event: bag` with the change diff when the .bag file
    changes on disk (auto-refresh workflow)."""
    queue: asyncio.Queue = asyncio.Queue()
    WATCHER.add_client(queue, asyncio.get_running_loop())

    async def events():
        try:
            while True:
                payload = await queue.get()
                yield format_sse("bag", payload)
        finally:
            WATCHER.remove_client(queue)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
