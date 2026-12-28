"""Isolated trajectory/TF schema, bag writer, reader, and wire-codec tests.

Schema 3.0-bag (object-based): synthetic recordings are written with a FLAT
topic list (free-form paths outside the reserved /mviz/ namespace) plus
objects whose snapshots carry the position; topics are connected to objects
via /mviz/objects/<id>/topics. All bags are written under pytest tmp_path.
"""

import json
import struct
from contextlib import contextmanager
from pathlib import Path

import numpy as np
from rosbags.rosbag1 import Reader

from app.bagstore import BagRecording
from app.encode import decode_window, encode_window
from missionviz_msgs import get_typestore
from missionviz_msgs.bagio import KIND_FOR_ROS_TYPE, ROS_TYPE_FOR_KIND
from missionviz.translator import Rosbag, write_bag
from missionviz_msgs.types import cdr, epoch_to_ns


EPOCH = "2026-01-01T00:00:00Z"
EPHEMERIS = "missionviz_msgs/EphemerisSample"
RELATIVE = "missionviz_msgs/RelativeState"
EPHEMERIS_NUMERIC = (
    "t", "x", "y", "z", "vx", "vy", "vz", "ax", "ay", "az",
    "qw", "qx", "qy", "qz", "wx", "wy", "wz",
    *(f"cov{i}" for i in range(36)), "frame", "time_system",
)
EPHEMERIS_STRINGS = ("frame_id", "center_body", "propagator", "object_id")
RELATIVE_NUMERIC = (
    "t", "px", "py", "pz", "vx", "vy", "vz", "qw", "qx", "qy", "qz", "wx", "wy", "wz",
    *(f"cov{i}" for i in range(36)), "frame_type",
)
RELATIVE_STRINGS = ("frame_id", "reference_id", "target_id")

# HARD GUARD: synthetic bags may only be written under pytest tmp_path, never
# into generator/cases/launch/ (writing there is what clobbered the demo bag).
_DATA_RECORDINGS = (Path(__file__).resolve().parent.parent / "generator" / "cases" / "launch").resolve()


def _check_write_target(path):
    target = Path(path).resolve()
    assert target != _DATA_RECORDINGS and _DATA_RECORDINGS not in target.parents, (
        f"refusing to write a test bag inside {_DATA_RECORDINGS}: {target}")
    return target


def _topic(path, name, kind, series, frame=""):
    times = series["t"]
    return {
        "path": path,
        "name": name,
        "type": kind,
        "units": "",
        "frame": frame,
        "t_start": float(min(times)),
        "t_end": float(max(times)),
        "series": series,
    }


def _write_recording(path, topics, name="trajectory"):
    """Write an object-based (3.0-bag) recording: flat topics + one object
    connected to all of them. `path` must be inside pytest tmp_path."""
    path = _check_write_target(path)
    duration = max((topic["t_end"] for topic in topics), default=0.0)
    rec = {
        "name": name,
        "epoch": EPOCH,
        "duration_s": duration,
        "events": [],
        "segments": [],
        "topics": topics,
        "objects": [{
            "id": "obj", "label": "Object", "parent": "",
            "samples": [{
                "t": 0.0,
                "position": {"type": "ephemeris", "position": [6.4e6, 0.0, 0.0],
                             "frame": 1, "frame_id": "ecef", "object_id": "obj"},
            }],
            "connections": {"t": [0.0], "topics": [[t["path"] for t in topics]]},
        }],
    }
    write_bag(path, rec)
    return path


@contextmanager
def _open_recording(path):
    recording = BagRecording(path)
    try:
        yield recording
    finally:
        recording.close()


def _messages(path, topic):
    typestore = get_typestore()
    with Reader(path) as reader:
        connection = next(c for c in reader.connections if c.topic == topic)
        return [
            typestore.deserialize_ros1(raw, connection.msgtype)
            for _, _, raw in reader.messages(connections=[connection])
        ]


def _binary_header(body):
    header_len = struct.unpack("<I", body[:4])[0]
    return json.loads(body[4:4 + header_len].decode())


def test_message_schema_registration_and_kind_mappings():
    typestore = get_typestore()
    expected_fields = {
        EPHEMERIS: [
            "header", "position", "velocity", "acceleration",
            "orientation", "angular_velocity", "covariance",
            "frame", "time_system",
            "center_body", "propagator", "object_id",
        ],
        RELATIVE: [
            "header", "reference_id", "target_id", "frame_type", "position", "velocity",
            "orientation", "angular_velocity", "covariance",
        ],
    }
    for ros_type, fields in expected_fields.items():
        typename = cdr(ros_type)
        assert [field[0] for field in typestore.fielddefs[typename][1]] == fields
    eph_cls = typestore.types[cdr(EPHEMERIS)]
    rel_cls = typestore.types[cdr(RELATIVE)]
    assert (eph_cls.FRAME_ICRF, eph_cls.FRAME_ECEF, eph_cls.FRAME_TEME) == (0, 1, 2)
    assert (eph_cls.TIME_UTC, eph_cls.TIME_TAI, eph_cls.TIME_GPS) == (0, 1, 2)
    assert (rel_cls.FRAME_RIC, rel_cls.FRAME_BODY) == (0, 1)

    assert ROS_TYPE_FOR_KIND["ephemeris"] == EPHEMERIS
    assert ROS_TYPE_FOR_KIND["relative_state"] == RELATIVE
    assert KIND_FOR_ROS_TYPE[EPHEMERIS] == "ephemeris"
    assert KIND_FOR_ROS_TYPE[RELATIVE] == "relative_state"
    # All legacy display-kind mappings remain present and unchanged.
    assert ROS_TYPE_FOR_KIND["position_lla"] == "sensor_msgs/NavSatFix"
    assert ROS_TYPE_FOR_KIND["quaternion"] == "geometry_msgs/QuaternionStamped"
    assert ROS_TYPE_FOR_KIND["scalar"] == "std_msgs/Float64"
    assert ROS_TYPE_FOR_KIND["text"] == "std_msgs/String"


def test_exact_generic_append_message_roundtrip(tmp_path):
    path = _check_write_target(tmp_path / "exact.bag")
    covariance = [float(i) + 0.25 for i in range(36)]
    with Rosbag(path, epoch=EPOCH) as bag:
        bag.append(
            "/obj/eph", 1.25, msg_type=EPHEMERIS, frame="ICRF",
            fields={
                "position": {"x": 1.0, "y": 2.0, "z": 3.0},
                "velocity": {"x": 4.0, "y": 5.0, "z": 6.0},
                "acceleration": {"x": 7.0, "y": 8.0, "z": 9.0},
                "frame": 2, "time_system": 1,
                "center_body": "Earth", "propagator": "exact", "object_id": "obj-1",
            },
        )
        bag.append(
            "/obj/rel", 2.5, msg_type=RELATIVE, frame="BODY",
            fields={
                "reference_id": "ref", "target_id": "target", "frame_type": 1,
                "position": [1.0, 2.0, 3.0], "velocity": [4.0, 5.0, 6.0],
                "orientation": {"x": 0.1, "y": 0.2, "z": 0.3, "w": 0.4},
                "angular_velocity": [0.7, 0.8, 0.9], "covariance": covariance,
            },
        )

    eph = _messages(path, "/obj/eph")[0]
    assert (eph.position.x, eph.position.y, eph.position.z) == (1.0, 2.0, 3.0)
    assert (eph.velocity.x, eph.velocity.y, eph.velocity.z) == (4.0, 5.0, 6.0)
    assert (eph.acceleration.x, eph.acceleration.y, eph.acceleration.z) == (7.0, 8.0, 9.0)
    assert (eph.frame, eph.time_system) == (2, 1)
    assert (eph.center_body, eph.propagator, eph.object_id) == ("Earth", "exact", "obj-1")
    assert eph.header.frame_id == "ICRF"
    assert eph.header.stamp.sec * 10**9 + eph.header.stamp.nanosec == epoch_to_ns(EPOCH) + 1_250_000_000

    rel = _messages(path, "/obj/rel")[0]
    assert (rel.reference_id, rel.target_id, rel.frame_type) == ("ref", "target", 1)
    assert np.array_equal(rel.position, [1.0, 2.0, 3.0])
    assert np.array_equal(rel.velocity, [4.0, 5.0, 6.0])
    assert (rel.orientation.x, rel.orientation.y, rel.orientation.z, rel.orientation.w) == (0.1, 0.2, 0.3, 0.4)
    assert np.array_equal(rel.angular_velocity, [0.7, 0.8, 0.9])
    assert np.array_equal(rel.covariance, covariance)
    assert rel.header.frame_id == "BODY"
    assert rel.header.stamp.sec * 10**9 + rel.header.stamp.nanosec == epoch_to_ns(EPOCH) + 2_500_000_000


def test_ephemeris_nested_writer_broadcast_defaults_window_and_codec(tmp_path):
    path = tmp_path / "ephemeris.bag"
    n = 5
    position = np.arange(n * 3, dtype=float).reshape(n, 3)
    velocity = position + 100.0
    series = {
        "t": [float(i) for i in range(n)],
        "position": position,
        "velocity": velocity,
        # acceleration is intentionally omitted: it must be zero-filled.
        "frame": 2,  # scalar numeric metadata is broadcast.
        "time_system": [0, 1, 2, 0, 1],
        "center_body": "Earth",
        "propagator": [f"prop-{i}" for i in range(n)],
        # object_id is intentionally omitted: it must be empty.
        "frame_id": [f"frame-{i}" for i in range(n)],
    }
    _write_recording(path, [_topic("/obj/eph", "eph", "ephemeris", series, frame="metadata-frame")])

    messages = _messages(path, "/obj/eph")
    assert len(messages) == n
    for i, msg in enumerate(messages):
        assert np.array_equal([msg.position.x, msg.position.y, msg.position.z], position[i])
        assert np.array_equal([msg.velocity.x, msg.velocity.y, msg.velocity.z], velocity[i])
        assert (msg.acceleration.x, msg.acceleration.y, msg.acceleration.z) == (0.0, 0.0, 0.0)
        # orientation is omitted too: identity quaternion, not the zero quaternion
        assert (msg.orientation.x, msg.orientation.y,
                msg.orientation.z, msg.orientation.w) == (0.0, 0.0, 0.0, 1.0)
        assert msg.frame == 2
        assert msg.time_system == [0, 1, 2, 0, 1][i]
        assert msg.center_body == "Earth"
        assert msg.propagator == f"prop-{i}"
        assert msg.object_id == ""
        assert msg.header.frame_id == f"frame-{i}"

    with _open_recording(path) as recording:
        assert recording.catalog["schema_version"] == "3.0-bag"
        topic = recording.catalog["topics"][0]
        assert topic["path"] == "/obj/eph"
        assert topic["type"] == "ephemeris" and topic["ros_type"] == EPHEMERIS
        window = recording.read_window("/obj/eph", 0.0, 4.0, 3)
        assert window["count"] == n
        assert list(window["columns"]) == list(EPHEMERIS_NUMERIC + EPHEMERIS_STRINGS)
        # Stride selection for five samples and max_points=3 is [0,2,4].
        assert np.array_equal(window["columns"]["t"], [0.0, 2.0, 4.0])
        assert window["columns"]["propagator"] == ["prop-0", "prop-2", "prop-4"]
        assert window["columns"]["frame_id"] == ["frame-0", "frame-2", "frame-4"]
        assert window["columns"]["object_id"] == ["", "", ""]
        body, media_type = encode_window("/obj/eph", window["ros_type"], window["columns"])
        assert media_type == "application/octet-stream"
        raw_header = _binary_header(body)
        assert raw_header["wire_version"] == 2
        assert raw_header["string_columns"]["propagator"] == ["prop-0", "prop-2", "prop-4"]
        assert [c["name"] for c in raw_header["columns"]] == list(EPHEMERIS_NUMERIC)
        assert all(c["dtype"] == "f8" for c in raw_header["columns"])
        decoded = decode_window(body)
        assert decoded["count"] == 3
        assert set(decoded["columns_data"]) == set(EPHEMERIS_NUMERIC)
        assert decoded["string_columns"]["center_body"] == ["Earth", "Earth", "Earth"]
        assert np.array_equal(decoded["columns_data"]["x"], position[[0, 2, 4], 0])

        # Window bounds are inclusive and decimation applies after windowing.
        bounded = recording.read_window("/obj/eph", 1.0, 3.0, 2)
        assert bounded["count"] == 3
        assert np.array_equal(bounded["columns"]["t"], [1.0, 3.0])
        assert bounded["columns"]["propagator"] == ["prop-1", "prop-3"]


def test_relative_state_quaternion_covariance_strings_and_codec(tmp_path):
    path = tmp_path / "relative.bag"
    n = 5
    position = np.arange(n * 3, dtype=float).reshape(n, 3) + 0.5
    velocity = position + 20.0
    angular_velocity = position + 40.0
    # Browser/wire input is [w,x,y,z], deliberately not ROS [x,y,z,w].
    orientation = np.asarray([
        [0.1, 0.2, 0.3, 0.4],
        [0.5, 0.6, 0.7, 0.8],
        [0.9, 1.0, 1.1, 1.2],
        [1.3, 1.4, 1.5, 1.6],
        [1.7, 1.8, 1.9, 2.0],
    ])
    covariance = np.arange(n * 36, dtype=float).reshape(n, 36) + 0.75
    series = {
        "t": [float(i) for i in range(n)],
        "position": position,
        "velocity": velocity,
        "orientation": orientation,
        "angular_velocity": angular_velocity,
        "covariance": covariance,
        "frame_type": [0, 1, 0, 1, 0],
        "reference_id": "reference",
        "target_id": [f"target-{i}" for i in range(n)],
        "frame_id": "body-frame",
    }
    _write_recording(path, [_topic("/obj/rel", "rel", "relative_state", series, frame="metadata-frame")])

    messages = _messages(path, "/obj/rel")
    for i, msg in enumerate(messages):
        assert np.array_equal(msg.position, position[i])
        assert np.array_equal(msg.velocity, velocity[i])
        assert np.array_equal(msg.angular_velocity, angular_velocity[i])
        # ROS serialization order is x,y,z,w; input/wire order is w,x,y,z.
        assert (msg.orientation.w, msg.orientation.x, msg.orientation.y, msg.orientation.z) == tuple(orientation[i])
        assert np.array_equal(msg.covariance, covariance[i])
        assert msg.frame_type == [0, 1, 0, 1, 0][i]
        assert msg.reference_id == "reference"
        assert msg.target_id == f"target-{i}"
        assert msg.header.frame_id == "body-frame"

    with _open_recording(path) as recording:
        assert recording.catalog["schema_version"] == "3.0-bag"
        topic = recording.catalog["topics"][0]
        assert topic["path"] == "/obj/rel"
        assert topic["type"] == "relative_state" and topic["ros_type"] == RELATIVE
        window = recording.read_window("/obj/rel", 0.0, 4.0, 0)
        assert list(window["columns"]) == list(RELATIVE_NUMERIC + RELATIVE_STRINGS)
        assert np.array_equal(window["columns"]["qw"], orientation[:, 0])
        assert np.array_equal(window["columns"]["qx"], orientation[:, 1])
        assert np.array_equal(window["columns"]["qy"], orientation[:, 2])
        assert np.array_equal(window["columns"]["qz"], orientation[:, 3])
        for j in range(36):
            assert np.array_equal(window["columns"][f"cov{j}"], covariance[:, j])
        body, _ = encode_window("/obj/rel", window["ros_type"], window["columns"])
        raw_header = _binary_header(body)
        assert [c["name"] for c in raw_header["columns"]] == list(RELATIVE_NUMERIC)
        assert raw_header["string_columns"] == {
            "frame_id": ["body-frame"] * n,
            "reference_id": ["reference"] * n,
            "target_id": [f"target-{i}" for i in range(n)],
        }
        decoded = decode_window(body)
        assert set(decoded["columns_data"]) == set(RELATIVE_NUMERIC)
        assert decoded["string_columns"]["target_id"] == [f"target-{i}" for i in range(n)]
        for j in range(36):
            assert np.array_equal(decoded["columns_data"][f"cov{j}"], covariance[:, j])

        decimated = recording.read_window("/obj/rel", 0.0, 4.0, 3)
        assert np.array_equal(decimated["columns"]["t"], [0.0, 2.0, 4.0])
        assert decimated["columns"]["target_id"] == ["target-0", "target-2", "target-4"]
        assert np.array_equal(decimated["columns"]["cov35"], covariance[[0, 2, 4], 35])


def test_zero_defaults_and_scalar_metadata_for_both_new_types(tmp_path):
    path = _check_write_target(tmp_path / "defaults.bag")
    with Rosbag(path, epoch=EPOCH) as bag:
        bag.append_series(
            "/obj/eph", EPHEMERIS, t=[0.0, 1.0],
            position=[[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]],
            frame=1, time_system=2, center_body="Earth", frame_id="ICRF",
        )
        bag.append_series(
            "/obj/rel", RELATIVE, t=[0.0, 1.0],
            frame_type=1, reference_id="ref", target_id="target", frame_id="BODY",
        )

    for msg in _messages(path, "/obj/eph"):
        assert (msg.velocity.x, msg.velocity.y, msg.velocity.z) == (0.0, 0.0, 0.0)
        assert (msg.acceleration.x, msg.acceleration.y, msg.acceleration.z) == (0.0, 0.0, 0.0)
        assert (msg.frame, msg.time_system) == (1, 2)
        assert (msg.center_body, msg.propagator, msg.object_id, msg.header.frame_id) == ("Earth", "", "", "ICRF")
    for msg in _messages(path, "/obj/rel"):
        assert np.array_equal(msg.position, np.zeros(3))
        assert np.array_equal(msg.velocity, np.zeros(3))
        assert np.array_equal(msg.angular_velocity, np.zeros(3))
        assert np.array_equal(msg.covariance, np.zeros(36))
        assert (msg.orientation.w, msg.orientation.x, msg.orientation.y, msg.orientation.z) == (0.0, 0.0, 0.0, 0.0)
        assert msg.frame_type == 1
        assert (msg.reference_id, msg.target_id, msg.header.frame_id) == ("ref", "target", "BODY")


def test_diff_detects_topic_type_changes(tmp_path):
    """Same topic path with a different ros_type/kind must show up in the diff
    (schema_version is constant "3.0-bag" now — the clean break removed the
    1.0/2.0 schema versions)."""
    a_path = tmp_path / "a-diff.bag"
    b_path = tmp_path / "b-diff.bag"
    times = [0.0, 1.0]
    _write_recording(a_path, [_topic("/obj/value", "value", "scalar", {"t": times, "v": [1.0, 2.0]})])
    _write_recording(b_path, [_topic("/obj/value", "value", "ephemeris", {
        "t": times, "position": [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]], "frame": 1,
    })])
    with _open_recording(a_path) as a, _open_recording(b_path) as b:
        diff = a.diff(b)
        assert diff["changed"] is True
        assert diff["schema_version"] == ["3.0-bag", "3.0-bag"]
        assert diff["changed_topics"][0]["topic"] == "/obj/value"
        assert diff["changed_topics"][0]["ros_type"] == ["std_msgs/Float64", EPHEMERIS]
        assert diff["changed_topics"][0]["kind"] == ["scalar", "ephemeris"]


def test_legacy_topic_kinds_and_envelopes_remain_compatible(tmp_path):
    """The legacy *topic kinds* (position_lla/quaternion/scalar/text) still
    round-trip under schema 3.0-bag with their original wire formats (binary
    envelope without wire_version for NavSatFix, plain JSON for String).

    What is gone is the legacy *part-based bag structure*: those bags are
    refused (covered by tests/test_objects_schema.py)."""
    path = tmp_path / "legacy-kinds.bag"
    topics = [
        _topic("/obj/position", "position", "position_lla", {
            "t": [0.0, 1.0, 2.0], "lat": [10.0, 11.0, 12.0],
            "lon": [20.0, 21.0, 22.0], "alt": [30.0, 31.0, 32.0],
        }, frame="LLA"),
        _topic("/obj/TF", "TF", "quaternion", {
            "t": [0.0, 1.0, 2.0],
            "q": [[1.0, 0.0, 0.0, 0.0], [0.9, 0.1, 0.0, 0.0], [0.8, 0.2, 0.0, 0.0]],
        }, frame="body"),
        _topic("/obj/speed", "speed", "scalar", {"t": [0.0, 1.0, 2.0], "v": [1.0, 2.0, 3.0]}),
        _topic("/obj/label", "label", "text", {"t": [0.0], "v": ["legacy"]}),
    ]
    _write_recording(path, topics, name="legacy-mini")
    with _open_recording(path) as recording:
        assert recording.catalog["schema_version"] == "3.0-bag"
        assert {topic["type"] for topic in recording.catalog["topics"]} == {
            "position_lla", "quaternion", "scalar", "text",
        }
        position = recording.read_window("/obj/position", 0.0, 2.0, 2)
        assert np.array_equal(position["columns"]["t"], [0.0, 2.0])
        body, media_type = encode_window("/obj/position", position["ros_type"], position["columns"])
        assert media_type == "application/octet-stream"
        assert "string_columns" not in _binary_header(body)
        assert "wire_version" not in _binary_header(body)  # legacy bytes stay unchanged
        decoded = decode_window(body)
        assert decoded["encoding"] == "bin" and decoded["string_columns"] == {}
        assert np.array_equal(decoded["columns_data"]["alt"], [30.0, 32.0])

        text = recording.read_window("/obj/label", 0.0, 2.0, 100)
        body, media_type = encode_window("/obj/label", text["ros_type"], text["columns"])
        assert media_type == "application/json"
        decoded_text = decode_window(body)
        assert decoded_text["encoding"] == "json"
        assert decoded_text["series"] == {"t": [0.0], "v": ["legacy"]}
        assert "columns_data" not in decoded_text
