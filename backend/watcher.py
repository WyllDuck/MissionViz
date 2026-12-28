"""Watch the active .bag file for on-disk changes (e.g. a Jupyter notebook
recomputing the recording) and notify connected browsers over SSE.

A daemon thread polls the file (md5 + mtime + size) every `interval` seconds;
on change it re-opens the bag, swaps the active recording, computes a diff
(which topics and time ranges changed) and broadcasts it to all clients of
`GET /api/watch`. No extra dependencies — polling works everywhere, including
inside the container.
"""

import asyncio
import hashlib
import json
import threading
import time
from pathlib import Path


def file_fingerprint(path: Path) -> tuple:
    """(md5, size, mtime_ns) of a file — cheap change detector."""
    data = path.read_bytes()
    st = path.stat()
    return (hashlib.md5(data).hexdigest(), st.st_size, st.st_mtime_ns)


def format_sse(event: str, payload: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(payload)}\n\n"


class BagWatcher:
    def __init__(self, get_path, on_reload, interval: float = 2.0):
        self.get_path = get_path            # callable -> Path of the active bag
        self.on_reload = on_reload          # callable -> diff dict (may raise)
        self.interval = interval
        self._stop = threading.Event()
        self._thread = None
        self._last_fp = None
        self._lock = threading.Lock()
        self._clients = set()              # asyncio.Queue per SSE client
        self._loop = None                  # event loop of the first SSE client
        self.last_event = None             # last broadcast diff (for tests)

    # ---------------- client registry (called from the event loop) ----------------

    def add_client(self, queue: asyncio.Queue, loop) -> None:
        with self._lock:
            self._clients.add(queue)
            self._loop = loop

    def remove_client(self, queue) -> None:
        with self._lock:
            self._clients.discard(queue)

    def broadcast(self, payload: dict) -> None:
        """Send a `bag` SSE event to every connected client (thread-safe)."""
        with self._lock:
            clients = list(self._clients)
            loop = self._loop
        self.last_event = payload
        if loop is None:
            return
        for q in clients:
            asyncio.run_coroutine_threadsafe(q.put(payload), loop)

    # ---------------- polling ----------------

    def start(self) -> None:
        if self._thread is not None:
            return
        self.reset_baseline()
        self._thread = threading.Thread(target=self._run, name="bag-watcher", daemon=True)
        self._thread.start()

    def reset_baseline(self) -> None:
        """Forget the current file state (after an upload swap)."""
        self._last_fp = self._fingerprint()

    def stop(self) -> None:
        self._stop.set()

    def _fingerprint(self):
        try:
            return file_fingerprint(self.get_path())
        except OSError:
            return None

    def check_once(self) -> dict | None:
        """Poll once; on change call on_reload and broadcast the diff. Returns the diff or None."""
        fp = self._fingerprint()
        if fp is None or fp == self._last_fp:
            return None
        self._last_fp = fp
        try:
            diff = self.on_reload()
        except Exception as exc:  # e.g. file mid-write by the notebook: retry next tick
            self.broadcast({"type": "error", "error": f"reload failed: {exc}"})
            return None
        diff = dict(diff or {})
        diff["type"] = "bag"
        self.broadcast(diff)
        return diff

    def _run(self) -> None:
        while not self._stop.wait(self.interval):
            try:
                self.check_once()
            except Exception:
                pass  # never kill the watcher thread
