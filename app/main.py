"""MissionViz MVP server.

Serves one multipart rocket recording (data/recording.json: parts, topics,
events, segments) as JSON plus the webapp. A new recording can be uploaded at
runtime with POST /api/recording (in-memory only; the file on disk is never
modified). Localhost-only by default; no tokens, no terrain, no imagery.
"""

import json
from pathlib import Path

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_FILE = BASE_DIR.parent / "data" / "recording.json"

MAX_POINTS = 2000  # default per-topic series cap served to the browser (LOD, v0)


def decimate_series(series: dict, max_points: int = MAX_POINTS) -> dict:
    n = len(series["t"])
    if n <= max_points:
        return series
    idx = np.linspace(0, n - 1, max_points).astype(int)
    return {k: [v[i] for i in idx] for k, v in series.items()}


def prepare(rec: dict) -> dict:
    """Validate + decimate a recording dict.

    Topics may declare their own "max_points" (e.g. a satellite trajectory with a
    fine time step). Topics may also be sparse ("interp": "step" — a sample only
    when the value changes) or constant ("const": true); the browser renders
    those as step plots / zebra rows.
    """
    if not isinstance(rec.get("parts"), list) or not rec["parts"]:
        raise HTTPException(400, "recording must have a non-empty 'parts' list")
    for part in rec["parts"]:
        for topic in part.get("topics", []):
            s = topic.get("series")
            if not isinstance(s, dict) or "t" not in s:
                raise HTTPException(400, f"topic {part.get('id')}/{topic.get('name')} has no series.t")
            topic["series"] = decimate_series(s, int(topic.get("max_points", MAX_POINTS)))
    return rec


def load_recording(path: Path = DATA_FILE) -> dict:
    return prepare(json.loads(path.read_text()))


RECORDING = load_recording()

app = FastAPI(title="MissionViz MVP", version="0.3.0")


@app.get("/api/recording")
def get_recording() -> dict:
    """The whole recording: parts > topics (decimated series), events, segments."""
    return RECORDING


@app.post("/api/recording")
async def upload_recording(request: Request) -> dict:
    """Replace the in-memory recording with an uploaded one (File > Open)."""
    global RECORDING
    try:
        data = await request.json()
    except Exception:
        raise HTTPException(400, "body must be JSON")
    RECORDING = prepare(data)
    return {"ok": True, "name": RECORDING.get("name"), "n_parts": len(RECORDING["parts"])}


@app.get("/api/meta")
def get_meta() -> dict:
    return {
        "name": RECORDING["name"],
        "duration_s": RECORDING["duration_s"],
        "n_parts": len(RECORDING["parts"]),
        "n_topics": sum(len(p["topics"]) for p in RECORDING["parts"]),
        "n_events": len(RECORDING["events"]),
    }


@app.get("/", include_in_schema=False)
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
