# Recording metadata, published LATCHED on /mviz/meta (like `rostopic pub -l`).
# This is the `rostopic info` catalog of the whole bag.
std_msgs/Header header
string name            # recording name, e.g. invented-ascent-multipart
string epoch           # ISO-8601 UTC, e.g. 2026-01-01T00:00:00Z
float64 duration_s     # s
missionviz_msgs/Part[] parts
missionviz_msgs/Segment[] segments
missionviz_msgs/TopicInfo[] topics
