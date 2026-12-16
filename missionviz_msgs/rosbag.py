"""Append-style ROS1 .bag builder (rosbag1, lz4) — the "producer" API.

    from missionviz_msgs import Rosbag

    with Rosbag("out.bag", epoch="2026-01-01T00:00:00Z") as bag:
        bag.append("/mviz/meta", t=0.0, latching=True,
                   msg_type="missionviz_msgs/RecordingMeta",
                   fields={"name": "demo", ...})            # plain dicts; nested
                                                            # msg fields recurse
        for t, v in zip(ts, values):
            bag.append("/mviz/vehicle/speed", t=t, msg_type="std_msgs/Float64",
                       fields={"data": v})
        # or a whole series at once:
        bag.append_series("/mviz/vehicle/speed", "std_msgs/Float64", t=ts, v=values)
    # the .bag appears atomically when the context exits (tmp file + rename)

- `t` is seconds since the recording epoch (converted to bag nanoseconds).
- If the message type has a `header` field, `header.stamp` is filled from `t`
  automatically (unless you pass one yourself).
- `latching=True` marks the connection latched (rostopic pub -l style); it only
  matters on the first append of a topic.
- Messages can also be passed as ready-made rosbags message objects (`msg=`).
- The file is written incrementally to `<path>.tmp` and atomically renamed on
  close, so a crash never leaves a half-written bag, and readers never see a
  partially written file.
"""

import os
from pathlib import Path

import numpy as np
from rosbags.rosbag1 import Writer
from rosbags.typesys.base import Nodetype

from .types import get_typestore, cdr, ros1, epoch_to_ns

__all__ = ["Rosbag", "build_msg"]


_NP_DTYPE = {"float64": np.float64, "float32": np.float32, "int8": np.int8, "uint8": np.uint8,
             "int16": np.int16, "uint16": np.uint16, "int32": np.int32, "uint32": np.uint32,
             "int64": np.int64, "uint64": np.uint64, "bool": np.bool_, "byte": np.int8, "char": np.uint8}


def _base_default(base):
    if base == "string":
        return ""
    if base == "bool":
        return False
    if base in ("float32", "float64"):
        return 0.0
    return 0


def _default(ts, nt, arg):
    """Default value for a field given its (nodetype, arg) spec."""
    if nt == Nodetype.BASE:
        return _base_default(arg[0])
    if nt == Nodetype.NAME:
        return build_msg(ts, arg, {})
    if nt == Nodetype.ARRAY:
        (st, sn), num = arg
        if st == Nodetype.BASE and sn[0] in _NP_DTYPE:
            return np.zeros(num, dtype=_NP_DTYPE[sn[0]])  # fixed numeric arrays need ndarray
        return [_default(ts, st, sn) for _ in range(num)]
    if nt == Nodetype.SEQUENCE:
        return []
    raise ValueError(f"unknown nodetype {nt}")


def _coerce(ts, nt, arg, value):
    if nt == Nodetype.BASE:
        return value
    if nt == Nodetype.NAME:
        if hasattr(value, "__msgtype__"):  # already a message object
            return value
        return build_msg(ts, arg, value)
    if nt in (Nodetype.ARRAY, Nodetype.SEQUENCE):
        (st, sn), num = arg
        if st == Nodetype.BASE:
            if sn[0] in _NP_DTYPE and not isinstance(value, np.ndarray):
                return np.asarray(value, dtype=_NP_DTYPE[sn[0]])
            return list(value)
        return [build_msg(ts, sn, v) for v in value]
    raise ValueError(f"unknown nodetype {nt}")


def build_msg(ts, msg_type, fields: dict):
    """Instantiate a rosbags message class from plain Python values.

    `fields` may contain plain dicts/lists for nested message fields — they
    are converted recursively. Missing fields get type defaults (0, "", ...).
    """
    typename = cdr(msg_type)
    cls = ts.types[typename]
    kwargs = {}
    for entry in ts.fielddefs[typename][1]:
        name, spec = entry[0], entry[1]
        nt, arg = spec
        if name in fields:
            kwargs[name] = _coerce(ts, nt, arg, fields[name])
        else:
            kwargs[name] = _default(ts, nt, arg)
    return cls(**kwargs)


class Rosbag:
    """Append-style ROS1 bag writer. Use as a context manager."""

    def __init__(self, path, epoch=None, typestore=None, compression="lz4"):
        self.path = Path(path)
        self.tmp_path = self.path.with_name(self.path.name + ".tmp")
        self.ts = typestore or get_typestore()
        self.epoch_ns = epoch_to_ns(epoch) if epoch else 0
        self.compression = compression
        self._writer = None
        self._connections = {}  # topic -> Connection
        self._latching = {}    # topic -> bool (applied at connection creation)
        self.n_messages = 0

    # ---------------- context manager ----------------

    def __enter__(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.tmp_path.exists():
            self.tmp_path.unlink()
        w = Writer(self.tmp_path)
        if self.compression == "lz4":
            w.set_compression(Writer.CompressionFormat.LZ4)
        elif self.compression == "bz2":
            w.set_compression(Writer.CompressionFormat.BZ2)
        w.open()
        self._writer = w
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            if self._writer is not None:
                self._writer.close()  # writes the index
        finally:
            self._writer = None
        if exc_type is None:
            os.replace(self.tmp_path, self.path)  # atomic publish
        elif self.tmp_path.exists():
            self.tmp_path.unlink()  # failed run: no half-written bag
        return False

    # ---------------- appending ----------------

    def _connection(self, topic, msg_type, latching):
        conn = self._connections.get(topic)
        if conn is None:
            conn = self._writer.add_connection(topic, cdr(msg_type), typestore=self.ts,
                                               latching=1 if latching else None)
            self._connections[topic] = conn
        elif cdr(conn.msgtype) != cdr(msg_type):
            raise ValueError(f"topic {topic} already registered as {ros1(conn.msgtype)}, "
                             f"cannot append {ros1(cdr(msg_type))}")
        return conn

    def append(self, topic, t, *, msg_type=None, fields=None, msg=None, latching=False, frame="") -> None:
        """Append one message at time `t` (s since epoch) on `topic`."""
        if self._writer is None:
            raise RuntimeError("Rosbag is not open (use `with Rosbag(...) as bag:`)")
        if msg is not None:
            msg_type = getattr(msg, "__msgtype__", msg_type)
            obj = msg
        else:
            if msg_type is None:
                raise ValueError("append() needs msg_type+fields or a msg object")
            obj = build_msg(self.ts, msg_type, fields or {})
        # auto-fill header.stamp from t when the type has a header and none was given
        if fields is not None and "header" not in fields and hasattr(obj, "header") and hasattr(obj.header, "stamp"):
            Time = self.ts.types["builtin_interfaces/msg/Time"]
            ns = self.epoch_ns + int(round(float(t) * 1e9))
            sec, nsec = divmod(ns, 10**9)
            obj.header.stamp = Time(sec=sec, nanosec=nsec)
            if frame and not obj.header.frame_id:
                obj.header.frame_id = frame
        conn = self._connection(topic, msg_type, latching)
        ns = self.epoch_ns + int(round(float(t) * 1e9))
        self._writer.write(conn, ns, self.ts.serialize_ros1(obj, conn.msgtype))
        self.n_messages += 1

    def append_series(self, topic, ros_type, *, t, frame="", latching=False, **columns) -> None:
        """Append a whole series. Columns per type:
        NavSatFix: lat, lon, alt · QuaternionStamped: q (rows [w,x,y,z]) ·
        Float64: v · String: v (strings)."""
        rt = ros1(cdr(ros_type))
        t = np.asarray(t, float)
        n = len(t)
        for i in range(n):
            ti = float(t[i])
            if rt == "sensor_msgs/NavSatFix":
                fields = {"latitude": float(columns["lat"][i]),
                          "longitude": float(columns["lon"][i]),
                          "altitude": float(columns["alt"][i])}
            elif rt == "geometry_msgs/QuaternionStamped":
                w, x, y, z = (float(c) for c in columns["q"][i])
                Quat = self.ts.types[cdr("geometry_msgs/Quaternion")]
                fields = {"quaternion": Quat(x=x, y=y, z=z, w=w)}
            elif rt == "std_msgs/Float64":
                fields = {"data": float(columns["v"][i])}
            elif rt == "std_msgs/String":
                fields = {"data": str(columns["v"][i])}
            else:
                raise ValueError(f"append_series: unsupported type {rt} on {topic}")
            self.append(topic, ti, msg_type=rt, fields=fields, latching=latching and i == 0, frame=frame)
