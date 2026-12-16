# Catalog entry for one topic (carried latched inside RecordingMeta, so
# `rostopic list`/`rostopic info`-style metadata rides with the bag itself).
string topic           # full topic path, e.g. /mviz/vehicle/stage2/thrust
string part_id         # owning part
string name            # topic name relative to the part, e.g. stage2/thrust
string ros_type        # ROS1 message type, e.g. sensor_msgs/NavSatFix
string units           # "" or unit; position uses "deg,deg,m"
string frame           # "" | LLA | body | ...
float64 t_start        # s since epoch
float64 t_end
bool const             # constant topic: single sample, zebra row in the UI
int32 max_points       # server-side decimation cap for this topic (0 = default)
string interp          # "" | "step" (sparse: sample only on change)
