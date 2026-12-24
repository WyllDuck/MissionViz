"""rosbags TypeStore with the missionviz_msgs .msg files registered.

rosbags names types ROS2-style internally ("std_msgs/msg/Float64"); on disk in
a ROS1 bag they are stored ROS1-style ("std_msgs/Float64"). Use `cdr()` /
`ros1()` to convert between the two namings.

Call `get_typestore()` everywhere (bag writer, server reader, tests) so the
custom messages resolve exactly like the standard ROS1 ones.
"""

from datetime import datetime
from pathlib import Path

from rosbags.typesys import Stores, get_typestore as _rosbags_typestore, get_types_from_msg
from rosbags.typesys.msg import normalize_msgtype, denormalize_msgtype

MSG_DIR = Path(__file__).resolve().parent / "msg"

# registration order: dependencies first (RecordingMeta references the rest)
MSG_NAMES = ("Model", "Part", "Segment", "TopicInfo", "Event", "EphemerisSample", "RelativeState", "RecordingMeta")

# Event.msg v1 (before the optional location fields were added). Bags written
# before that change serialize the shorter message, and rosbags raises SerdeError
# on the size mismatch, so old bags are read with this definition instead.
EVENT_V1_MSG = """\
# One mission event. Published one message per event on /mviz/events
# (echo-able with `rostopic echo /mviz/events`).
std_msgs/Header header # header.stamp = event time (absolute)
float64 t              # s since recording epoch (convenience copy)
string name            # e.g. liftoff, staging, SECO
string kind            # e.g. imported | derived (timeline sublevel)
string payload_json    # optional JSON payload (parts_died, frame_edges_killed, ...)
"""


def cdr(name: str) -> str:
    """'sensor_msgs/NavSatFix' -> 'sensor_msgs/msg/NavSatFix' (in-code name)."""
    return normalize_msgtype(name)


def ros1(name: str) -> str:
    """'sensor_msgs/msg/NavSatFix' -> 'sensor_msgs/NavSatFix' (on-disk name)."""
    return denormalize_msgtype(name)


def register_msgs(typestore, event_msg=None) -> None:
    """Register every msg/*.msg into an existing rosbags TypeStore.

    `event_msg` overrides the Event definition text (used to read v1 bags that
    predate the optional location fields — see EVENT_V1_MSG)."""
    for name in MSG_NAMES:
        text = event_msg if (name == "Event" and event_msg is not None) else (MSG_DIR / f"{name}.msg").read_text()
        typestore.register(get_types_from_msg(text, cdr(f"missionviz_msgs/{name}")))


def get_typestore(event_v1: bool = False):
    """ROS1-noetic TypeStore (std/sensor/geometry/nav/visualization msgs) + missionviz_msgs.

    `event_v1=True` registers the pre-location Event definition, for reading
    bags written before Event gained `position_kind`/`ephemeris`/`relative`."""
    ts = _rosbags_typestore(Stores.ROS1_NOETIC)
    register_msgs(ts, event_msg=EVENT_V1_MSG if event_v1 else None)
    return ts


def epoch_to_ns(epoch_iso: str) -> int:
    """ISO-8601 UTC (e.g. 2026-01-01T00:00:00Z) -> nanoseconds since Unix epoch."""
    return int(datetime.fromisoformat(epoch_iso.replace("Z", "+00:00")).timestamp() * 1e9)
