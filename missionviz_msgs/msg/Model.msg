# 3D model description for a part (rendered as extruded primitives on the globe).
# kind "" means the part has no 3D representation (timeline rows only).
string kind            # rocket | satellite | fairing | boat | building | "" (none)
float64 body_length    # m, along the body axis (rockets, fairings, satellites, boats)
float64 body_radius    # m
float64 nose_length    # m, cone on top of the body
float64 width          # m (buildings)
float64 depth          # m (buildings)
float64 height         # m (buildings)
float64 panel_span     # m, solar panels (satellites)
float64 deck_height     # m (boats)
float64 antenna        # m, antenna mast (buildings)
int32 engines          # engine bells at the base
bool fins
bool legs
