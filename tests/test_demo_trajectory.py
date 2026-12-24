"""Contract tests for the committed schema-2 demo recording."""

import numpy as np
import pytest

from app.bagstore import BagRecording
from app.encode import decode_window, encode_window
from app.main import DEFAULT_BAG


@pytest.fixture(scope="module")
def recording():
    rec = BagRecording(DEFAULT_BAG)
    try:
        yield rec
    finally:
        rec.close()


def test_demo_schema2_catalog(recording):
    cat = recording.catalog
    assert cat["schema_version"] == "2.0-bag"
    assert len(cat["parts"]) == 11
    topics = {t["path"]: t for p in cat["parts"] for t in p["topics"]}
    assert len(topics) == 66
    assert sum(t["type"] == "ephemeris" for t in topics.values()) == 9
    assert sum(t["type"] == "relative_state" for t in topics.values()) == 7
    assert "/mviz/electronics_bay/ephemeris" not in topics
    assert "/mviz/antenna/ephemeris" not in topics
    satellite = next(p for p in cat["parts"] if p["id"] == "satellite")
    assert satellite["born"] == 0.0  # onboard before the T+520 separation


@pytest.mark.parametrize("part,t,expected", [
    ("booster", 100.0, [0, 0, -18]),
    ("booster", 151.5, [0, 0, -18]),
    ("fairing_a", 199.5, [3, 0, 4]),
    ("fairing_b", 199.5, [-3, 0, 4]),
    ("kick_stage", 519.5, [0, 0, -8]),
    ("satellite", 100.0, [0, 0, 8]),
    ("satellite", 519.5, [0, 0, 8]),
    ("electronics_bay", 1000.0, [0, 0, 6]),
])
def test_demo_relative_offsets_and_metadata(recording, part, t, expected):
    w = recording.read_window(f"/mviz/{part}/relative_state", t, t, 0)
    assert w["count"] == 1
    c = w["columns"]
    p = np.array([c["px"][0], c["py"][0], c["pz"][0]])
    assert np.allclose(p, expected, atol=2e-6)
    q = np.array([c["qw"][0], c["qx"][0], c["qy"][0], c["qz"][0]])
    assert abs(np.linalg.norm(q) - 1) < 2e-6
    assert c["reference_id"] == ["vehicle"]
    assert c["target_id"] == [part]
    assert c["frame_id"] == ["vehicle_body"]
    assert c["frame_type"] == [1]


def test_demo_tf_only_antenna(recording):
    antenna = next(p for p in recording.catalog["parts"] if p["id"] == "antenna")
    assert antenna["parent"] == "vehicle" and antenna["model"] is None
    assert not any(t["type"] in ("position_lla", "ephemeris") for t in antenna["topics"])

    w = recording.read_window("/mviz/antenna/relative_state", 0.0, 6000.0, 0)
    assert w["count"] == 12001
    c = w["columns"]
    positions = np.column_stack((c["px"], c["py"], c["pz"]))
    assert np.allclose(positions, np.tile([0, 0, 7.5], (12001, 1)), atol=2e-6, rtol=0)
    q = np.column_stack((c["qw"], c["qx"], c["qy"], c["qz"]))
    assert np.allclose(np.linalg.norm(q, axis=1), 1.0, atol=2e-6, rtol=0)
    assert set(c["reference_id"]) == {"vehicle"}
    assert set(c["target_id"]) == {"antenna"}
    assert set(c["frame_id"]) == {"vehicle_body"}
    assert np.unique(c["frame_type"]).tolist() == [1]

    raw = recording.read_topic_message("/mviz/antenna/relative_state", 1000.0)
    assert 'reference_id: "vehicle"' in raw["text"]
    assert 'target_id: "antenna"' in raw["text"]
    assert "orientation:" in raw["text"] and "covariance: [" in raw["text"]


def test_demo_ephemeris_and_wire_version(recording):
    w = recording.read_window("/mviz/vehicle/ephemeris", 100.0, 100.0, 0)
    c = w["columns"]
    assert c["frame"] == [1] and c["time_system"] == [0]
    assert c["center_body"] == ["EARTH"] and c["object_id"] == ["vehicle"]
    assert c["frame_id"] == ["ecef"]
    for key in ("x", "y", "z", "vx", "vy", "vz", "ax", "ay", "az"):
        assert np.isfinite(c[key][0])

    w = recording.read_window("/mviz/satellite/relative_state", 0.0, 6000.0, 17)
    body, media_type = encode_window("/mviz/satellite/relative_state", w["ros_type"], w["columns"])
    assert media_type == "application/octet-stream"
    decoded = decode_window(body)
    assert decoded["wire_version"] == 2 and decoded["count"] == 17
    assert len(decoded["columns_data"]["t"]) == 17
    assert len(decoded["columns_data"]["cov35"]) == 17
    assert decoded["string_columns"]["target_id"] == ["satellite"] * 17
