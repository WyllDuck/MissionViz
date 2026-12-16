"""Read a MissionViz ROS1 .bag (see missionviz_msgs) into:
  - a typed topic catalog (the `/api/recording` JSON shape, without series) —
    this is the `rostopic list` / `rostopic info` equivalent, read from the
    latched /mviz/meta connection and the bag's connection headers;
  - windowed, columnar series (`read_window`) — the `rostopic echo` equivalent,
    served with server-side decimation.

All heavy lifting (bag parsing, windowing, decimation, column packing) happens
here on the server; the browser only receives small binary column buffers.
"""

import hashlib
import json
import sys
import threading
from pathlib import Path

import numpy as np
from rosbags.rosbag1 import Reader
from rosbags.typesys.msg import denormalize_msgtype

_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from missionviz_msgs.bagio import (  # noqa: E402
    KIND_FOR_ROS_TYPE, META_TOPIC, EVENTS_TOPIC, epoch_to_ns,
)
from missionviz_msgs.types import get_typestore  # noqa: E402

# column layout per ROS1 message type (rosbags normalizes names to pkg/msg/Type,
# so we denormalize to the ROS1 spelling used here)
COLUMNS = {
    "sensor_msgs/NavSatFix": ("t", "lat", "lon", "alt"),
    "geometry_msgs/QuaternionStamped": ("t", "w", "x", "y", "z"),  # w-first on the wire
    "std_msgs/Float64": ("t", "v"),
    "std_msgs/String": ("t", "v"),
}

MODEL_FIELDS = ("kind", "body_length", "body_radius", "nose_length", "width", "depth",
                "height", "panel_span", "deck_height", "antenna", "engines", "fins", "legs")


class BagRecording:
    """One open .bag file = one recording."""

    def __init__(self, path):
        self.path = Path(path)
        self.ts = get_typestore()
        self.reader = Reader(self.path)
        self.reader.open()
        self.lock = threading.Lock()  # rosbags Reader is not thread-safe
        self.connections = {c.topic: c for c in self.reader.connections}
        meta_conn = self.connections.get(META_TOPIC)
        if meta_conn is None:
            self.close()
            raise ValueError(f"not a MissionViz bag (no {META_TOPIC}): {path}")
        with self.lock:
            raw = next(iter(self.reader.messages(connections=[meta_conn])))[2]
        self._meta = self.ts.deserialize_ros1(raw, meta_conn.msgtype)
        self.epoch_ns = epoch_to_ns(self._meta.epoch)
        self.duration_s = float(self._meta.duration_s)
        self._bag_md5 = hashlib.md5(self.path.read_bytes()).hexdigest()
        self.events = self._read_events()
        self.catalog = self._build_catalog()

    def close(self) -> None:
        try:
            self.reader.close()
        except Exception:
            pass

    # ---------------- catalog (rostopic list/info) ----------------

    def _read_events(self) -> list[dict]:
        conn = self.connections.get(EVENTS_TOPIC)
        out = []
        if conn:
            with self.lock:
                msgs = list(self.reader.messages(connections=[conn]))
            for _, _, raw in msgs:
                m = self.ts.deserialize_ros1(raw, conn.msgtype)
                ev = {"t": float(m.t), "name": m.name, "kind": m.kind}
                if m.payload_json:
                    ev["payload"] = json.loads(m.payload_json)
                out.append(ev)
        out.sort(key=lambda e: e["t"])
        return out

    def _build_catalog(self) -> dict:
        meta = self._meta
        parts = []
        for p in meta.parts:
            model = None
            if p.model.kind:
                model = {k: getattr(p.model, k) for k in MODEL_FIELDS}
            topics = []
            for ti in meta.topics:
                if ti.part_id != p.id:
                    continue
                kind = KIND_FOR_ROS_TYPE.get(ti.ros_type, "scalar")
                units = ti.units.split(",") if kind == "position_lla" and "," in ti.units else ti.units
                topics.append({
                    "name": ti.name, "path": ti.topic, "type": kind, "ros_type": ti.ros_type,
                    "units": units, "frame": ti.frame,
                    "t_start": float(ti.t_start), "t_end": float(ti.t_end),
                    "const": bool(ti.const), "interp": ti.interp,
                    "max_points": int(ti.max_points),
                })
            parts.append({
                "id": p.id, "label": p.label, "parent": p.parent or None,
                "born": float(p.born),
                "died": float(p.died) if p.died >= 0 else None,
                "model": model, "topics": topics,
            })
        return {
            "schema_version": "1.0-bag",
            "name": meta.name, "epoch": meta.epoch, "duration_s": self.duration_s,
            "events": self.events,
            "segments": [{"name": s.name, "t_start": float(s.t_start), "t_end": float(s.t_end)}
                         for s in meta.segments],
            "parts": parts,
        }

    def meta(self) -> dict:
        return {
            "name": self.catalog["name"],
            "epoch": self.catalog["epoch"],
            "duration_s": self.duration_s,
            "bag": self.path.name,
            "n_parts": len(self.catalog["parts"]),
            "n_topics": sum(len(p["topics"]) for p in self.catalog["parts"]),
            "n_events": len(self.events),
        }

    def topic_counts(self) -> dict:
        """Per-topic message counts from the bag index (no message parsing)."""
        with self.lock:
            return {topic: info.msgcount for topic, info in self.reader.topics.items()}

    def diff(self, other: "BagRecording") -> dict:
        """Diff against another BagRecording (typically the previous revision):
        which topics were added/removed and which topics' time ranges / message
        counts changed."""
        old_t = {t["path"]: t for p in self.catalog["parts"] for t in p["topics"]}
        new_t = {t["path"]: t for p in other.catalog["parts"] for t in p["topics"]}
        old_c = self.topic_counts()
        new_c = other.topic_counts()
        changed = []
        for path in sorted(set(old_t) & set(new_t)):
            a, b = old_t[path], new_t[path]
            co, cn = old_c.get(path, 0), new_c.get(path, 0)
            if (a["t_start"], a["t_end"], co) != (b["t_start"], b["t_end"], cn):
                changed.append({"topic": path, "t0": [a["t_start"], b["t_start"]],
                                "t1": [a["t_end"], b["t_end"]], "count": [co, cn]})
        return {
            "changed": bool(set(old_t) != set(new_t) or changed or self.duration_s != other.duration_s),
            "added_topics": sorted(set(new_t) - set(old_t)),
            "removed_topics": sorted(set(old_t) - set(new_t)),
            "changed_topics": changed,
            "duration_s": [self.duration_s, other.duration_s],
            "n_events": [len(self.events), len(other.events)],
            "bag": other.path.name,
            "bag_md5": other._bag_md5,
        }

    # ---------------- windowed series (rostopic echo) ----------------

    def read_window(self, topic: str, t0: float, t1: float, max_points: int) -> dict:
        """Read one topic in [t0, t1] (s since epoch), decimated to max_points.

        Returns {"ros_type", "count", "columns": {name: np.ndarray | list}}.
        Raises KeyError for unknown topics.
        """
        with self.lock:
            conn = self.connections.get(topic)
            if conn is None:
                raise KeyError(topic)
            ros_type = denormalize_msgtype(conn.msgtype)
            if ros_type not in COLUMNS:
                raise KeyError(f"unsupported message type {ros_type} on {topic}")
            start = self.epoch_ns + int(t0 * 1e9)
            stop = self.epoch_ns + int(t1 * 1e9) + 1
            names = COLUMNS[ros_type]
            cols = {n: [] for n in names}
            for _, ts_ns, raw in self.reader.messages(connections=[conn], start=start, stop=stop):
                m = self.ts.deserialize_ros1(raw, conn.msgtype)
                t = (ts_ns - self.epoch_ns) / 1e9
                if ros_type == "sensor_msgs/NavSatFix":
                    cols["t"].append(t)
                    cols["lat"].append(m.latitude)
                    cols["lon"].append(m.longitude)
                    cols["alt"].append(m.altitude)
                elif ros_type == "geometry_msgs/QuaternionStamped":
                    q = m.quaternion  # ROS order (x,y,z,w) -> wire order (w,x,y,z)
                    cols["t"].append(t)
                    cols["w"].append(q.w)
                    cols["x"].append(q.x)
                    cols["y"].append(q.y)
                    cols["z"].append(q.z)
                elif ros_type == "std_msgs/Float64":
                    cols["t"].append(t)
                    cols["v"].append(m.data)
                else:  # std_msgs/String
                    cols["t"].append(t)
                    cols["v"].append(m.data)
        n = len(cols["t"])
        idx = np.arange(n)
        if max_points and n > max_points:
            idx = np.linspace(0, n - 1, max_points).astype(int)
        out = {}
        for k, v in cols.items():
            if ros_type == "std_msgs/String":
                out[k] = [v[i] for i in idx]
            else:
                out[k] = np.asarray(v, dtype=float)[idx]
        return {"ros_type": ros_type, "count": n, "columns": out}

    def etag(self, key) -> str:
        return f"{self._bag_md5}-{key}"
