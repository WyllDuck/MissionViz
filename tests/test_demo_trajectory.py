"""Contract tests for the committed schema-3.0 (object-based) demo recording.

The demo bag is only ever READ here. Positions of objects are served from
module-generated stored topics under /mviz/position/<id> (declared in
/mviz/meta, linked from the objects via PositionRef records); relative TF
edges live on real /tf/<object> data topics; absolute states on
/ephemeris/<object>.
"""

import numpy as np
import pytest

from missionviz.reader import BagReader
from backend.encode import decode_window, encode_window
from backend.main import DEFAULT_BAG


@pytest.fixture(scope="module")
def recording():
    rec = BagReader(DEFAULT_BAG)
    try:
        yield rec
    finally:
        rec.close()


def test_demo_schema3_catalog(recording):
    cat = recording.catalog
    assert cat["schema_version"] == "3.0-bag"
    assert cat["parse_errors"] == []
    assert len(cat["objects"]) == 13
    topics = {t["path"]: t for t in cat["topics"]}
    assert len(topics) == 73  # 62 user + 11 generated position topics
    assert sum(t["type"] == "ephemeris" for t in topics.values()) == 18   # 9 user + 9 generated
    assert sum(t["type"] == "relative_state" for t in topics.values()) == 7  # 5 user + 2 generated
    # flat catalog: user topics outside /mviz/; generated position topics under
    # /mviz/position/ and flagged
    for path, topic in topics.items():
        if topic.get("generated"):
            assert path.startswith("/mviz/position/")
        else:
            assert not path.startswith("/mviz/")
    # bay/antenna carry no absolute ephemeris or /tf data topic; their
    # position is served from generated /mviz/position/<id> topics (relative_state)
    assert "/ephemeris/electronics_bay" not in topics
    assert "/ephemeris/antenna" not in topics
    assert "/tf/electronics_bay" not in topics
    assert "/tf/antenna" not in topics
    objs = {o["id"]: o for o in cat["objects"]}
    assert objs["electronics_bay"]["position_type"] == "relative_state"
    assert objs["antenna"]["position_type"] == "relative_state"
    assert objs["antenna"]["parent"] == "electronics_bay"  # object tree != TF tree
    assert objs["satellite"]["born"] == 0.0  # onboard before the T+520 separation
    assert objs["satellite"]["parent"] == "kick_stage"
    for oid in ("telecom_net", "electrical_grid"):
        assert objs[oid]["abstract"] is True
        assert objs[oid]["position_topic"] is None
        assert objs[oid]["position_type"] is None


@pytest.mark.parametrize("topic,t,expected,target", [
    ("/tf/booster", 100.0, [0, 0, -18], "booster"),
    ("/tf/booster", 151.5, [0, 0, -18], "booster"),
    ("/tf/fairing_a", 199.5, [3, 0, 4], "fairing_a"),
    ("/tf/fairing_b", 199.5, [-3, 0, 4], "fairing_b"),
    ("/tf/kick_stage", 519.5, [0, 0, -8], "kick_stage"),
    ("/tf/satellite", 100.0, [0, 0, 8], "satellite"),
    ("/tf/satellite", 519.5, [0, 0, 8], "satellite"),
    # electronics_bay has no /tf data topic: its relative position lives in
    # its generated /mviz/position/electronics_bay topic
    ("/mviz/position/electronics_bay", 1000.0, [0, 0, 6], "electronics_bay"),
])
def test_demo_relative_offsets_and_metadata(recording, topic, t, expected, target):
    w = recording.read_window(topic, t, t, 0)
    assert w["count"] == 1
    assert w["ros_type"] == "missionviz_msgs/RelativeState"
    c = w["columns"]
    p = np.array([c["px"][0], c["py"][0], c["pz"][0]])
    assert np.allclose(p, expected, atol=2e-6)
    q = np.array([c["qw"][0], c["qx"][0], c["qy"][0], c["qz"][0]])
    assert abs(np.linalg.norm(q) - 1) < 2e-6
    assert c["reference_id"] == ["vehicle"]
    assert c["target_id"] == [target]
    assert c["frame_id"] == ["vehicle_body"]
    assert c["frame_type"] == [1]


def test_demo_relative_only_antenna(recording):
    objs = {o["id"]: o for o in recording.catalog["objects"]}
    antenna = objs["antenna"]
    assert antenna["parent"] == "electronics_bay"
    assert antenna["position_type"] == "relative_state"
    assert antenna["position_topic"] == "/mviz/position/antenna"
    assert antenna["geometry"]["type_name"] == "cylinder"
    topics = {t["path"] for t in recording.catalog["topics"]}
    assert "/ephemeris/antenna" not in topics and "/tf/antenna" not in topics

    w = recording.read_window("/mviz/position/antenna", 0.0, 6000.0, 0)
    assert w["ros_type"] == "missionviz_msgs/RelativeState"
    assert w["count"] == 6001  # 1 Hz position grid
    c = w["columns"]
    positions = np.column_stack((c["px"], c["py"], c["pz"]))
    assert np.allclose(positions, np.tile([0, 0, 7.5], (6001, 1)), atol=2e-6, rtol=0)
    q = np.column_stack((c["qw"], c["qx"], c["qy"], c["qz"]))
    assert np.allclose(np.linalg.norm(q, axis=1), 1.0, atol=2e-6, rtol=0)
    assert set(c["reference_id"]) == {"vehicle"}
    assert set(c["target_id"]) == {"antenna"}
    assert set(c["frame_id"]) == {"vehicle_body"}
    assert np.unique(c["frame_type"]).tolist() == [1]

    # generated position topics are real stored topics: raw message available
    raw_pos = recording.read_topic_message("/mviz/position/antenna", 1000.0)
    assert 'reference_id: "vehicle"' in raw_pos["text"]
    assert 'target_id: "antenna"' in raw_pos["text"]
    # raw ROS text is available on the real /tf/<object> relative-state topics
    raw = recording.read_topic_message("/tf/booster", 100.0)
    assert 'reference_id: "vehicle"' in raw["text"]
    assert 'target_id: "booster"' in raw["text"]
    assert "orientation:" in raw["text"] and "covariance: [" in raw["text"]


def test_demo_ephemeris_and_wire_version(recording):
    w = recording.read_window("/ephemeris/vehicle", 100.0, 100.0, 0)
    c = w["columns"]
    assert c["frame"] == [1] and c["time_system"] == [0]
    assert c["center_body"] == ["EARTH"] and c["object_id"] == ["vehicle"]
    assert c["frame_id"] == ["ecef"]
    for key in ("x", "y", "z", "vx", "vy", "vz", "ax", "ay", "az"):
        assert np.isfinite(c[key][0])

    w = recording.read_window("/tf/satellite", 0.0, 6000.0, 17)
    body, media_type = encode_window("/tf/satellite", w["ros_type"], w["columns"])
    assert media_type == "application/octet-stream"
    decoded = decode_window(body)
    assert decoded["wire_version"] == 2 and decoded["count"] == 17
    assert len(decoded["columns_data"]["t"]) == 17
    assert len(decoded["columns_data"]["cov35"]) == 17
    assert decoded["string_columns"]["target_id"] == ["satellite"] * 17
