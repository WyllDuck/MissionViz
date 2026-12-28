"""Read a MissionViz ROS1 .bag (schema 3.0-bag, see missionviz_msgs) into:
  - a typed topic catalog (the `/api/recording` JSON shape, without series) —
    this is the `rostopic list` / `rostopic info` equivalent, read from the
    latched /mviz/meta connection, the /mviz/objects snapshot stream, the
    per-object /mviz/objects/<id>/topics connection lists, and the bag's
    connection headers;
  - windowed, columnar series (`read_window`) — the `rostopic echo` equivalent,
    served with server-side decimation. Each positioned object's snapshot
    position is additionally served as a VIRTUAL topic at
    /mviz/objects/<id>/position (same column layout as a real ephemeris /
    relative_state topic).

Schema 3.0-bag is object-based: topics live under their own structure (flat
catalog, free-form paths, NOT under /mviz/), objects are defined by the
/mviz/objects time series (id, label, parent = object tree, state,
position as EphemerisSample/RelativeState, visualization_msgs/Marker
geometry), and object<->topic membership comes from the reserved per-object
/mviz/objects/<id>/topics subtopics (missionviz_msgs/TopicList). A topic path
may be connected to several objects.

Legacy part-based bags (schema 1.0/2.0) are REFUSED with a clear error
(clean break): the /mviz/meta connection md5 no longer matches.

User errors found in the bag are never corrected: each one is reported as a
plain-text line in catalog.parse_errors (shown in the UI Console tab) and the
offending information is ignored.

All heavy lifting (bag parsing, windowing, decimation, column packing) happens
here on the server; the browser only receives small binary column buffers.
"""

import hashlib
import json
import re
import sys
import threading
from pathlib import Path

import numpy as np
from rosbags.rosbag1 import Reader
from rosbags.typesys.msg import denormalize_msgtype
from rosbags.typesys.base import Nodetype

_ROOT = Path(__file__).resolve().parent.parent
# missionviz_msgs lives in the MissionViz-Generator submodule (generator/).
for _p in (str(_ROOT), str(_ROOT / "generator")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from missionviz_msgs.bagio import (  # noqa: E402
    KIND_FOR_ROS_TYPE, META_TOPIC, EVENTS_TOPIC, OBJECTS_TOPIC,
    connections_topic, position_topic, epoch_to_ns,
    MARKER_TYPE_NAMES, STATE_DEACTIVATED,
    POSITION_EPHEMERIS, POSITION_RELATIVE,
)
from missionviz_msgs.types import get_typestore  # noqa: E402
from missionviz_msgs.matrix import MATRIX_ROS_TYPE, matrix_from_message  # noqa: E402
from rosbags.serde import SerdeError  # noqa: E402

# Column layout per ROS1 message type (rosbags normalizes names to pkg/msg/Type,
# so we denormalize to the ROS1 spelling used here).  New complex types keep
# string metadata separate from the numeric columns used by the binary codec.
EPHEMERIS_ROS_TYPE = "missionviz_msgs/EphemerisSample"
RELATIVE_STATE_ROS_TYPE = "missionviz_msgs/RelativeState"
OBJECT_ROS_TYPE = "missionviz_msgs/Object"
TOPIC_LIST_ROS_TYPE = "missionviz_msgs/TopicList"
TRAJECTORY_ROS_TYPES = frozenset((EPHEMERIS_ROS_TYPE, RELATIVE_STATE_ROS_TYPE))

NUMERIC_COLUMNS = {
    "sensor_msgs/NavSatFix": ("t", "lat", "lon", "alt"),
    "geometry_msgs/QuaternionStamped": ("t", "w", "x", "y", "z"),  # w-first on the wire
    "std_msgs/Float64": ("t", "v"),
    "std_msgs/String": ("t", "v"),  # legacy String windows are plain JSON
    MATRIX_ROS_TYPE: ("t", "v", "row_labels", "column_labels"),  # ragged JSON columns
    EPHEMERIS_ROS_TYPE: (
        "t", "x", "y", "z", "vx", "vy", "vz", "ax", "ay", "az",
        "qw", "qx", "qy", "qz", "wx", "wy", "wz",
        *(f"cov{i}" for i in range(36)), "frame", "time_system",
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

# Event.position_kind values (see missionviz_msgs/msg/Event.msg)
POSITION_NONE = 0

# Marker types the globe renderer can draw (visualization_msgs/Marker.type)
SUPPORTED_MARKER_TYPES = frozenset((1, 2, 3, 10))  # CUBE, SPHERE, CYLINDER, MESH_RESOURCE

# Reserved namespace: data topics must not live under /mviz/ (metadata only).
RESERVED_PREFIX = "/mviz/"
_CONNECTIONS_RE = re.compile(r"^/mviz/objects/([^/]+)/topics$")

LEGACY_SCHEMA_MSG = (
    "unsupported bag schema: this recording uses the legacy part-based schema "
    "(1.0/2.0-bag). MissionViz now requires object-based bags (schema 3.0-bag): "
    "objects defined on /mviz/objects, topic connections on "
    "/mviz/objects/<id>/topics, flat topic catalog in /mviz/meta. "
    "Regenerate the recording with the current examples generator."
)


def _event_position(m) -> dict | None:
    """Catalog `position` dict for an Event message, or None when unlocated."""
    kind = int(getattr(m, "position_kind", 0) or 0)
    if kind == POSITION_EPHEMERIS:
        e = m.ephemeris
        q = e.orientation
        return {
            "type": "ephemeris",
            "position": [float(e.position.x), float(e.position.y), float(e.position.z)],
            "orientation": [float(q.w), float(q.x), float(q.y), float(q.z)],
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


def _marker_dict(m) -> dict:
    """Catalog geometry dict for a visualization_msgs/Marker message."""
    q = m.pose.orientation
    return {
        "type": int(m.type),
        "type_name": MARKER_TYPE_NAMES.get(int(m.type), str(int(m.type))),
        "ns": m.ns, "id": int(m.id),
        "scale": [float(m.scale.x), float(m.scale.y), float(m.scale.z)],
        "color": [float(m.color.r), float(m.color.g), float(m.color.b), float(m.color.a)],
        "mesh_resource": m.mesh_resource,
        "text": m.text,
        "pose": {
            "position": [float(m.pose.position.x), float(m.pose.position.y), float(m.pose.position.z)],
            "orientation": [float(q.w), float(q.x), float(q.y), float(q.z)],
        },
    }


class BagRecording:
    """One open .bag file = one recording (schema 3.0-bag)."""

    def __init__(self, path):
        self.path = Path(path)
        self.ts = get_typestore()
        self.reader = Reader(self.path)
        self.reader.open()
        self.lock = threading.Lock()  # rosbags Reader is not thread-safe
        self.connections = {c.topic: c for c in self.reader.connections}
        self.parse_errors: list[str] = []
        meta_conn = self.connections.get(META_TOPIC)
        if meta_conn is None:
            self.close()
            raise ValueError(f"not a MissionViz bag (no {META_TOPIC}): {path}")
        # Clean break: refuse legacy part-based bags via the connection md5.
        _msgdef, md5 = self.ts.generate_msgdef(meta_conn.msgtype)
        if getattr(meta_conn, "digest", None) not in (None, md5):
            self.close()
            raise ValueError(LEGACY_SCHEMA_MSG)
        with self.lock:
            raw = next(iter(self.reader.messages(connections=[meta_conn])))[2]
        try:
            self._meta = self.ts.deserialize_ros1(raw, meta_conn.msgtype)
        except SerdeError as exc:
            self.close()
            raise ValueError(LEGACY_SCHEMA_MSG) from exc
        if OBJECTS_TOPIC not in self.connections:
            self.close()
            raise ValueError(
                f"not an object-based MissionViz bag (no {OBJECTS_TOPIC} topic): {path}. "
                + LEGACY_SCHEMA_MSG)
        self.epoch_ns = epoch_to_ns(self._meta.epoch)
        self.duration_s = float(self._meta.duration_s)
        self._bag_md5 = hashlib.md5(self.path.read_bytes()).hexdigest()
        self.events = self._read_events()
        self.objects, self._virtual = self._read_objects()
        self._read_connections()
        self._validate_parents()
        self.catalog = self._build_catalog()

    def close(self) -> None:
        try:
            self.reader.close()
        except Exception:
            pass

    def _error(self, msg: str) -> None:
        """Report a user error found in the bag (plain text, Console tab)."""
        self.parse_errors.append(msg)

    # ---------------- reserved streams ----------------

    def _read_events(self) -> list[dict]:
        conn = self.connections.get(EVENTS_TOPIC)
        out = []
        if conn:
            with self.lock:
                msgs = list(self.reader.messages(connections=[conn]))
            for _, ts_ns, raw in msgs:
                try:
                    m = self.ts.deserialize_ros1(raw, conn.msgtype)
                except SerdeError:
                    self._error(f"event at bag time {ts_ns}: unreadable message ignored")
                    continue
                ev = {"t": float(m.t), "name": m.name, "kind": m.kind}
                if m.payload_json:
                    try:
                        ev["payload"] = json.loads(m.payload_json)
                    except json.JSONDecodeError:
                        self._error(f"event '{m.name}': invalid payload_json ignored")
                pos = _event_position(m)
                if pos is not None:
                    ev["position"] = pos
                out.append(ev)
        out.sort(key=lambda e: e["t"])
        return out

    def _read_objects(self) -> tuple[list[dict], dict]:
        """Parse the /mviz/objects snapshot stream into object records.

        Returns (objects, virtual_topics). Each object:
        {id, label, parent, born, died, state, abstract, position_kind,
         geometry, samples: [{t, state, position_kind, ...}]} and the virtual
        position topic columns keyed by /mviz/objects/<id>/position.
        """
        conn = self.connections.get(OBJECTS_TOPIC)
        objects: dict[str, dict] = {}
        order: list[str] = []
        if conn is None:
            return [], {}
        if denormalize_msgtype(conn.msgtype) != OBJECT_ROS_TYPE:
            self._error(f"{OBJECTS_TOPIC}: expected {OBJECT_ROS_TYPE}, got "
                        f"{denormalize_msgtype(conn.msgtype)} — object stream ignored")
            return [], {}
        with self.lock:
            msgs = list(self.reader.messages(connections=[conn]))
        for _, ts_ns, raw in msgs:
            t = (ts_ns - self.epoch_ns) / 1e9
            try:
                m = self.ts.deserialize_ros1(raw, conn.msgtype)
            except SerdeError:
                self._error(f"object snapshot at T+{t:.3f}s: unreadable message ignored")
                continue
            oid = m.id
            if not oid:
                self._error(f"object snapshot at T+{t:.3f}s: empty object id — snapshot ignored")
                continue
            state = int(m.state)
            if state not in (0, STATE_DEACTIVATED):
                self._error(f"object '{oid}' at T+{t:.3f}s: invalid state {state} — state ignored")
                state = None  # keep previous state
            pkind = int(m.position_kind)
            if pkind not in (POSITION_NONE, POSITION_EPHEMERIS, POSITION_RELATIVE):
                self._error(f"object '{oid}' at T+{t:.3f}s: invalid position_kind {pkind} — "
                            f"position ignored")
                pkind = POSITION_NONE
            obj = objects.get(oid)
            if obj is None:
                obj = objects[oid] = {
                    "id": oid, "label": "", "parent": "", "born": t, "died": None,
                    "state": 0, "position_kind": POSITION_NONE, "geometry": None,
                    "_position_samples": [], "_last_state": 0,
                }
                order.append(oid)
            if m.label:
                obj["label"] = m.label
            if m.parent:
                obj["parent"] = m.parent
            if state is not None:
                if state == STATE_DEACTIVATED and obj["_last_state"] != STATE_DEACTIVATED:
                    obj["died"] = t
                elif state == 0 and obj["_last_state"] == STATE_DEACTIVATED:
                    obj["died"] = None  # reactivated
                obj["_last_state"] = state
                obj["state"] = state
            if pkind in (POSITION_EPHEMERIS, POSITION_RELATIVE):
                obj["position_kind"] = pkind
                obj["_position_samples"].append((t, pkind, m))
            if m.has_geometry:
                g = _marker_dict(m.geometry)
                if g["type"] not in SUPPORTED_MARKER_TYPES:
                    self._error(f"object '{oid}' at T+{t:.3f}s: unsupported geometry type "
                                f"{g['type']} ({g['type_name']}) — geometry ignored "
                                f"(supported: cube, sphere, cylinder, mesh)")
                else:
                    obj["geometry"] = g
        out = []
        virtual = {}
        for oid in order:
            obj = objects[oid]
            samples = obj.pop("_position_samples")
            obj.pop("_last_state")
            if obj["state"] != STATE_DEACTIVATED:
                obj["died"] = None
            obj["abstract"] = not samples
            if obj["geometry"] is not None and obj["abstract"]:
                self._error(f"object '{oid}': has geometry but no position (abstract objects "
                            f"are not drawn on the map)")
            if samples:
                kind = samples[-1][1]
                ros_type = EPHEMERIS_ROS_TYPE if kind == POSITION_EPHEMERIS else RELATIVE_STATE_ROS_TYPE
                cols = {n: [] for n in COLUMNS[ros_type]}
                for t, pkind, m in samples:
                    if pkind != kind:
                        self._error(f"object '{oid}' at T+{t:.3f}s: position kind changed "
                                    f"mid-stream — sample ignored")
                        continue
                    self._pack_position_sample(cols, ros_type, t, m)
                virtual[position_topic(oid)] = {"ros_type": ros_type, "columns": cols,
                                                "object_id": oid}
                obj["position_topic"] = position_topic(oid)
                obj["position_type"] = ("ephemeris" if kind == POSITION_EPHEMERIS
                                        else "relative_state")
                obj["position_t_start"] = float(cols["t"][0])
                obj["position_t_end"] = float(cols["t"][-1])
            else:
                obj["position_topic"] = None
                obj["position_type"] = None
                obj["position_t_start"] = None
                obj["position_t_end"] = None
            obj["topics"] = []  # filled by _read_connections
            obj["connections"] = {"t": [], "topics": []}
            out.append(obj)
        return out, virtual

    @staticmethod
    def _pack_position_sample(cols: dict, ros_type: str, t: float, m) -> None:
        """Append one Object snapshot's embedded position to virtual columns."""
        cols["t"].append(t)
        if ros_type == EPHEMERIS_ROS_TYPE:
            e = m.ephemeris
            for name, value in zip(("x", "y", "z"), (e.position.x, e.position.y, e.position.z)):
                cols[name].append(float(value))
            for name, value in zip(("vx", "vy", "vz"), (e.velocity.x, e.velocity.y, e.velocity.z)):
                cols[name].append(float(value))
            for name, value in zip(("ax", "ay", "az"), (e.acceleration.x, e.acceleration.y, e.acceleration.z)):
                cols[name].append(float(value))
            q = e.orientation  # ROS order (x,y,z,w) -> wire order (w,x,y,z)
            for name, value in zip(("qw", "qx", "qy", "qz"), (q.w, q.x, q.y, q.z)):
                cols[name].append(float(value))
            for name, value in zip(("wx", "wy", "wz"), e.angular_velocity):
                cols[name].append(float(value))
            for i, value in enumerate(e.covariance):
                cols[f"cov{i}"].append(float(value))
            cols["frame"].append(int(e.frame))
            cols["time_system"].append(int(e.time_system))
            cols["frame_id"].append(e.header.frame_id)
            cols["center_body"].append(e.center_body)
            cols["propagator"].append(e.propagator)
            cols["object_id"].append(e.object_id)
        else:
            r = m.relative
            for name, value in zip(("px", "py", "pz"), r.position):
                cols[name].append(float(value))
            for name, value in zip(("vx", "vy", "vz"), r.velocity):
                cols[name].append(float(value))
            q = r.orientation  # ROS order (x,y,z,w) -> wire order (w,x,y,z)
            for name, value in zip(("qw", "qx", "qy", "qz"), (q.w, q.x, q.y, q.z)):
                cols[name].append(float(value))
            for name, value in zip(("wx", "wy", "wz"), r.angular_velocity):
                cols[name].append(float(value))
            for i, value in enumerate(r.covariance):
                cols[f"cov{i}"].append(float(value))
            cols["frame_type"].append(int(r.frame_type))
            cols["frame_id"].append(r.header.frame_id)
            cols["reference_id"].append(r.reference_id)
            cols["target_id"].append(r.target_id)

    def _read_connections(self) -> None:
        """Parse the reserved /mviz/objects/<id>/topics TopicList subtopics."""
        by_id = {o["id"]: o for o in self.objects}
        declared = {t.topic for t in self._meta.topics}
        for topic, conn in sorted(self.connections.items()):
            match = _CONNECTIONS_RE.match(topic)
            if not match:
                continue
            oid = match.group(1)
            if denormalize_msgtype(conn.msgtype) != TOPIC_LIST_ROS_TYPE:
                self._error(f"{topic}: expected {TOPIC_LIST_ROS_TYPE}, got "
                            f"{denormalize_msgtype(conn.msgtype)} — connection list ignored")
                continue
            obj = by_id.get(oid)
            if obj is None:
                self._error(f"{topic}: connections for unknown object '{oid}' — ignored")
                continue
            with self.lock:
                msgs = list(self.reader.messages(connections=[conn]))
            warned: set[str] = set()
            for _, ts_ns, raw in msgs:
                t = (ts_ns - self.epoch_ns) / 1e9
                try:
                    m = self.ts.deserialize_ros1(raw, conn.msgtype)
                except SerdeError:
                    self._error(f"{topic} at T+{t:.3f}s: unreadable message ignored")
                    continue
                paths = []
                for p in m.topics:
                    if p not in declared:
                        if p not in warned:
                            warned.add(p)
                            self._error(f"object '{oid}': connected topic '{p}' is not in the "
                                        f"bag catalog — connection ignored")
                        continue
                    paths.append(p)
                obj["connections"]["t"].append(t)
                obj["connections"]["topics"].append(paths)
        # union of connected paths per object, in catalog order
        catalog_order = [t.topic for t in self._meta.topics]
        for obj in self.objects:
            connected = {p for paths in obj["connections"]["topics"] for p in paths}
            obj["topics"] = [p for p in catalog_order if p in connected]

    def _validate_parents(self) -> None:
        """Object-tree validation: unknown parents and cycles are reported and
        the offending parent link is ignored (never corrected silently)."""
        ids = {o["id"] for o in self.objects}
        for obj in self.objects:
            if obj["parent"] and obj["parent"] not in ids:
                self._error(f"object '{obj['id']}': unknown parent '{obj['parent']}' — "
                            f"parent link ignored (treated as root)")
                obj["parent"] = ""
        parent = {o["id"]: o["parent"] for o in self.objects}
        by_id = {o["id"]: o for o in self.objects}
        for oid in sorted(parent):
            path = [oid]
            cur = oid
            while parent.get(cur):
                nxt = parent[cur]
                if nxt in path:
                    self._error(f"object '{cur}': parent cycle via '{nxt}' — "
                                f"parent link of '{cur}' ignored")
                    parent[cur] = ""
                    by_id[cur]["parent"] = ""
                    break
                path.append(nxt)
                cur = nxt

    # ---------------- catalog (rostopic list/info) ----------------

    def _build_catalog(self) -> dict:
        meta = self._meta
        bag_topics = set(self.connections)
        topics = []
        for ti in meta.topics:
            path = ti.topic
            if path.startswith(RESERVED_PREFIX):
                self._error(f"topic '{path}': data topics must not live under the reserved "
                            f"{RESERVED_PREFIX}* namespace — topic ignored")
                continue
            if path not in bag_topics:
                self._error(f"topic '{path}': declared in /mviz/meta but no messages in the "
                            f"bag — topic ignored")
                continue
            kind = KIND_FOR_ROS_TYPE.get(ti.ros_type, "scalar")
            units = ti.units.split(",") if kind == "position_lla" and "," in ti.units else ti.units
            topics.append({
                "path": path, "name": ti.name or path, "type": kind, "ros_type": ti.ros_type,
                "units": units, "frame": ti.frame,
                "t_start": float(ti.t_start), "t_end": float(ti.t_end),
                "const": bool(ti.const), "interp": ti.interp,
                "max_points": int(ti.max_points),
            })
        declared = {t["path"] for t in topics}
        for path, conn in sorted(self.connections.items()):
            if path in (META_TOPIC, EVENTS_TOPIC, OBJECTS_TOPIC) or _CONNECTIONS_RE.match(path):
                continue  # reserved metadata streams, not data topics
            if path not in declared and not path.startswith(RESERVED_PREFIX):
                self._error(f"topic '{path}': present in the bag but not declared in "
                            f"/mviz/meta — topic ignored")
        objects = []
        for obj in self.objects:
            objects.append({
                "id": obj["id"], "label": obj["label"] or obj["id"],
                "parent": obj["parent"] or None,
                "born": float(obj["born"]),
                "died": float(obj["died"]) if obj["died"] is not None else None,
                "state": "deactivated" if obj["state"] == STATE_DEACTIVATED else "active",
                "abstract": bool(obj["abstract"]),
                "position_type": obj["position_type"],
                "position_topic": obj["position_topic"],
                "position_t_start": obj["position_t_start"],
                "position_t_end": obj["position_t_end"],
                "geometry": obj["geometry"],
                "topics": obj["topics"],
                "connections": obj["connections"],
            })
        return {
            "schema_version": "3.0-bag",
            "name": meta.name, "epoch": meta.epoch, "duration_s": self.duration_s,
            "events": self.events,
            "segments": [{"name": s.name, "t_start": float(s.t_start), "t_end": float(s.t_end)}
                         for s in meta.segments],
            "topics": topics,
            "objects": objects,
            "parse_errors": list(self.parse_errors),
        }

    def meta(self) -> dict:
        return {
            "name": self.catalog["name"],
            "epoch": self.catalog["epoch"],
            "duration_s": self.duration_s,
            "bag": self.path.name,
            "n_objects": len(self.catalog["objects"]),
            "n_topics": len(self.catalog["topics"]),
            "n_events": len(self.events),
            "n_errors": len(self.parse_errors),
        }

    def topic_counts(self) -> dict:
        """Per-topic message counts from the bag index (no message parsing)."""
        with self.lock:
            return {topic: info.msgcount for topic, info in self.reader.topics.items()}

    def diff(self, other: "BagRecording") -> dict:
        """Diff against another BagRecording (typically the previous revision):
        which topics / objects were added/removed and which topics' time ranges
        or message counts changed."""
        old_t = {t["path"]: t for t in self.catalog["topics"]}
        new_t = {t["path"]: t for t in other.catalog["topics"]}
        old_o = {o["id"]: o for o in self.catalog["objects"]}
        new_o = {o["id"]: o for o in other.catalog["objects"]}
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
        changed_objects = [
            {"object": oid,
             "born": [old_o[oid]["born"], new_o[oid]["born"]],
             "died": [old_o[oid]["died"], new_o[oid]["died"]]}
            for oid in sorted(set(old_o) & set(new_o))
            if (old_o[oid]["born"], old_o[oid]["died"], old_o[oid]["parent"])
            != (new_o[oid]["born"], new_o[oid]["died"], new_o[oid]["parent"])
        ]
        return {
            "changed": bool(set(old_t) != set(new_t) or changed or changed_objects
                            or set(old_o) != set(new_o)
                            or self.duration_s != other.duration_s
                            or self.catalog["schema_version"] != other.catalog["schema_version"]),
            "added_topics": sorted(set(new_t) - set(old_t)),
            "removed_topics": sorted(set(old_t) - set(new_t)),
            "changed_topics": changed,
            "added_objects": sorted(set(new_o) - set(old_o)),
            "removed_objects": sorted(set(old_o) - set(new_o)),
            "changed_objects": changed_objects,
            "duration_s": [self.duration_s, other.duration_s],
            "schema_version": [self.catalog["schema_version"], other.catalog["schema_version"]],
            "n_events": [len(self.events), len(other.events)],
            "n_errors": [len(self.parse_errors), len(other.parse_errors)],
            "bag": other.path.name,
            "bag_md5": other._bag_md5,
        }

    # ---------------- windowed series (rostopic echo) ----------------

    def _read_virtual_window(self, topic: str, t0: float, t1: float, max_points: int) -> dict:
        """Windowed read of an object's virtual position topic."""
        spec = self._virtual[topic]
        ros_type = spec["ros_type"]
        cols = spec["columns"]
        n = len(cols["t"])
        idx = [i for i in range(n) if t0 <= cols["t"][i] <= t1]
        if max_points and len(idx) > max_points:
            sel = np.linspace(0, len(idx) - 1, max_points).astype(int)
            idx = [idx[i] for i in sel]
        out = {}
        string_names = STRING_COLUMNS.get(ros_type, ())
        for k, v in cols.items():
            if k in string_names:
                out[k] = [v[i] for i in idx]
            else:
                out[k] = np.asarray([v[i] for i in idx], dtype=float)
        return {"ros_type": ros_type, "count": len(idx), "columns": out}

    def read_window(self, topic: str, t0: float, t1: float, max_points: int) -> dict:
        """Read one topic in [t0, t1] (s since epoch), decimated to max_points.

        Returns {"ros_type", "count", "columns": {name: np.ndarray | list}}.
        Numeric columns are ndarrays; new-type string columns are lists.  The
        same stride indices are applied to both. Raises KeyError for unknown
        topics. Virtual object position topics (/mviz/objects/<id>/position)
        are served from the parsed Object snapshots.
        """
        if topic in self._virtual:
            return self._read_virtual_window(topic, t0, t1, max_points)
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
                    q = m.orientation  # ROS order (x,y,z,w) -> wire order (w,x,y,z)
                    for name, value in zip(("qw", "qx", "qy", "qz"), (q.w, q.x, q.y, q.z)):
                        cols[name].append(value)
                    for name, value in zip(("wx", "wy", "wz"), m.angular_velocity):
                        cols[name].append(value)
                    for i, value in enumerate(m.covariance):
                        cols[f"cov{i}"].append(value)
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
