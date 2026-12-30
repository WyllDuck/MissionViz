"""Schema 3.0-bag (object-based) tests: writer -> reader round trip, object
tree, topic connections (shared topics), virtual position topics, parse-error
reporting, and format guards. Uses synthetic bags, not the demo."""


import pytest

from missionviz.reader import BagReader
from backend.encode import decode_window, encode_window
from missionviz_msgs.bagio import OBJECTS_TOPIC, connections_topic, position_topic
from missionviz.translator import write_bag, Rosbag, cdr
from missionviz_msgs.types import get_typestore

EPOCH = "2026-01-01T00:00:00Z"


def base_rec():
    """A minimal valid schema-3.0 recording dict."""
    return {
        "name": "t", "epoch": EPOCH, "duration_s": 100.0,
        "segments": [{"name": "s1", "t_start": 0.0, "t_end": 50.0}],
        "events": [{"t": 10.0, "name": "ev", "kind": "imported",
                   "shape": "circle", "color": "#ff9500"}],
        "topics": [
            {"path": "/propulsion/thrust", "name": "thrust", "type": "scalar", "units": "N",
             "frame": "", "t_start": 0.0, "t_end": 100.0,
             "series": {"t": [0.0, 50.0, 100.0], "v": [0.0, 2.2e6, 0.0]},
             "idle": [[0.0, 50.0]]},
            {"path": "/telecom/link", "name": "link", "type": "scalar", "units": "dB",
             "frame": "", "t_start": 0.0, "t_end": 100.0,
             "series": {"t": [0.0, 100.0], "v": [-80.0, -75.0]}},
        ],
        "objects": [
            {"id": "vehicle", "label": "Vehicle", "parent": "",
             "samples": [
                 {"t": 0.0,
                  "position": {"type": "ephemeris", "position": [6.4e6, 0.0, 0.0],
                               "velocity": [0.0, 7500.0, 0.0], "frame": 1,
                               "frame_id": "ecef", "object_id": "vehicle"},
                  "geometry": {"type": "cylinder", "scale": [2.0, 2.0, 20.0],
                               "color": [0.8, 0.8, 0.9, 1.0]}},
                 {"t": 50.0,
                  "position": {"type": "ephemeris", "position": [6.5e6, 1.0e5, 0.0],
                               "velocity": [0.0, 7600.0, 0.0], "frame": 1,
                               "frame_id": "ecef", "object_id": "vehicle"}},
                 {"t": 80.0, "state": 1},
             ],
             "connections": {"t": [0.0], "topics": [["/propulsion/thrust", "/telecom/link"]]}},
            {"id": "ground", "label": "Ground", "parent": "",
             "samples": [{"t": 0.0,
                          "position": {"type": "ephemeris", "position": [6.3e6, 1.0e5, 0.0],
                                       "frame": 1, "frame_id": "ecef"},
                          "geometry": {"type": "cube", "scale": [5.0, 5.0, 3.0]}}],
             "connections": {"t": [0.0], "topics": [["/telecom/link"]]}},
            {"id": "net", "label": "Network", "parent": "vehicle",
             "samples": [{"t": 0.0}],  # abstract: no position
             "connections": {"t": [0.0], "topics": [["/telecom/link"]]}},
        ],
    }


def write(tmp_path, rec, name="t.bag"):
    path = tmp_path / name
    write_bag(str(path), rec)
    return path


# ---------------- round trip ----------------

def test_catalog_shape(tmp_path):
    bag = BagReader(write(tmp_path, base_rec()))
    cat = bag.catalog
    assert cat["schema_version"] == "3.0-bag"
    assert [t["path"] for t in cat["topics"]] == ["/propulsion/thrust", "/telecom/link"]
    assert cat["parse_errors"] == []
    assert cat["events"][0]["shape"] == "circle"
    assert cat["events"][0]["color"] == "#ff9500"
    topics = {t["path"]: t for t in cat["topics"]}
    assert topics["/propulsion/thrust"]["idle"] == [[0.0, 50.0]]
    assert "idle" not in topics["/telecom/link"]
    objs = {o["id"]: o for o in cat["objects"]}
    assert set(objs) == {"vehicle", "ground", "net"}
    veh = objs["vehicle"]
    assert veh["parent"] is None and veh["born"] == 0.0 and veh["died"] == 80.0
    assert veh["state"] == "deactivated" and veh["abstract"] is False
    assert veh["position_topic"] == "/mviz/objects/vehicle/position"
    assert veh["position_type"] == "ephemeris"
    assert veh["geometry"]["type_name"] == "cylinder"
    assert veh["geometry"]["scale"] == [2.0, 2.0, 20.0]
    assert veh["topics"] == ["/propulsion/thrust", "/telecom/link"]
    # abstract object: no position, object-tree parent kept
    net = objs["net"]
    assert net["abstract"] is True and net["position_topic"] is None
    assert net["parent"] == "vehicle"
    # shared topic: /telecom/link connected to three objects
    assert objs["ground"]["topics"] == ["/telecom/link"]
    assert net["topics"] == ["/telecom/link"]
    bag.close()


def test_virtual_position_topic_window(tmp_path):
    bag = BagReader(write(tmp_path, base_rec()))
    w = bag.read_window("/mviz/objects/vehicle/position", 0.0, 100.0, 2000)
    assert w["ros_type"] == "missionviz_msgs/EphemerisSample"
    assert w["count"] == 2
    assert list(w["columns"]["x"]) == [6.4e6, 6.5e6]
    assert w["columns"]["frame_id"] == ["ecef", "ecef"]
    # windowing + decimation apply to virtual topics too
    w2 = bag.read_window("/mviz/objects/vehicle/position", 40.0, 100.0, 2000)
    assert w2["count"] == 1 and list(w2["columns"]["x"]) == [6.5e6]
    w3 = bag.read_window("/mviz/objects/vehicle/position", 0.0, 100.0, 1)
    assert w3["count"] == 1
    # unknown virtual topic -> KeyError
    with pytest.raises(KeyError):
        bag.read_window("/mviz/objects/ghost/position", 0.0, 100.0, 2000)
    bag.close()


def test_virtual_position_encodes_like_real_topic(tmp_path):
    bag = BagReader(write(tmp_path, base_rec()))
    w = bag.read_window("/mviz/objects/vehicle/position", 0.0, 100.0, 2000)
    body, ctype = encode_window("/mviz/objects/vehicle/position", w["ros_type"], w["columns"])
    assert ctype == "application/octet-stream"
    dec = decode_window(body)
    assert dec["ros_type"] == "missionviz_msgs/EphemerisSample"
    names = [c["name"] for c in dec["columns"]]
    assert names[:4] == ["t", "x", "y", "z"]
    assert dec["string_columns"]["frame_id"] == ["ecef", "ecef"]
    bag.close()


def test_relative_position_object(tmp_path):
    rec = base_rec()
    rec["objects"].append({
        "id": "bay", "label": "Bay", "parent": "vehicle",
        "samples": [{"t": 0.0, "position": {
            "type": "relative", "reference_id": "vehicle", "target_id": "bay",
            "frame_type": 1, "position": [0.0, 0.0, 6.0],
            "orientation": [1.0, 0.0, 0.0, 0.0], "frame_id": "vehicle_body"}}],
    })
    bag = BagReader(write(tmp_path, rec))
    obj = next(o for o in bag.catalog["objects"] if o["id"] == "bay")
    assert obj["position_type"] == "relative_state"
    assert obj["abstract"] is False
    w = bag.read_window("/mviz/objects/bay/position", 0.0, 100.0, 2000)
    assert w["ros_type"] == "missionviz_msgs/RelativeState"
    assert w["columns"]["reference_id"] == ["vehicle"]
    assert w["columns"]["target_id"] == ["bay"]
    assert list(w["columns"]["pz"]) == [6.0]
    bag.close()


def test_connections_time_series_preserved(tmp_path):
    rec = base_rec()
    rec["objects"][0]["connections"] = {
        "t": [0.0, 60.0],
        "topics": [["/propulsion/thrust"], ["/propulsion/thrust", "/telecom/link"]],
    }
    bag = BagReader(write(tmp_path, rec))
    veh = next(o for o in bag.catalog["objects"] if o["id"] == "vehicle")
    assert veh["connections"]["t"] == [0.0, 60.0]
    assert veh["connections"]["topics"][1] == ["/propulsion/thrust", "/telecom/link"]
    # timeline union covers both samples
    assert veh["topics"] == ["/propulsion/thrust", "/telecom/link"]
    bag.close()


def test_reactivation_clears_died(tmp_path):
    rec = base_rec()
    rec["objects"][0]["samples"].append({"t": 90.0, "state": 0})  # reactivated
    bag = BagReader(write(tmp_path, rec))
    veh = next(o for o in bag.catalog["objects"] if o["id"] == "vehicle")
    assert veh["died"] is None and veh["state"] == "active"
    bag.close()


# ---------------- parse errors: reported, offending info ignored ----------------

def errors_of(bag):
    return bag.catalog["parse_errors"]


def test_unknown_parent_reported_and_ignored(tmp_path):
    rec = base_rec()
    rec["objects"].append({"id": "orphan", "parent": "ghost", "samples": [{"t": 0.0}]})
    bag = BagReader(write(tmp_path, rec))
    obj = next(o for o in bag.catalog["objects"] if o["id"] == "orphan")
    assert obj["parent"] is None  # link ignored, treated as root
    assert any("unknown parent 'ghost'" in e for e in errors_of(bag))
    bag.close()


def test_parent_cycle_reported_and_broken(tmp_path):
    rec = base_rec()
    rec["objects"].append({"id": "a", "parent": "b", "samples": [{"t": 0.0}]})
    rec["objects"].append({"id": "b", "parent": "a", "samples": [{"t": 0.0}]})
    bag = BagReader(write(tmp_path, rec))
    objs = {o["id"]: o for o in bag.catalog["objects"]}
    assert not (objs["a"]["parent"] == "b" and objs["b"]["parent"] == "a")  # cycle broken
    assert any("parent cycle" in e for e in errors_of(bag))
    bag.close()


def test_unknown_connected_topic_ignored(tmp_path):
    rec = base_rec()
    rec["objects"][0]["connections"] = {"t": [0.0], "topics": [["/nope/missing", "/telecom/link"]]}
    bag = BagReader(write(tmp_path, rec))
    veh = next(o for o in bag.catalog["objects"] if o["id"] == "vehicle")
    assert veh["topics"] == ["/telecom/link"]  # bad path skipped
    assert any("'/nope/missing'" in e for e in errors_of(bag))
    bag.close()


def test_connections_for_unknown_object_ignored(tmp_path):
    """A /mviz/objects/<id>/topics subtopic for an object with no snapshots is
    reported and ignored."""
    from missionviz.translator import meta_fields, object_fields
    rec = base_rec()
    path = tmp_path / "ghost_conn.bag"
    with Rosbag(str(path), epoch=EPOCH) as bag:
        bag.append("/mviz/meta", 0.0, latching=True,
                   msg_type="missionviz_msgs/RecordingMeta", fields=meta_fields(rec))
        for obj in rec["objects"]:
            for s in obj["samples"]:
                bag.append(OBJECTS_TOPIC, float(s["t"]),
                           msg_type="missionviz_msgs/Object", fields=object_fields(obj, s))
        # connections subtopic for an object that never appears on /mviz/objects
        bag.append(connections_topic("ghost"), 0.0,
                   msg_type="missionviz_msgs/TopicList",
                   fields={"topics": ["/telecom/link"]})
        for t in rec["topics"]:
            bag.append_series(t["path"], "std_msgs/Float64",
                              t=t["series"]["t"], v=t["series"]["v"])
    bag = BagReader(path)
    assert any("unknown object 'ghost'" in e for e in errors_of(bag))
    assert all(o["id"] != "ghost" for o in bag.catalog["objects"])
    bag.close()


def test_invalid_state_and_position_kind_reported(tmp_path):
    from missionviz.translator import meta_fields, object_fields
    rec = base_rec()
    path = tmp_path / "bad_fields.bag"
    with Rosbag(str(path), epoch=EPOCH) as bag:
        bag.append("/mviz/meta", 0.0, latching=True,
                   msg_type="missionviz_msgs/RecordingMeta", fields=meta_fields(rec))
        for obj in rec["objects"]:
            for s in obj["samples"]:
                bag.append(OBJECTS_TOPIC, float(s["t"]),
                           msg_type="missionviz_msgs/Object", fields=object_fields(obj, s))
        # invalid state value
        bag.append(OBJECTS_TOPIC, 5.0, msg_type="missionviz_msgs/Object",
                   fields={"id": "vehicle", "state": 7})
        # invalid position_kind value
        bag.append(OBJECTS_TOPIC, 6.0, msg_type="missionviz_msgs/Object",
                   fields={"id": "vehicle", "position_kind": 9})
        for t in rec["topics"]:
            bag.append_series(t["path"], "std_msgs/Float64",
                              t=t["series"]["t"], v=t["series"]["v"])
    bag = BagReader(path)
    errs = errors_of(bag)
    assert any("invalid state 7" in e for e in errs)
    assert any("invalid position_kind 9" in e for e in errs)
    veh = next(o for o in bag.catalog["objects"] if o["id"] == "vehicle")
    assert veh["state"] in ("active", "deactivated")  # invalid values ignored
    bag.close()


def test_unsupported_geometry_reported(tmp_path):
    rec = base_rec()
    rec["objects"][0]["samples"][0]["geometry"] = {"type": "arrow", "scale": [1, 1, 1]}
    bag = BagReader(write(tmp_path, rec))
    veh = next(o for o in bag.catalog["objects"] if o["id"] == "vehicle")
    assert veh["geometry"] is None  # ignored
    assert any("unsupported geometry type" in e for e in errors_of(bag))
    bag.close()


def test_geometry_without_position_reported(tmp_path):
    rec = base_rec()
    rec["objects"].append({
        "id": "floaty", "samples": [{"t": 0.0, "geometry": {"type": "cube", "scale": [1, 1, 1]}}],
    })
    bag = BagReader(write(tmp_path, rec))
    assert any("has geometry but no position" in e for e in errors_of(bag))
    bag.close()


def test_reserved_namespace_topic_ignored(tmp_path):
    rec = base_rec()
    rec["topics"].append({
        "path": "/mviz/vehicle/thrust", "name": "thrust", "type": "scalar", "units": "",
        "frame": "", "t_start": 0.0, "t_end": 1.0,
        "series": {"t": [0.0], "v": [1.0]},
    })
    bag = BagReader(write(tmp_path, rec))
    assert "/mviz/vehicle/thrust" not in [t["path"] for t in bag.catalog["topics"]]
    assert any("reserved" in e for e in errors_of(bag))
    bag.close()


def test_undeclared_and_missing_topics_reported(tmp_path):
    rec = base_rec()
    # declared in meta but no messages: drop the series by writing an empty one
    rec["topics"].append({
        "path": "/ghost/topic", "name": "ghost", "type": "scalar", "units": "",
        "frame": "", "t_start": 0.0, "t_end": 1.0,
        "series": {"t": [], "v": []},
    })
    bag = BagReader(write(tmp_path, rec))
    paths = [t["path"] for t in bag.catalog["topics"]]
    assert "/ghost/topic" not in paths
    assert any("no messages in the bag" in e for e in errors_of(bag))
    bag.close()


def test_empty_object_id_ignored(tmp_path):
    rec = base_rec()
    rec["objects"].append({"id": "", "samples": [{"t": 0.0}]})
    # writer keys objects by id; an empty id still writes a snapshot
    bag = BagReader(write(tmp_path, rec))
    assert all(o["id"] for o in bag.catalog["objects"])
    assert any("empty object id" in e for e in errors_of(bag))
    bag.close()


# ---------------- format guards ----------------

def test_bag_without_objects_topic_refused(tmp_path):
    rec = base_rec()
    rec["objects"] = []
    path = write(tmp_path, rec)
    with pytest.raises(ValueError, match="no /mviz/objects"):
        BagReader(path)


def test_meta_definition_mismatch_refused(tmp_path):
    """A /mviz/meta whose message definition does not match the current
    RecordingMeta is refused cleanly (format guard)."""
    from rosbags.typesys import Stores, get_typestore as _rosbags_typestore, get_types_from_msg
    from missionviz_msgs.types import MSG_DIR, MSG_NAMES
    # fresh typestore: every current msg EXCEPT RecordingMeta, then a
    # RecordingMeta variant with an extra field (different md5)
    ts = _rosbags_typestore(Stores.ROS1_NOETIC)
    for name in MSG_NAMES:
        if name == "RecordingMeta":
            continue
        ts.register(get_types_from_msg((MSG_DIR / f"{name}.msg").read_text(),
                                       cdr(f"missionviz_msgs/{name}")))
    variant_text = (MSG_DIR / "RecordingMeta.msg").read_text() + "string extra_field\n"
    ts.register(get_types_from_msg(variant_text, cdr("missionviz_msgs/RecordingMeta")))
    path = tmp_path / "mismatch.bag"
    with Rosbag(str(path), epoch=EPOCH, typestore=ts) as bag:
        bag.append("/mviz/meta", 0.0, latching=True,
                   msg_type="missionviz_msgs/RecordingMeta",
                   fields={"name": "old", "epoch": EPOCH, "duration_s": 1.0,
                           "extra_field": "[]"})
        bag.append(OBJECTS_TOPIC, 0.0, msg_type="missionviz_msgs/Object",
                   fields={"id": "x"})
    with pytest.raises(ValueError, match="definition mismatch"):
        BagReader(path)


def test_not_a_missionviz_bag_refused(tmp_path):
    path = tmp_path / "plain.bag"
    with Rosbag(str(path), epoch=EPOCH) as bag:
        bag.append("/some/topic", 0.0, msg_type="std_msgs/Float64", fields={"data": 1.0})
    with pytest.raises(ValueError, match="not a MissionViz bag"):
        BagReader(path)


# ---------------- diff / meta ----------------

def test_meta_counts(tmp_path):
    bag = BagReader(write(tmp_path, base_rec()))
    m = bag.meta()
    assert m["n_objects"] == 3 and m["n_topics"] == 2 and m["n_events"] == 1
    assert m["n_errors"] == 0
    bag.close()


def test_diff_detects_object_and_topic_changes(tmp_path):
    a = BagReader(write(tmp_path, base_rec(), "a.bag"))
    rec = base_rec()
    rec["objects"].append({"id": "new_obj", "samples": [{"t": 0.0}]})
    rec["topics"].append({
        "path": "/electrical/battery", "name": "battery", "type": "scalar", "units": "V",
        "frame": "", "t_start": 0.0, "t_end": 100.0,
        "series": {"t": [0.0], "v": [28.0]},
    })
    b = BagReader(write(tmp_path, rec, "b.bag"))
    d = a.diff(b)
    assert d["changed"] is True
    assert d["added_objects"] == ["new_obj"]
    assert d["added_topics"] == ["/electrical/battery"]
    a.close()
    b.close()
