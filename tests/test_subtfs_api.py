"""Sub-TF tests against the backend (schema 3.0-bag, TF reorganization).

Sub-TFs are frames with NO object of their own: generated stored topics under
/mviz/tf/<name> (global namespace), connected to an object through its topics
list. The catalog flags generated TF topics "tf": "main" | "sub" and lists each
object's sub-TFs in objects[].sub_tfs. The windowed topic endpoint serves
sub-TF series like any other topic.

SAFETY: every synthetic bag is written under pytest tmp_path only.
"""

from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend import main as main_mod
from backend.encode import decode_window
from missionviz.reader import BagReader
from missionviz.model import (DataTopic, EphemerisPosition, MissionObject,
                              Recording, RelativePosition, State)
from missionviz.translator import write_bag

client = TestClient(app)

EPOCH = "2026-01-01T00:00:00Z"


def _heatshield_rec():
    """Vehicle (ephemeris main TF) + heatshield (relative main TF, ejected
    mid-recording -> second ephemeris segment, deactivated at impact) with
    temperature + pressure sensor sub-TFs and one measurement topic."""
    rec = Recording("heatshield-ejection", EPOCH, 600.0)
    veh = MissionObject("vehicle", "Vehicle")
    veh.add_snapshot(0.0, position=EphemerisPosition((6.4e6, 0.0, 0.0),
                                                     object_id="vehicle"))
    rec.add_object(veh)
    shield = MissionObject("heatshield", "Heatshield", parent="vehicle")
    shield.add_snapshot(0.0, position=RelativePosition("vehicle", "heatshield",
                                                       (0.0, 0.0, 2.0)))
    shield.add_snapshot(300.0, position=EphemerisPosition((6.41e6, 0.0, 0.0),
                                                         object_id="heatshield"))
    shield.add_snapshot(480.0, state=State.DEACTIVATED)
    rec.add_object(shield)
    shield.add_tf("temp_sensor", RelativePosition("heatshield", "temp_sensor",
                                                  (0.5, 0.0, 0.0)))
    shield.add_tf("pressure_sensor",
                  [(0.0, RelativePosition("heatshield", "pressure_sensor",
                                          (0.0, 0.5, 0.0))),
                   (300.0, RelativePosition("heatshield", "pressure_sensor",
                                            (0.0, 0.6, 0.0)))],
                  t_start=0.0, t_end=480.0)
    rec.add_topic(DataTopic("/sensors/heatshield/temperature", "scalar",
                            {"t": [0.0, 300.0], "v": [20.0, 1500.0]}))
    shield.connect(0.0, "/sensors/heatshield/temperature")
    return rec


@contextmanager
def _recording_at(path):
    """Point the app at a tmp_path bag; restore the previous recording after."""
    previous = main_mod.RECORDING
    main_mod.RECORDING = BagReader(path)
    main_mod.CACHE.clear()
    try:
        yield main_mod.RECORDING
    finally:
        if main_mod.RECORDING is not previous:
            main_mod.RECORDING.close()
        main_mod.RECORDING = previous
        main_mod.CACHE.clear()
        main_mod.WATCHER.reset_baseline()


def _write(path, rec):
    assert "tmp_path" in str(path) or "/tmp" in str(path), "refusing non-tmp write"
    write_bag(path, rec.to_dict())
    return path


def test_catalog_marks_main_and_sub_tfs(tmp_path):
    bag = BagReader(_write(tmp_path / "t.bag", _heatshield_rec()))
    try:
        cat = bag.catalog
        assert cat["parse_errors"] == []
        tf = {t["path"]: t for t in cat["topics"] if t["path"].startswith("/mviz/tf/")}
        assert tf["/mviz/tf/vehicle"]["tf"] == "main"
        assert tf["/mviz/tf/heatshield"]["tf"] == "main"
        assert tf["/mviz/tf/heatshield/2"]["tf"] == "main"
        assert tf["/mviz/tf/temp_sensor"]["tf"] == "sub"
        assert tf["/mviz/tf/pressure_sensor"]["tf"] == "sub"
        assert all(t["generated"] for t in tf.values())
        # sub-TF topics carry full TopicInfo like any other topic
        assert tf["/mviz/tf/temp_sensor"]["type"] == "relative_state"
        shield = next(o for o in cat["objects"] if o["id"] == "heatshield")
        assert {s["name"] for s in shield["sub_tfs"]} == {"temp_sensor", "pressure_sensor"}
        assert {s["path"] for s in shield["sub_tfs"]} == {
            "/mviz/tf/temp_sensor", "/mviz/tf/pressure_sensor"}
        # main-TF fields use the tf_* names
        assert shield["tf_topic"] == "/mviz/tf/heatshield"
        assert [s["topic"] for s in shield["tf_segments"]] == [
            "/mviz/tf/heatshield", "/mviz/tf/heatshield/2"]
        assert shield["tf_type"] == "relative_state"
        veh = next(o for o in cat["objects"] if o["id"] == "vehicle")
        assert "sub_tfs" not in veh
        assert veh["tf_topic"] == "/mviz/tf/vehicle"
    finally:
        bag.close()


def test_subtf_series_served_through_windowed_endpoint(tmp_path):
    path = _write(tmp_path / "t.bag", _heatshield_rec())
    with _recording_at(path):
        r = client.get("/api/recording")
        assert r.status_code == 200, r.text
        cat = r.json()
        shield = next(o for o in cat["objects"] if o["id"] == "heatshield")
        assert {s["name"] for s in shield.get("sub_tfs", [])} == {
            "temp_sensor", "pressure_sensor"}
        flags = {t["path"]: t.get("tf") for t in cat["topics"]}
        assert flags["/mviz/tf/temp_sensor"] == "sub"
        assert flags["/mviz/tf/vehicle"] == "main"

        r = client.get("/api/topics/mviz/tf/temp_sensor",
                       params={"t0": 0, "t1": 600, "max_points": 100})
        assert r.status_code == 200, r.text
        win = decode_window(r.content)
        assert win["ros_type"] == "missionviz_msgs/RelativeState"
        # one static sample; reference/target identity rides in string columns
        assert list(win["columns_data"]["t"]) == [0.0]
        assert list(win["columns_data"]["px"]) == [0.5]
        assert win["string_columns"]["target_id"] == ["temp_sensor"]
        assert win["string_columns"]["reference_id"] == ["heatshield"]

        r = client.get("/api/topics/mviz/tf/pressure_sensor",
                       params={"t0": 0, "t1": 600, "max_points": 100})
        assert r.status_code == 200, r.text
        win = decode_window(r.content)
        assert len(win["columns_data"]["t"]) == 2  # two samples (0 and 300)

        # main TF of the ejected heatshield: two segments, both served
        for seg in ("/mviz/tf/heatshield", "/mviz/tf/heatshield/2"):
            r = client.get(f"/api/topics/{seg.lstrip('/')}",
                           params={"t0": 0, "t1": 600, "max_points": 100})
            assert r.status_code == 200, r.text


def test_main_tf_cannot_be_connected_as_subtf(tmp_path):
    """Connecting another object's main TF via a topics list is a user error:
    reported in plain text, the connection ignored."""
    rec = _heatshield_rec()
    veh = next(o for o in rec.objects if o.id == "vehicle")
    veh.connect(10.0, "/mviz/tf/heatshield")  # heatshield's MAIN tf
    bag = BagReader(_write(tmp_path / "t.bag", rec))
    try:
        errs = bag.catalog["parse_errors"]
        assert any("is the main TF of object 'heatshield'" in e for e in errs)
        veh_cat = next(o for o in bag.catalog["objects"] if o["id"] == "vehicle")
        connected = {p for paths in veh_cat["connections"]["topics"] for p in paths}
        assert "/mviz/tf/heatshield" not in connected
    finally:
        bag.close()


def test_roundtrip_byte_identical_with_subtfs(tmp_path):
    from missionviz import read_bag
    path = _write(tmp_path / "t.bag", _heatshield_rec())
    d = read_bag(path)
    out = tmp_path / "t2.bag"
    write_bag(out, d)
    assert out.read_bytes() == path.read_bytes()
