"""missionviz_msgs — ROS1 message package for MissionViz recordings.

A MissionViz recording is a ROS1 .bag file:
  /mviz/meta                  missionviz_msgs/RecordingMeta   (latched catalog)
  /mviz/events                one missionviz_msgs/Event per event
  /mviz/<part>/<topic>        typed series (missionviz_msgs/EphemerisSample,
                              missionviz_msgs/RelativeState, legacy sensor_msgs/NavSatFix,
                              geometry_msgs/QuaternionStamped, std_msgs/Float64, std_msgs/String, ...)

Pure-Python via `rosbags` — no ROS installation needed. See `bagio.py` (writer)
and `types.py` (rosbags TypeStore with these .msg files registered).
"""

from .types import get_typestore, register_msgs, cdr, ros1
from .rosbag import Rosbag, build_msg
from .bagio import write_bag, ROS_TYPE_FOR_KIND, KIND_FOR_ROS_TYPE, META_TOPIC, EVENTS_TOPIC, topic_path, epoch_to_ns

__all__ = [
    "get_typestore", "register_msgs", "cdr", "ros1",
    "Rosbag", "build_msg",
    "write_bag", "ROS_TYPE_FOR_KIND", "KIND_FOR_ROS_TYPE",
    "META_TOPIC", "EVENTS_TOPIC", "topic_path", "epoch_to_ns",
]
