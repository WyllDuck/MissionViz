"""Write a MissionViz recording dict as a ROS1 .bag (rosbag1 format, lz4 chunks).

The recording dict is the same shape the server serves as the topic catalog,
with each topic additionally carrying its `series`:

    {"name", "epoch", "duration_s", "events", "segments",
     "parts": [{"id", "label", "parent", "born", "died", "model",
                "topics": [{"name", "type", "units", "frame", "t_start",
                            "t_end", "const", "interp", "max_points",
                            "series": {"t": [...], ...}}]}]}

`type` is the display kind (position_lla | quaternion | scalar | text | matrix |
ephemeris | relative_state) and maps to a ROS message type via
ROS_TYPE_FOR_KIND. Topic paths are /mviz/<part>/<name>.
"""

import json
from pathlib import Path

from .rosbag import Rosbag
from .types import epoch_to_ns  # re-exported
from .matrix import MATRIX_ROS_TYPE

ROS_TYPE_FOR_KIND = {
    "position_lla": "sensor_msgs/NavSatFix",
    "quaternion": "geometry_msgs/QuaternionStamped",
    "scalar": "std_msgs/Float64",
    "text": "std_msgs/String",
    "matrix": MATRIX_ROS_TYPE,
    "ephemeris": "missionviz_msgs/EphemerisSample",
    "relative_state": "missionviz_msgs/RelativeState",
}
KIND_FOR_ROS_TYPE = {v: k for k, v in ROS_TYPE_FOR_KIND.items()}

META_TOPIC = "/mviz/meta"      # latched missionviz_msgs/RecordingMeta
EVENTS_TOPIC = "/mviz/events"  # one missionviz_msgs/Event per event


def topic_path(part_id: str, name: str) -> str:
    return f"/mviz/{part_id}/{name}"


def meta_fields(rec) -> dict:
    """RecordingMeta `fields` dict (plain Python values) for a recording dict."""
    parts, topics = [], []
    for p in rec["parts"]:
        parts.append({
            "id": p["id"], "label": p.get("label", p["id"]), "parent": p.get("parent") or "",
            "born": float(p.get("born", 0.0)),
            "died": float(p["died"]) if p.get("died") is not None else -1.0,
            "model": p.get("model") or {"kind": ""},
        })
        for t in p.get("topics", []):
            units = t.get("units", "")
            if isinstance(units, (list, tuple)):
                units = ",".join(units)
            topics.append({
                "topic": topic_path(p["id"], t["name"]), "part_id": p["id"], "name": t["name"],
                "ros_type": ROS_TYPE_FOR_KIND[t["type"]], "units": units, "frame": t.get("frame", ""),
                "t_start": float(t["t_start"]), "t_end": float(t["t_end"]),
                "const": bool(t.get("const", False)), "interp": t.get("interp", ""),
                "max_points": int(t.get("max_points", 0)),
            })
    return {
        "name": rec["name"], "epoch": rec["epoch"], "duration_s": float(rec["duration_s"]),
        "parts": parts,
        "segments": [{"name": s["name"], "t_start": float(s["t_start"]), "t_end": float(s["t_end"])}
                     for s in rec.get("segments", [])],
        "topics": topics,
    }


def _point3(v) -> dict:
    return {"x": float(v[0]), "y": float(v[1]), "z": float(v[2])}


def _quat(v) -> dict:
    return {"w": float(v[0]), "x": float(v[1]), "y": float(v[2]), "z": float(v[3])}


def event_fields(ev: dict) -> dict:
    """missionviz_msgs/Event `fields` dict for one recording-dict event.

    An optional `position` assigns the event's location as one of the two
    position messages:
      {"type": "ephemeris", "position": [x,y,z], "frame": 1, "time_system": 0,
       "center_body": "EARTH", "frame_id": "ecef", ...}
      {"type": "relative", "reference_id": ..., "target_id": ...,
       "frame_type": 1, "position": [x,y,z], "orientation": [w,x,y,z], ...}
    Missing nested fields get type defaults via build_msg.
    """
    fields = {"t": float(ev["t"]), "name": ev["name"], "kind": ev.get("kind", ""),
              "payload_json": json.dumps(ev.get("payload", {})),
              "position_kind": 0, "ephemeris": {}, "relative": {}}
    pos = ev.get("position")
    if not pos:
        return fields
    if pos.get("type") == "ephemeris":
        fields["position_kind"] = 1
        fields["ephemeris"] = {
            "header": {"frame_id": pos.get("frame_id", "")},
            "position": _point3(pos["position"]),
            "velocity": _point3(pos.get("velocity", (0.0, 0.0, 0.0))),
            "acceleration": _point3(pos.get("acceleration", (0.0, 0.0, 0.0))),
            "frame": int(pos.get("frame", 1)),
            "time_system": int(pos.get("time_system", 0)),
            "center_body": pos.get("center_body", "EARTH"),
            "propagator": pos.get("propagator", ""),
            "object_id": pos.get("object_id", ""),
        }
    elif pos.get("type") == "relative":
        fields["position_kind"] = 2
        fields["relative"] = {
            "header": {"frame_id": pos.get("frame_id", "")},
            "reference_id": pos.get("reference_id", ""),
            "target_id": pos.get("target_id", ""),
            "frame_type": int(pos.get("frame_type", 1)),
            "position": [float(v) for v in pos["position"]],
            "velocity": [float(v) for v in pos.get("velocity", (0.0, 0.0, 0.0))],
            "orientation": _quat(pos.get("orientation", (1.0, 0.0, 0.0, 0.0))),
            "angular_velocity": [float(v) for v in pos.get("angular_velocity", (0.0, 0.0, 0.0))],
            "covariance": [float(v) for v in pos.get("covariance", [0.0] * 36)],
        }
    else:
        raise ValueError(f"event position type must be 'ephemeris' or 'relative', got {pos.get('type')!r}")
    return fields


def write_bag(path, rec: dict, typestore=None, compression: str = "lz4") -> Path:
    """Write the recording dict `rec` to `path` as a ROS1 .bag. Returns the path.

    Thin convenience wrapper around the append-style `Rosbag` builder —
    prefer `Rosbag` directly when producing messages on the go.
    """
    ts = typestore
    with Rosbag(path, epoch=rec["epoch"], typestore=ts, compression=compression) as bag:
        bag.append(META_TOPIC, 0.0, latching=True, msg_type="missionviz_msgs/RecordingMeta",
                   fields=meta_fields(rec))
        for ev in rec.get("events", []):
            bag.append(EVENTS_TOPIC, float(ev["t"]), msg_type="missionviz_msgs/Event",
                       fields=event_fields(ev))
        for part in rec["parts"]:
            for topic in part.get("topics", []):
                series = {k: v for k, v in topic["series"].items() if k != "t"}
                if topic["type"] in ("ephemeris", "relative_state"):
                    # New types carry Header.frame_id as a series column.  In
                    # particular, do not pass Ephemeris' numeric `frame` column
                    # twice through the legacy header-frame keyword.
                    series.setdefault("frame_id", topic.get("frame", ""))
                    bag.append_series(topic_path(part["id"], topic["name"]),
                                      ROS_TYPE_FOR_KIND[topic["type"]],
                                      t=topic["series"]["t"], **series)
                else:
                    bag.append_series(topic_path(part["id"], topic["name"]),
                                      ROS_TYPE_FOR_KIND[topic["type"]],
                                      frame=topic.get("frame", ""),
                                      t=topic["series"]["t"], **series)
    return Path(path)
