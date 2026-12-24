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
from rosbags.typesys.base import Nodetype

_ROOT = Path(__file__).resolve().parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from missionviz_msgs.bagio import (  # noqa: E402
    KIND_FOR_ROS_TYPE, META_TOPIC, EVENTS_TOPIC, epoch_to_ns,
)
from missionviz_msgs.types import get_typestore  # noqa: E402
from missionviz_msgs.matrix import MATRIX_ROS_TYPE, matrix_from_message  # noqa: E402
from rosbags.serde import SerdeError  # noqa: E402

# Lazily built typestore with the pre-location Event definition, used to read
# bags written before Event gained position_kind/ephemeris/relative (rosbags
# raises SerdeError on the ROS1 size mismatch otherwise).
_LEGACY_TS = None


def _legacy_typestore():
    global _LEGACY_TS
    if _LEGACY_TS is None:
        _LEGACY_TS = get_typestore(event_v1=True)
    return _LEGACY_TS

# Column layout per ROS1 message type (rosbags normalizes names to pkg/msg/Type,
# so we denormalize to the ROS1 spelling used here).  New complex types keep
# string metadata separate from the numeric columns used by the binary codec.
EPHEMERIS_ROS_TYPE = "missionviz_msgs/EphemerisSample"
RELATIVE_STATE_ROS_TYPE = "missionviz_msgs/RelativeState"
TRAJECTORY_ROS_TYPES = frozenset((EPHEMERIS_ROS_TYPE, RELATIVE_STATE_ROS_TYPE))

NUMERIC_COLUMNS = {
    "sensor_msgs/NavSatFix": ("t", "lat", "lon", "alt"),
    "geometry_msgs/QuaternionStamped": ("t", "w", "x", "y", "z"),  # w-first on the wire
    "std_msgs/Float64": ("t", "v"),
    "std_msgs/String": ("t", "v"),  # legacy String windows are plain JSON
    MATRIX_ROS_TYPE: ("t", "v", "row_labels", "column_labels"),  # ragged JSON columns
    EPHEMERIS_ROS_TYPE: (
        "t", "x", "y", "z", "vx", "vy", "vz", "ax", "ay", "az", "frame", "time_system",
    ),
    RELATIVE_STATE_ROS_TYPE: (
        "t", "px", "py", "pz", "vx", "vy", "vz", "qw", "qx", "qy", "qz", "wx", "wy", "wz",
        *(f"cov{i}" for i in range(36)), "frame_type",
    ),
}
STRING_COLUMNS = {
    MATRIX_ROS_TYPE: ("v", "row_labels", "column_labels"),
    EPHEMERIS_ROS_TYPE: ("frame_id", "center_body", "propagator", "object_id"),
    RELATIVE_STATE_ROS_TYPE: ("frame_id", "reference_id", "target_id"),
}
COLUMNS = {
    ros_type: names + STRING_COLUMNS.get(ros_type, ())
    for ros_type, names in NUMERIC_COLUMNS.items()
}

MODEL_FIELDS = ("kind", "body_length", "body_radius", "nose_length", "width", "depth",
                "height", "panel_span", "deck_height", "antenna", "engines", "fins", "legs")

# Event.position_kind values (see missionviz_msgs/msg/Event.msg)
POSITION_EPHEMERIS = 1
POSITION_RELATIVE = 2


def _event_position(m) -> dict | None:
    """Catalog `position` dict for an Event message, or None when unlocated."""
    kind = int(getattr(m, "position_kind", 0) or 0)
    if kind == POSITION_EPHEMERIS:
        e = m.ephemeris
        return {
            "type": "ephemeris",
            "position": [float(e.position.x), float(e.position.y), float(e.position.z)],
            "frame": int(e.frame), "time_system": int(e.time_system),
            "center_body": e.center_body, "frame_id": e.header.frame_id,
        }
    if kind == POSITION_RELATIVE:
        r = m.relative
        q = r.orientation
        return {
            "type": "relative",
            "reference_id": r.reference_id, "target_id": r.target_id,
            "frame_type": int(r.frame_type),
            "position": [float(v) for v in r.position],
            "orientation": [float(q.w), float(q.x), float(q.y), float(q.z)],
        }
    return None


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
                try:
                    m = self.ts.deserialize_ros1(raw, conn.msgtype)
                except SerdeError:
                    # v1 bag: Event without the optional location fields.
                    m = _legacy_typestore().deserialize_ros1(raw, conn.msgtype)
                ev = {"t": float(m.t), "name": m.name, "kind": m.kind}
                if m.payload_json:
                    ev["payload"] = json.loads(m.payload_json)
                pos = _event_position(m)
                if pos is not None:
                    ev["position"] = pos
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
        has_trajectory = any(ti.ros_type in TRAJECTORY_ROS_TYPES for ti in meta.topics)
        has_trajectory = has_trajectory or any(
            denormalize_msgtype(conn.msgtype) in TRAJECTORY_ROS_TYPES
            for conn in self.connections.values()
        )
        return {
            "schema_version": "2.0-bag" if has_trajectory else "1.0-bag",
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
            if ((a["t_start"], a["t_end"], co) != (b["t_start"], b["t_end"], cn)
                    or a["ros_type"] != b["ros_type"] or a["type"] != b["type"]):
                change = {"topic": path, "t0": [a["t_start"], b["t_start"]],
                          "t1": [a["t_end"], b["t_end"]], "count": [co, cn]}
                if a["ros_type"] != b["ros_type"] or a["type"] != b["type"]:
                    change["ros_type"] = [a["ros_type"], b["ros_type"]]
                    change["kind"] = [a["type"], b["type"]]
                changed.append(change)
        return {
            "changed": bool(set(old_t) != set(new_t) or changed or self.duration_s != other.duration_s
                            or self.catalog["schema_version"] != other.catalog["schema_version"]),
            "added_topics": sorted(set(new_t) - set(old_t)),
            "removed_topics": sorted(set(old_t) - set(new_t)),
            "changed_topics": changed,
            "duration_s": [self.duration_s, other.duration_s],
            "schema_version": [self.catalog["schema_version"], other.catalog["schema_version"]],
            "n_events": [len(self.events), len(other.events)],
            "bag": other.path.name,
            "bag_md5": other._bag_md5,
        }

    # ---------------- windowed series (rostopic echo) ----------------

    def read_window(self, topic: str, t0: float, t1: float, max_points: int) -> dict:
        """Read one topic in [t0, t1] (s since epoch), decimated to max_points.

        Returns {"ros_type", "count", "columns": {name: np.ndarray | list}}.
        Numeric columns are ndarrays; new-type string columns are lists.  The
        same stride indices are applied to both. Raises KeyError for unknown
        topics.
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
                elif ros_type == EPHEMERIS_ROS_TYPE:
                    cols["t"].append(t)
                    for name, value in zip(("x", "y", "z"), (m.position.x, m.position.y, m.position.z)):
                        cols[name].append(value)
                    for name, value in zip(("vx", "vy", "vz"), (m.velocity.x, m.velocity.y, m.velocity.z)):
                        cols[name].append(value)
                    for name, value in zip(("ax", "ay", "az"), (m.acceleration.x, m.acceleration.y, m.acceleration.z)):
                        cols[name].append(value)
                    cols["frame"].append(m.frame)
                    cols["time_system"].append(m.time_system)
                    cols["frame_id"].append(m.header.frame_id)
                    cols["center_body"].append(m.center_body)
                    cols["propagator"].append(m.propagator)
                    cols["object_id"].append(m.object_id)
                elif ros_type == RELATIVE_STATE_ROS_TYPE:
                    cols["t"].append(t)
                    for name, value in zip(("px", "py", "pz"), m.position):
                        cols[name].append(value)
                    for name, value in zip(("vx", "vy", "vz"), m.velocity):
                        cols[name].append(value)
                    q = m.orientation  # ROS order (x,y,z,w) -> wire order (w,x,y,z)
                    for name, value in zip(("qw", "qx", "qy", "qz"), (q.w, q.x, q.y, q.z)):
                        cols[name].append(value)
                    for name, value in zip(("wx", "wy", "wz"), m.angular_velocity):
                        cols[name].append(value)
                    for i, value in enumerate(m.covariance):
                        cols[f"cov{i}"].append(value)
                    cols["frame_type"].append(m.frame_type)
                    cols["frame_id"].append(m.header.frame_id)
                    cols["reference_id"].append(m.reference_id)
                    cols["target_id"].append(m.target_id)
                elif ros_type == MATRIX_ROS_TYPE:
                    values, row_labels, column_labels = matrix_from_message(m)
                    cols["t"].append(t)
                    cols["v"].append(values)
                    cols["row_labels"].append(row_labels)
                    cols["column_labels"].append(column_labels)
                else:  # std_msgs/String
                    cols["t"].append(t)
                    cols["v"].append(m.data)
        n = len(cols["t"])
        idx = np.arange(n)
        if max_points and n > max_points:
            idx = np.linspace(0, n - 1, max_points).astype(int)
        out = {}
        string_names = STRING_COLUMNS.get(ros_type, ())
        for k, v in cols.items():
            if ros_type == "std_msgs/String" or k in string_names:
                out[k] = [v[i] for i in idx]
            else:
                out[k] = np.asarray(v, dtype=float)[idx]
        return {"ros_type": ros_type, "count": n, "columns": out}

    # ---------------- full ROS message text (raw inspectors) ----------------

    @staticmethod
    def _format_base(value, base_type: str) -> str:
        if isinstance(value, np.generic):
            value = value.item()
        if base_type == "string":
            return json.dumps(str(value), ensure_ascii=False)
        if base_type == "bool":
            return "true" if bool(value) else "false"
        if base_type in ("float32", "float64"):
            return repr(float(value))
        if base_type in ("byte", "char"):
            return str(int(value))
        return str(value)

    def _message_lines(self, message, msgtype: str, indent: int = 0) -> list[str]:
        """Return deterministic rostopic-echo-like YAML text for one message."""
        lines = []
        for name, spec in self.ts.fielddefs[msgtype][1]:
            nodetype, arg = spec
            value = getattr(message, name)
            prefix = " " * indent + f"{name}:"
            if nodetype == Nodetype.NAME:
                lines.append(prefix)
                lines.extend(self._message_lines(value, arg, indent + 2))
                continue
            if nodetype in (Nodetype.ARRAY, Nodetype.SEQUENCE):
                (subtype, subarg), _count = arg
                values = list(value)
                if subtype == Nodetype.BASE:
                    rendered = ", ".join(self._format_base(v, subarg[0]) for v in values)
                    lines.append(f"{prefix} [{rendered}]")
                elif not values:
                    lines.append(f"{prefix} []")
                else:
                    lines.append(prefix)
                    for item in values:
                        lines.append(" " * (indent + 2) + "-")
                        lines.extend(self._message_lines(item, subarg, indent + 4))
                continue
            lines.append(f"{prefix} {self._format_base(value, arg[0])}")
        return lines

    def _sample_text(self, topic: str, ros_type: str, msgtype: str, t: float, ts_ns: int, message) -> str:
        header = [
            f"# topic: {topic}",
            f"# ros_type: {ros_type}",
            f"# t: {t:.9f} s",
            f"# bag_timestamp_ns: {ts_ns}",
        ]
        return "\n".join(header + self._message_lines(message, msgtype, 0))

    def _raw_messages(self, topic: str, t: float | None = None) -> tuple[str, str, list]:
        with self.lock:
            conn = self.connections.get(topic)
            if conn is None:
                raise KeyError(topic)
            msgtype = conn.msgtype
            ros_type = denormalize_msgtype(msgtype)
            if t is None:
                raw_messages = list(self.reader.messages(connections=[conn]))
            else:
                # A narrow index window avoids decoding an entire high-rate topic
                # for a single timeline dot. The final exact check is in seconds.
                start = self.epoch_ns + int((float(t) - 1e-6) * 1e9)
                stop = self.epoch_ns + int((float(t) + 1e-6) * 1e9) + 1
                raw_messages = list(self.reader.messages(connections=[conn], start=start, stop=stop))
        return ros_type, msgtype, raw_messages

    def read_topic_text(self, topic: str) -> dict:
        """Return every undecimated message on a topic as deterministic text."""
        ros_type, msgtype, raw_messages = self._raw_messages(topic)
        samples = []
        for _connection, ts_ns, raw in raw_messages:
            message = self.ts.deserialize_ros1(raw, msgtype)
            t = (ts_ns - self.epoch_ns) / 1e9
            samples.append(self._sample_text(topic, ros_type, msgtype, t, ts_ns, message))
        return {
            "topic": topic,
            "ros_type": ros_type,
            "count": len(samples),
            "text": "\n---\n".join(samples),
        }

    def read_topic_message(self, topic: str, t: float) -> dict:
        """Return the complete message whose bag timestamp matches ``t``."""
        requested = float(t)
        ros_type, msgtype, raw_messages = self._raw_messages(topic, requested)
        candidates = []
        for _connection, ts_ns, raw in raw_messages:
            actual = (ts_ns - self.epoch_ns) / 1e9
            if abs(actual - requested) <= 1.1e-6:
                candidates.append((abs(actual - requested), actual, ts_ns, raw))
        if not candidates:
            raise KeyError(f"no message on {topic} at T+{requested:.9f}s")
        _distance, actual, ts_ns, raw = min(candidates, key=lambda item: item[0])
        message = self.ts.deserialize_ros1(raw, msgtype)
        return {
            "topic": topic,
            "ros_type": ros_type,
            "t": actual,
            "text": self._sample_text(topic, ros_type, msgtype, actual, ts_ns, message),
        }

    def etag(self, key) -> str:
        return f"{self._bag_md5}-{key}"
