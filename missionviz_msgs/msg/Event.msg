# One mission event. Published one message per event on /mviz/events
# (echo-able with `rostopic echo /mviz/events`).
std_msgs/Header header # header.stamp = event time (absolute)
float64 t              # s since recording epoch (convenience copy)
string name            # e.g. liftoff, staging, SECO
string kind            # e.g. imported | derived (timeline sublevel)
string payload_json    # optional JSON payload (parts_died, frame_edges_killed, ...)
