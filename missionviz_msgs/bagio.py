"""Write a MissionViz recording dict as a ROS1 .bag (rosbag1 format, lz4 chunks).

The recording dict is the same shape the server serves as the topic catalog,
with each topic additionally carrying its `series`:

    {"name", "epoch", "duration_s", "events", "segments",
     "parts": [{"id", "label", "parent", "born", "died", "model",
                "topics": [{"name", "type", "units", "frame", "t_start",
                            "t_end", "const", "interp", "max_points",
                            "series": {"t": [...], ...}}]}]}

`type` is the display kind (position_lla | quaternion | scalar | text) and maps
to a ROS message type via ROS_TYPE_FOR_KIND. Topic paths are /mviz/<part>/<name>.
"""

import json
from datetime import datetime
from pathlib import Path

import numpy as np
from rosbags.rosbag1 import Writer

from .types import get_typestore, cdr

ROS_TYPE_FOR_KIND = {
    "position_lla": "sensor_msgs/NavSatFix",
    "quaternion": "geometry_msgs/QuaternionStamped",
    "scalar": "std_msgs/Float64",
    "text": "std_msgs/String",
}
KIND_FOR_ROS_TYPE = {v: k for k, v in ROS_TYPE_FOR_KIND.items()}

META_TOPIC = "/mviz/meta"      # latched missionviz_msgs/RecordingMeta
EVENTS_TOPIC = "/mviz/events"  # one missionviz_msgs/Event per event


def epoch_to_ns(epoch_iso: str) -> int:
    """ISO-8601 UTC (e.g. 2026-01-01T00:00:00Z) -> nanoseconds since Unix epoch."""
    return int(datetime.fromisoformat(epoch_iso.replace("Z", "+00:00")).timestamp() * 1e9)


def topic_path(part_id: str, name: str) -> str:
    return f"/mviz/{part_id}/{name}"


def _header(ts, ns: int, frame: str):
    Time = ts.types["builtin_interfaces/msg/Time"]
    Header = ts.types["std_msgs/msg/Header"]
    sec, nsec = divmod(ns, 10**9)
    return Header(seq=0, stamp=Time(sec=sec, nanosec=nsec), frame_id=frame)


def _model_msg(ts, model):
    Model = ts.types[cdr("missionviz_msgs/Model")]
    if not model:
        return Model(kind="", body_length=0.0, body_radius=0.0, nose_length=0.0,
                     width=0.0, depth=0.0, height=0.0, panel_span=0.0,
                     deck_height=0.0, antenna=0.0, engines=0, fins=False, legs=False)
    return Model(kind=model.get("kind", ""), body_length=float(model.get("body_length", 0.0)),
                 body_radius=float(model.get("body_radius", 0.0)), nose_length=float(model.get("nose_length", 0.0)),
                 width=float(model.get("width", 0.0)), depth=float(model.get("depth", 0.0)),
                 height=float(model.get("height", 0.0)), panel_span=float(model.get("panel_span", 0.0)),
                 deck_height=float(model.get("deck_height", 0.0)), antenna=float(model.get("antenna", 0.0)),
                 engines=int(model.get("engines", 0)), fins=bool(model.get("fins", False)),
                 legs=bool(model.get("legs", False)))


def _meta_msg(ts, rec, epoch_ns):
    Part = ts.types[cdr("missionviz_msgs/Part")]
    Segment = ts.types[cdr("missionviz_msgs/Segment")]
    TopicInfo = ts.types[cdr("missionviz_msgs/TopicInfo")]
    RecordingMeta = ts.types[cdr("missionviz_msgs/RecordingMeta")]
    parts, topics = [], []
    for p in rec["parts"]:
        parts.append(Part(id=p["id"], label=p.get("label", p["id"]),
                          parent=p.get("parent") or "",
                          born=float(p.get("born", 0.0)),
                          died=float(p["died"]) if p.get("died") is not None else -1.0,
                          model=_model_msg(ts, p.get("model"))))
        for t in p.get("topics", []):
            units = t.get("units", "")
            if isinstance(units, (list, tuple)):
                units = ",".join(units)
            topics.append(TopicInfo(topic=topic_path(p["id"], t["name"]), part_id=p["id"],
                                    name=t["name"], ros_type=ROS_TYPE_FOR_KIND[t["type"]],
                                    units=units, frame=t.get("frame", ""),
                                    t_start=float(t["t_start"]), t_end=float(t["t_end"]),
                                    const=bool(t.get("const", False)),
                                    interp=t.get("interp", ""),
                                    max_points=int(t.get("max_points", 0))))
    segments = [Segment(name=s["name"], t_start=float(s["t_start"]), t_end=float(s["t_end"]))
                for s in rec.get("segments", [])]
    return RecordingMeta(header=_header(ts, epoch_ns, ""), name=rec["name"], epoch=rec["epoch"],
                          duration_s=float(rec["duration_s"]), parts=parts,
                          segments=segments, topics=topics)


def _series_messages(ts, kind: str, frame: str, series: dict, epoch_ns: int):
    """Yield (t_seconds, ros message) for every sample of a topic series."""
    t = np.asarray(series["t"], float)
    if kind == "position_lla":
        NavSatFix = ts.types[cdr("sensor_msgs/NavSatFix")]
        NavSatStatus = ts.types[cdr("sensor_msgs/NavSatStatus")]
        status = NavSatStatus(status=0, service=1)
        for i, ti in enumerate(t):
            yield float(ti), NavSatFix(
                header=_header(ts, epoch_ns + int(round(ti * 1e9)), frame or "LLA"),
                status=status,
                latitude=float(series["lat"][i]), longitude=float(series["lon"][i]),
                altitude=float(series["alt"][i]),
                position_covariance=np.zeros(9), position_covariance_type=0)
    elif kind == "quaternion":
        # internal series quaternions are [w, x, y, z]; ROS Quaternion is (x, y, z, w)
        QStamped = ts.types[cdr("geometry_msgs/QuaternionStamped")]
        Quaternion = ts.types[cdr("geometry_msgs/Quaternion")]
        for i, ti in enumerate(t):
            w, x, y, z = (float(c) for c in series["q"][i])
            yield float(ti), QStamped(
                header=_header(ts, epoch_ns + int(round(ti * 1e9)), frame or "body"),
                quaternion=Quaternion(x=x, y=y, z=z, w=w))
    elif kind == "scalar":
        Float64 = ts.types[cdr("std_msgs/Float64")]
        for i, ti in enumerate(t):
            yield float(ti), Float64(data=float(series["v"][i]))
    elif kind == "text":
        String = ts.types[cdr("std_msgs/String")]
        for i, ti in enumerate(t):
            yield float(ti), String(data=str(series["v"][i]))
    else:
        raise ValueError(f"unknown topic kind {kind!r}")


def write_bag(path, rec: dict, typestore=None, compression: str = "lz4") -> Path:
    """Write the recording dict `rec` to `path` as a ROS1 .bag. Returns the path."""
    ts = typestore or get_typestore()
    epoch_ns = epoch_to_ns(rec["epoch"])
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()  # Writer refuses to overwrite
    w = Writer(path)
    if compression == "lz4":
        w.set_compression(Writer.CompressionFormat.LZ4)  # before open()
    elif compression == "bz2":
        w.set_compression(Writer.CompressionFormat.BZ2)
    with w:
        # latched catalog first (rostopic pub -l style)
        meta_conn = w.add_connection(META_TOPIC, cdr("missionviz_msgs/RecordingMeta"),
                                     typestore=ts, latching=1)
        w.write(meta_conn, epoch_ns, ts.serialize_ros1(_meta_msg(ts, rec, epoch_ns), meta_conn.msgtype))
        # one Event message per event
        ev_conn = w.add_connection(EVENTS_TOPIC, cdr("missionviz_msgs/Event"), typestore=ts)
        Event = ts.types[cdr("missionviz_msgs/Event")]
        for ev in rec.get("events", []):
            ns = epoch_ns + int(round(float(ev["t"]) * 1e9))
            w.write(ev_conn, ns, ts.serialize_ros1(Event(
                header=_header(ts, ns, ""), t=float(ev["t"]), name=ev["name"],
                kind=ev.get("kind", ""), payload_json=json.dumps(ev.get("payload", {}))),
                ev_conn.msgtype))
        # series topics: /mviz/<part>/<topic>
        for part in rec["parts"]:
            for topic in part.get("topics", []):
                tp = topic_path(part["id"], topic["name"])
                ros_type = ROS_TYPE_FOR_KIND[topic["type"]]
                conn = w.add_connection(tp, cdr(ros_type), typestore=ts)
                for t_sec, msg in _series_messages(ts, topic["type"], topic.get("frame", ""),
                                                   topic["series"], epoch_ns):
                    w.write(conn, epoch_ns + int(round(t_sec * 1e9)),
                            ts.serialize_ros1(msg, conn.msgtype))
    return path
