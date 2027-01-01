"""Matrix Float64MultiArray and raw ROS-message inspector regression tests.

Schema 3.0-bag: synthetic recordings use a FLAT topic list (free-form paths
outside the reserved /mviz/ namespace) plus objects connected via
/mviz/objects/<id>/topics. All synthetic bags are written under pytest
tmp_path; the committed demo bag is only ever read.
"""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import backend.main as main_module
from missionviz.reader import BagReader
from missionviz.model import (DataTopic, EphemerisPosition, MissionObject,
                              Recording)
from backend.encode import decode_window, encode_window
from missionviz_msgs.bagio import META_TOPIC, OBJECTS_TOPIC, connections_topic
from missionviz.translator import meta_fields, object_fields, write_bag
from missionviz_msgs.matrix import MATRIX_ROS_TYPE

EPOCH = "2026-01-01T00:00:00Z"

# HARD GUARD: synthetic bags may only be written under pytest tmp_path, never
# into generator/cases/launch/ (writing there is what clobbered the demo bag).
_DATA_RECORDINGS = (Path(__file__).resolve().parent.parent / "generator" / "cases" / "launch").resolve()


def _check_write_target(path):
    target = Path(path).resolve()
    assert target != _DATA_RECORDINGS and _DATA_RECORDINGS not in target.parents, (
        f"refusing to write a test bag inside {_DATA_RECORDINGS}: {target}")
    return target


def matrix_recording(path):
    """Write a matrix-topic bag to `path` (pytest tmp_path) and open it.

    Built through the model API: the object's position becomes a generated
    /mviz/position/vehicle topic + PositionRef link (derived at to_dict())."""
    path = _check_write_target(path)
    rec = Recording("matrix-raw-test", EPOCH, 20.0)
    rec.add_topic(DataTopic("/aero/vehicle/Cd", "matrix",
                            {"t": [0.0, 10.0],
                             "v": [
                                 [[0.32, 0.01], [0.01, 0.28]],
                                 [[0.4, 0.02, 0.03]],
                             ],
                             "row_labels": [["x", "y"], ["r"]],
                             "column_labels": [["x", "y"], ["a", "b", "c"]]},
                            name="Cd", units="1", frame="body",
                            t_start=0.0, t_end=10.0, interp="step", max_points=1))
    veh = MissionObject("vehicle", "Vehicle")
    veh.add_snapshot(0.0, position=EphemerisPosition((6.4e6, 0.0, 0.0),
                                                     frame_id="ecef", object_id="vehicle"))
    veh.set_topics(0.0, "/aero/vehicle/Cd")
    rec.add_object(veh)
    write_bag(path, rec.to_dict())
    return BagReader(path)


def test_matrix_roundtrip_catalog_window_envelope_and_labels(tmp_path):
    rec = matrix_recording(tmp_path / "matrix.bag")
    try:
        topic = rec.catalog["topics"][0]
        assert topic["path"] == "/aero/vehicle/Cd"
        assert topic["type"] == "matrix"
        assert topic["ros_type"] == MATRIX_ROS_TYPE

        win = rec.read_window(topic["path"], 0.0, 20.0, 100)
        assert win["count"] == 2
        assert win["columns"]["v"][0] == [[0.32, 0.01], [0.01, 0.28]]
        assert win["columns"]["v"][1] == [[0.4, 0.02, 0.03]]
        assert win["columns"]["row_labels"] == [["x", "y"], ["r"]]
        assert win["columns"]["column_labels"][1] == ["a", "b", "c"]

        body, content_type = encode_window(topic["path"], win["ros_type"], win["columns"])
        assert "json" in content_type
        decoded = decode_window(body)
        assert decoded["encoding"] == "json"
        assert decoded["series"]["v"] == win["columns"]["v"]
        assert decoded["series"]["row_labels"] == [["x", "y"], ["r"]]

        # Decimation selects whole samples; it never flattens a matrix.
        short = rec.read_window(topic["path"], 0.0, 20.0, 1)
        assert short["count"] == 2
        assert len(short["columns"]["t"]) == 1
        assert short["columns"]["v"] == [[[0.32, 0.01], [0.01, 0.28]]]
    finally:
        rec.close()


def test_matrix_append_series_broadcasts_and_validates(tmp_path):
    rec = matrix_recording(tmp_path / "matrix.bag")
    try:
        # The writer helpers are exercised through a second bag with one matrix
        # broadcast over two timestamps and common flat labels.
        from missionviz.translator import Rosbag

        source = {
            "name": "broadcast", "epoch": EPOCH, "duration_s": 2.0,
            "events": [], "segments": [],
            "topics": [{
                "path": "/v/m", "name": "m", "type": "matrix", "units": "1",
                "frame": "body", "t_start": 0.0, "t_end": 1.0, "const": False,
                "interp": "", "max_points": 0,
            }],
            "objects": [{
                "id": "v", "label": "V", "parent": "",
                "samples": [{
                    "t": 0.0,
                    "position": {"type": "ephemeris", "position": [6.4e6, 0.0, 0.0],
                                 "frame": 1, "frame_id": "ecef", "object_id": "v"},
                }],
                "connections": {"t": [0.0], "topics": [["/v/m"]]},
            }],
        }
        path = _check_write_target(tmp_path / "broadcast.bag")
        with Rosbag(path, epoch=source["epoch"]) as bag:
            bag.append(META_TOPIC, 0.0, latching=True, msg_type="missionviz_msgs/RecordingMeta",
                       fields=meta_fields(source))
            for obj in source["objects"]:
                for s in obj["samples"]:
                    bag.append(OBJECTS_TOPIC, float(s["t"]), msg_type="missionviz_msgs/Object",
                               fields=object_fields(obj, s))
                conn = obj.get("connections")
                if conn:
                    for t, paths in zip(conn["t"], conn["topics"]):
                        bag.append(connections_topic(obj["id"]), float(t),
                                   msg_type="missionviz_msgs/TopicList",
                                   fields={"topics": list(paths)})
            bag.append_series("/v/m", MATRIX_ROS_TYPE, t=[0.0, 1.0],
                              v=[[1.0, 2.0], [3.0, 4.0]],
                              row_labels=["r0", "r1"], column_labels=["c0", "c1"])
        broadcast = BagReader(path)
        try:
            win = broadcast.read_window("/v/m", 0.0, 2.0, 10)
            assert win["columns"]["v"] == [
                [[1.0, 2.0], [3.0, 4.0]],
                [[1.0, 2.0], [3.0, 4.0]],
            ]
            assert win["columns"]["row_labels"] == [["r0", "r1"], ["r0", "r1"]]
        finally:
            broadcast.close()
    finally:
        rec.close()


def test_matrix_nonfinite_values_are_strict_json_strings():
    columns = {
        "t": [0.0],
        "v": [[[float("nan"), float("inf")], [float("-inf"), 1.0]]],
        "row_labels": [["r0", "r1"]],
        "column_labels": [["c0", "c1"]],
    }
    body, _ = encode_window("/v/m", MATRIX_ROS_TYPE, columns)
    decoded = json.loads(body)
    assert decoded["series"]["v"] == [[["nan", "inf"], ["-inf", 1.0]]]
    assert b"NaN" not in body and b"Infinity" not in body


def test_raw_text_and_exact_single_message_for_matrix(tmp_path):
    rec = matrix_recording(tmp_path / "matrix.bag")
    try:
        full = rec.read_topic_text("/aero/vehicle/Cd")
        assert full["count"] == 2
        assert full["ros_type"] == MATRIX_ROS_TYPE
        assert "layout:" in full["text"] and "dim:" in full["text"]
        assert "mviz-row-labels" in full["text"]
        assert "data: [0.32, 0.01, 0.01, 0.28]" in full["text"]
        assert "data: [0.4, 0.02, 0.03]" in full["text"]

        first = rec.read_topic_message("/aero/vehicle/Cd", 0.0)
        second = rec.read_topic_message("/aero/vehicle/Cd", 10.0)
        assert first["t"] == 0.0 and second["t"] == 10.0
        assert first["text"] != second["text"]
        assert "0.32" in first["text"] and "0.4" in second["text"]
        with pytest.raises(KeyError):
            rec.read_topic_message("/aero/vehicle/Cd", 5.0)
        with pytest.raises(KeyError):
            rec.read_topic_text("/aero/vehicle/missing")
    finally:
        rec.close()


def test_raw_http_routes_and_errors(tmp_path):
    rec = matrix_recording(tmp_path / "matrix.bag")
    previous = main_module.RECORDING
    main_module.RECORDING = rec
    main_module.CACHE.clear()
    try:
        client = TestClient(main_module.app)
        full = client.get("/api/topic-text/aero/vehicle/Cd")
        assert full.status_code == 200, full.text
        assert full.json()["count"] == 2
        window = client.get("/api/topics/aero/vehicle/Cd", params={"max_points": 1})
        assert window.status_code == 200
        assert len(decode_window(window.content)["series"]["t"]) == 1
        assert full.json()["count"] == 2  # raw inspection ignores max_points

        one = client.get("/api/topic-message/aero/vehicle/Cd", params={"t": 10.0})
        assert one.status_code == 200, one.text
        assert one.json()["t"] == 10.0
        assert "0.4" in one.json()["text"]

        assert client.get("/api/topic-text/aero/vehicle/missing").status_code == 404
        assert client.get("/api/topic-message/aero/vehicle/Cd", params={"t": 5.0}).status_code == 404
        assert client.get("/api/topic-message/aero/vehicle/Cd", params={"t": "nan"}).status_code == 400
        # the PositionRef link stream and the generated position topic are real
        # stored streams: raw text/message inspection works on both
        assert client.get("/api/topic-text/mviz/objects/vehicle/position").status_code == 200
        assert client.get("/api/topic-message/mviz/objects/vehicle/position", params={"t": 0.0}).status_code == 200
        assert client.get("/api/topic-text/mviz/position/vehicle").status_code == 200
        # the window endpoint serves the generated topic (not the link stream)
        assert client.get("/api/topics/mviz/position/vehicle").status_code == 200
        assert client.get("/api/topics/mviz/objects/vehicle/position").status_code == 404
    finally:
        main_module.RECORDING = previous
        main_module.CACHE.clear()
        rec.close()


def test_committed_demo_has_labeled_matrix_constants():
    rec = BagReader(main_module.DEFAULT_BAG)
    try:
        topics = {t["path"]: t for t in rec.catalog["topics"]}
        vehicle = next(o for o in rec.catalog["objects"] if o["id"] == "vehicle")
        expected = {
            "/aero/vehicle/Cd": [
                [0.32, 0.01, 0.0],
                [0.01, 0.28, 0.02],
                [0.0, 0.02, 0.24],
            ],
            "/aero/vehicle/Cm": [
                [-0.05, 0.002, 0.0],
                [0.001, -0.04, 0.002],
                [0.0, 0.001, -0.03],
            ],
        }
        for path, matrix in expected.items():
            topic = topics[path]
            assert topic["type"] == "matrix" and topic["const"] is True
            assert topic["frame"] == "body"
            assert path in vehicle["topics"]  # connected to the vehicle object
            win = rec.read_window(path, 0.0, rec.duration_s, 10)
            assert win["columns"]["v"] == [matrix]
            assert win["columns"]["row_labels"] == [["x", "y", "z"]]
            assert win["columns"]["column_labels"] == [["x", "y", "z"]]
    finally:
        rec.close()


def test_committed_demo_raw_inspection_and_decimation():
    rec = BagReader(main_module.DEFAULT_BAG)
    try:
        topics = {t["path"]: t for t in rec.catalog["topics"]}
        status = topics["/status/electronics_bay/status"]
        assert status["max_points"] == 4
        full = rec.read_topic_text(status["path"])
        assert full["count"] == 6
        assert 'data: "staging confirmed; booster link lost"' in full["text"]
        assert 'data: "orbit checkout complete; all systems nominal"' in full["text"]

        win = rec.read_window(status["path"], 0.0, rec.duration_s, status["max_points"])
        assert win["count"] == 6  # raw count is retained in the response metadata
        assert list(win["columns"]["t"]) == [0.0, 35.5, 200.0, 600.0]
        assert len(win["columns"]["v"]) == 4
        one = rec.read_topic_message(status["path"], 152.0)
        assert one["t"] == 152.0
        assert 'data: "staging confirmed; booster link lost"' in one["text"]
        with pytest.raises(KeyError):
            rec.read_topic_message(status["path"], 151.0)

        # reserved metadata streams are inspectable too
        assert rec.read_topic_text("/mviz/meta")["count"] == 1
        assert rec.read_topic_text("/mviz/events")["count"] == 13
        assert rec.read_topic_text("/mviz/objects")["count"] > 0
    finally:
        rec.close()


def test_raw_text_existing_nested_ros_types():
    rec = BagReader(main_module.DEFAULT_BAG)
    try:
        # EphemerisSample data topic (absolute ECEF state)
        position = rec.read_topic_message("/ephemeris/vehicle", 0.0)
        assert "header:" in position["text"]
        assert "stamp:" in position["text"]
        assert 'frame_id: "ecef"' in position["text"]
        assert "position:" in position["text"]
        assert 'center_body: "EARTH"' in position["text"]
        assert 'object_id: "vehicle"' in position["text"]

        tf0 = rec.read_topic_message("/attitude/vehicle", 100.0)
        tf1 = rec.read_topic_message("/attitude/vehicle", 100.5)
        assert "quaternion:" in tf0["text"]
        assert "w:" in tf0["text"] and "x:" in tf0["text"]
        assert tf0["text"] != tf1["text"]

        name = rec.read_topic_text("/status/satellite/name")
        assert name["count"] == 1
        assert 'data: "SAT-7"' in name["text"]

        # the PositionRef link stream is a real stored stream: inspectable
        links = rec.read_topic_text("/mviz/objects/vehicle/position")
        assert links["ros_type"] == "missionviz_msgs/PositionRef"
        assert 'topic: "/mviz/position/vehicle"' in links["text"]
        # and the generated position topic has a full raw message stream
        gen = rec.read_topic_text("/mviz/position/vehicle")
        assert gen["count"] == 6001 and gen["ros_type"] == "missionviz_msgs/EphemerisSample"
    finally:
        rec.close()
