"""Matrix Float64MultiArray and raw ROS-message inspector regression tests."""

import json

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.bagstore import BagRecording
from app.encode import decode_window, encode_window
from missionviz_msgs.bagio import write_bag
from missionviz_msgs.matrix import MATRIX_ROS_TYPE


def matrix_recording(path):
    rec = {
        "name": "matrix-raw-test",
        "epoch": "2026-01-01T00:00:00Z",
        "duration_s": 20.0,
        "events": [],
        "segments": [],
        "parts": [{
            "id": "vehicle", "label": "Vehicle", "parent": None,
            "born": 0.0, "died": None, "model": None,
            "topics": [{
                "name": "aero/Cd", "type": "matrix", "units": "1", "frame": "body",
                "t_start": 0.0, "t_end": 10.0, "const": False, "interp": "step", "max_points": 1,
                "series": {
                    "t": [0.0, 10.0],
                    "v": [
                        [[0.32, 0.01], [0.01, 0.28]],
                        [[0.4, 0.02, 0.03]],
                    ],
                    "row_labels": [["x", "y"], ["r"]],
                    "column_labels": [["x", "y"], ["a", "b", "c"]],
                },
            }],
        }],
    }
    write_bag(path, rec)
    return BagRecording(path)


def test_matrix_roundtrip_catalog_window_envelope_and_labels(tmp_path):
    rec = matrix_recording(tmp_path / "matrix.bag")
    try:
        topic = rec.catalog["parts"][0]["topics"][0]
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
        from missionviz_msgs.rosbag import Rosbag
        from missionviz_msgs.bagio import META_TOPIC, meta_fields

        source = {
            "name": "broadcast", "epoch": "2026-01-01T00:00:00Z", "duration_s": 2.0,
            "events": [], "segments": [],
            "parts": [{"id": "v", "label": "V", "parent": None, "born": 0.0, "died": None,
                       "model": None, "topics": []}],
        }
        path = tmp_path / "broadcast.bag"
        with Rosbag(path, epoch=source["epoch"]) as bag:
            bag.append(META_TOPIC, 0.0, latching=True, msg_type="missionviz_msgs/RecordingMeta",
                       fields=meta_fields(source))
            bag.append_series("/mviz/v/m", MATRIX_ROS_TYPE, t=[0.0, 1.0],
                              v=[[1.0, 2.0], [3.0, 4.0]],
                              row_labels=["r0", "r1"], column_labels=["c0", "c1"])
        broadcast = BagRecording(path)
        try:
            win = broadcast.read_window("/mviz/v/m", 0.0, 2.0, 10)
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
    body, _ = encode_window("/mviz/v/m", MATRIX_ROS_TYPE, columns)
    decoded = json.loads(body)
    assert decoded["series"]["v"] == [[["nan", "inf"], ["-inf", 1.0]]]
    assert b"NaN" not in body and b"Infinity" not in body


def test_raw_text_and_exact_single_message_for_matrix(tmp_path):
    rec = matrix_recording(tmp_path / "matrix.bag")
    try:
        full = rec.read_topic_text("/mviz/vehicle/aero/Cd")
        assert full["count"] == 2
        assert full["ros_type"] == MATRIX_ROS_TYPE
        assert "layout:" in full["text"] and "dim:" in full["text"]
        assert "mviz-row-labels" in full["text"]
        assert "data: [0.32, 0.01, 0.01, 0.28]" in full["text"]
        assert "data: [0.4, 0.02, 0.03]" in full["text"]

        first = rec.read_topic_message("/mviz/vehicle/aero/Cd", 0.0)
        second = rec.read_topic_message("/mviz/vehicle/aero/Cd", 10.0)
        assert first["t"] == 0.0 and second["t"] == 10.0
        assert first["text"] != second["text"]
        assert "0.32" in first["text"] and "0.4" in second["text"]
        with pytest.raises(KeyError):
            rec.read_topic_message("/mviz/vehicle/aero/Cd", 5.0)
        with pytest.raises(KeyError):
            rec.read_topic_text("/mviz/vehicle/missing")
    finally:
        rec.close()


def test_raw_http_routes_and_errors(tmp_path):
    rec = matrix_recording(tmp_path / "matrix.bag")
    previous = main_module.RECORDING
    main_module.RECORDING = rec
    main_module.CACHE.clear()
    try:
        client = TestClient(main_module.app)
        full = client.get("/api/topic-text/mviz/vehicle/aero/Cd")
        assert full.status_code == 200, full.text
        assert full.json()["count"] == 2
        window = client.get("/api/topics/mviz/vehicle/aero/Cd", params={"max_points": 1})
        assert window.status_code == 200
        assert len(decode_window(window.content)["series"]["t"]) == 1
        assert full.json()["count"] == 2  # raw inspection ignores max_points

        one = client.get("/api/topic-message/mviz/vehicle/aero/Cd", params={"t": 10.0})
        assert one.status_code == 200, one.text
        assert one.json()["t"] == 10.0
        assert "0.4" in one.json()["text"]

        assert client.get("/api/topic-text/mviz/vehicle/missing").status_code == 404
        assert client.get("/api/topic-message/mviz/vehicle/aero/Cd", params={"t": 5.0}).status_code == 404
        assert client.get("/api/topic-message/mviz/vehicle/aero/Cd", params={"t": "nan"}).status_code == 400
    finally:
        main_module.RECORDING = previous
        main_module.CACHE.clear()
        rec.close()


def test_committed_demo_has_labeled_matrix_constants():
    rec = BagRecording(main_module.DEFAULT_BAG)
    try:
        part = next(p for p in rec.catalog["parts"] if p["id"] == "vehicle")
        expected = {
            "aero/Cd": [
                [0.32, 0.01, 0.0],
                [0.01, 0.28, 0.02],
                [0.0, 0.02, 0.24],
            ],
            "aero/Cm": [
                [-0.05, 0.002, 0.0],
                [0.001, -0.04, 0.002],
                [0.0, 0.001, -0.03],
            ],
        }
        for name, matrix in expected.items():
            topic = next(t for t in part["topics"] if t["name"] == name)
            assert topic["type"] == "matrix" and topic["const"] is True
            assert topic["frame"] == "body"
            win = rec.read_window(topic["path"], 0.0, rec.duration_s, 10)
            assert win["columns"]["v"] == [matrix]
            assert win["columns"]["row_labels"] == [["x", "y", "z"]]
            assert win["columns"]["column_labels"] == [["x", "y", "z"]]
    finally:
        rec.close()


def test_committed_demo_raw_inspection_and_decimation():
    rec = BagRecording(main_module.DEFAULT_BAG)
    try:
        part = next(p for p in rec.catalog["parts"] if p["id"] == "electronics_bay")
        status = next(t for t in part["topics"] if t["name"] == "status")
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

        assert rec.read_topic_text("/mviz/meta")["count"] == 1
        assert rec.read_topic_text("/mviz/events")["count"] == 13
    finally:
        rec.close()


def test_raw_text_existing_nested_ros_types():
    rec = BagRecording(main_module.DEFAULT_BAG)
    try:
        position = rec.read_topic_message("/mviz/vehicle/position", 0.0)
        assert "header:" in position["text"]
        assert "stamp:" in position["text"]
        assert "frame_id:" in position["text"]
        assert "latitude: 0.0" in position["text"]
        assert "position_covariance: [" in position["text"]

        tf0 = rec.read_topic_message("/mviz/vehicle/TF", 0.0)
        tf1 = rec.read_topic_message("/mviz/vehicle/TF", 0.5)
        assert "quaternion:" in tf0["text"]
        assert "w:" in tf0["text"] and "x:" in tf0["text"]
        assert tf0["text"] != tf1["text"]

        name = rec.read_topic_text("/mviz/satellite/name")
        assert name["count"] == 1
        assert 'data: "SAT-7"' in name["text"]
    finally:
        rec.close()
