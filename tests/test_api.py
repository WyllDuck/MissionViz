"""Tests against the ROS1 .bag backend (data/recordings/invented-ascent-multipart.bag)."""

import numpy as np
from fastapi.testclient import TestClient

from app.main import app, DEFAULT_BAG
from app.encode import decode_window
from missionviz_msgs.bagio import write_bag

client = TestClient(app)


def get_catalog():
    r = client.get("/api/recording")
    assert r.status_code == 200
    return r.json()


def get_window(path, max_points=100000, t0=0.0, t1=None):
    """GET /api/topics/<path> and decode the binary envelope -> (header, columns)."""
    params = {"t0": t0, "max_points": max_points}
    if t1 is not None:
        params["t1"] = t1
    r = client.get(f"/api/topics/{path}", params=params)
    assert r.status_code == 200, r.text
    d = decode_window(r.content)
    if d["encoding"] == "json":
        return d, d["series"]
    return d, d["columns_data"]


def test_catalog_structure():
    d = get_catalog()
    assert d["duration_s"] == 6000.0  # ascent + ~1.1 orbits after SECO
    assert d["epoch"] == "2026-01-01T08:30:00Z"
    assert {p["id"] for p in d["parts"]} == {"earth", "vehicle", "booster", "fairing_a", "fairing_b", "electronics_bay", "antenna", "satellite", "boat", "control_center", "kick_stage"}
    # catalog carries typed topics but NO series (series are fetched per window)
    for p in d["parts"]:
        for t in p["topics"]:
            assert "series" not in t
            assert t["path"].startswith(f"/mviz/{p['id']}/")
            assert t["ros_type"] in ("sensor_msgs/NavSatFix", "geometry_msgs/QuaternionStamped", "std_msgs/Float64", "std_msgs/String",
                                     "std_msgs/Float64MultiArray", "missionviz_msgs/EphemerisSample", "missionviz_msgs/RelativeState")
    # TF-only parts have no model or absolute track; relative edges reconstruct them.
    bay = next(p for p in d["parts"] if p["id"] == "electronics_bay")
    assert bay["model"] is None
    assert not any(t["type"] in ("position_lla", "ephemeris") for t in bay["topics"])
    bay_topics = {t["name"] for t in bay["topics"]}
    assert {"power/consumption", "datalink/throughput", "status", "TF"} <= bay_topics
    antenna = next(p for p in d["parts"] if p["id"] == "antenna")
    assert antenna["parent"] == "vehicle" and antenna["model"] is None
    assert not any(t["type"] in ("position_lla", "ephemeris") for t in antenna["topics"])
    earth = next(p for p in d["parts"] if p["id"] == "earth")
    earth_topics = {t["name"] for t in earth["topics"]}
    assert {"rotation/angle_deg", "sun/elevation_deg", "sun/azimuth_deg", "sun/illumination",
            "wind/speed", "wind/dir", "atmosphere/humidity", "atmosphere/pressure",
            "atmosphere/temperature"} <= earth_topics
    illum = next(t for t in earth["topics"] if t["name"] == "sun/illumination")
    assert illum["interp"] == "step" and illum["ros_type"] == "std_msgs/Float64"
    # constant topics (zebra rows in the UI)
    sat = next(p for p in d["parts"] if p["id"] == "satellite")
    consts = {t["name"]: t for t in sat["topics"] if t.get("const")}
    assert consts["name"]["type"] == "text" and consts["name"]["ros_type"] == "std_msgs/String"
    assert consts["mass"]["type"] == "scalar" and consts["mass"]["ros_type"] == "std_msgs/Float64"
    cc = next(p for p in d["parts"] if p["id"] == "control_center")
    assert any(t.get("const") and t["name"] == "staff/count" for t in cc["topics"])
    veh = next(p for p in d["parts"] if p["id"] == "vehicle")
    cd = next(t for t in veh["topics"] if t["name"] == "aero/Cd")
    assert cd.get("const") and cd["type"] == "matrix" and cd["ros_type"] == "std_msgs/Float64MultiArray"
    assert cd["frame"] == "body"
    cm = next(t for t in veh["topics"] if t["name"] == "aero/Cm")
    assert cm.get("const") and cm["type"] == "matrix" and cm["frame"] == "body"
    # parts carry 3D model dimensions
    vehicle = next(p for p in d["parts"] if p["id"] == "vehicle")
    assert vehicle["model"]["body_length"] > 0 and vehicle["model"]["nose_length"] > 0
    assert earth["model"] is None
    # every part has a TF (QuaternionStamped) topic
    for p in d["parts"]:
        tf = next(t for t in p["topics"] if t["name"] == "TF")
        assert tf["type"] == "quaternion" and tf["ros_type"] == "geometry_msgs/QuaternionStamped"
    # satellite is onboard before SECO and separates at T+520
    assert sat["born"] == 0.0 and sat["died"] is None
    assert any(t["type"] == "position_lla" for t in sat["topics"])
    assert sat["model"]["kind"] == "satellite"
    # boat + control center are stationary ground/sea vehicles
    for pid in ("boat", "control_center"):
        p = next(x for x in d["parts"] if x["id"] == pid)
        assert p["model"]["kind"] in ("boat", "building")
    names = {e["name"] for e in d["events"]}
    assert {"liftoff", "max-Q", "MECO-1", "staging", "fairing-separation",
            "MECO-2", "kick-ignition", "SECO", "satellite-separation"} <= names
    # dead parts: booster and fairings die before the end of the recording
    booster = next(p for p in d["parts"] if p["id"] == "booster")
    assert booster["died"] < d["duration_s"]
    # overlapping segments exist (return burn overlaps stage 2 burn)
    segs = d["segments"]
    ret = next(s for s in segs if s["name"] == "booster return")
    s2 = next(s for s in segs if s["name"] == "stage 2 burn")
    assert ret["t_start"] < s2["t_end"] and ret["t_end"] > s2["t_start"]
    # kick stage is its own part
    kick = next(p for p in d["parts"] if p["id"] == "kick_stage")
    assert kick["born"] == 460.0
    assert any(t["type"] == "position_lla" for t in kick["topics"])


def test_meta_endpoint():
    r = client.get("/api/meta")
    assert r.status_code == 200
    m = r.json()
    assert m["name"] == "invented-ascent-multipart"
    assert m["n_parts"] == 11
    assert m["n_events"] >= 8
    assert m["n_topics"] == 66
    assert m["bag"] == "invented-ascent-multipart.bag"


def test_index_served():
    r = client.get("/")
    assert r.status_code == 200
    assert b"cesium" in r.content.lower()


def test_position_window_binary():
    h, cols = get_window("mviz/vehicle/position")
    assert h["ros_type"] == "sensor_msgs/NavSatFix" and h["encoding"] == "bin"
    t, alt = cols["t"], cols["alt"]
    assert h["count"] == len(t) > 10000  # full 0.5 s grid over 6000 s, undecimated here
    assert t[0] == 0.0 and abs(t[-1] - 6000.0) < 1e-6
    # decimation: max_points caps the served count
    h2, cols2 = get_window("mviz/vehicle/position", max_points=500)
    assert h2["count"] == len(cols2["t"]) == 500
    # time window: only samples inside [t0, t1]
    h3, cols3 = get_window("mviz/vehicle/position", t0=100.0, t1=200.0)
    assert len(cols3["t"]) == 201
    assert cols3["t"].min() >= 100.0 and cols3["t"].max() <= 200.0
    # ETag / immutable caching headers are set
    r = client.get("/api/topics/mviz/vehicle/position", params={"max_points": 100})
    assert r.headers.get("etag") and "immutable" in r.headers.get("cache-control", "")


def test_tf_quaternion_topic():
    h, cols = get_window("mviz/vehicle/TF")
    assert h["ros_type"] == "geometry_msgs/QuaternionStamped"
    assert set(cols) == {"t", "w", "x", "y", "z"}
    # the vehicle's TF is NOT identity: it pitches over during ascent
    q = np.stack([cols["w"], cols["x"], cols["y"], cols["z"]], axis=1)
    assert any(not np.allclose(row, [1.0, 0.0, 0.0, 0.0]) for row in q)
    # quaternions are unit norm
    assert np.allclose(np.linalg.norm(q, axis=1), 1.0, atol=1e-3)


def test_scalar_step_and_const_topics():
    # sparse step topic: only samples on change, not every 0.5 s
    h, cols = get_window("mviz/earth/sun/illumination")
    assert h["ros_type"] == "std_msgs/Float64"
    assert list(cols["t"]) == [0.0, 3667.5]
    assert list(cols["v"]) == [0.0, 1.0]  # ordered night -> day transition
    _, wind = get_window("mviz/earth/wind/speed")
    assert wind["v"].min() > 0.0
    _, rpm = get_window("mviz/boat/shaft/rpm")
    assert rpm["v"].min() > 0.0 and len(np.unique(rpm["v"])) > 2  # numeric, not binary
    # const topics: a single sample
    _, name = get_window("mviz/satellite/name")
    assert name["v"] == ["SAT-7"]
    _, mass = get_window("mviz/satellite/mass")
    assert list(mass["v"]) == [550.0]
    _, staff = get_window("mviz/control_center/staff/count")
    assert list(staff["v"]) == [42.0]


def test_satellite_orbit_and_fine_grid():
    # satellite position keeps its fine 0.25 s grid when max_points allows it
    h, cols = get_window("mviz/satellite/position", max_points=24000)
    t, alt = cols["t"], cols["alt"]
    dts = np.diff(t)
    assert dts.max() <= 0.3
    # orbit after SECO: stays above 200 km, below 600 km (elliptical)
    assert alt.min() > 200_000
    assert alt.max() < 600_000
    assert t[0] == 520.0


def test_topic_lifetimes_and_kick_stage():
    d = get_catalog()
    veh = next(p for p in d["parts"] if p["id"] == "vehicle")
    thrust = {t["name"]: t for t in veh["topics"] if "thrust" in t["name"]}
    assert thrust["stage2/thrust"]["t_start"] == 154.0
    kick = next(p for p in d["parts"] if p["id"] == "kick_stage")
    kth = {t["name"]: t for t in kick["topics"] if "thrust" in t["name"]}
    assert kth["thrust"]["t_start"] == 460.0 and kth["thrust"]["t_end"] == 520.0
    # booster position topic lifetime ends at its death
    booster = next(p for p in d["parts"] if p["id"] == "booster")
    pos = next(t for t in booster["topics"] if t["name"] == "position")
    assert pos["t_end"] == booster["died"]
    _, cols = get_window("mviz/booster/position")
    assert cols["t"].max() <= booster["died"] + 1e-6


def test_unknown_topic_404():
    r = client.get("/api/topics/mviz/nope/nothing")
    assert r.status_code == 404
    # unknown part path also 404s (not 500)
    r = client.get("/api/topics/mviz/no_such_part/position")
    assert r.status_code == 404


def test_window_clamping_and_decimation_edges():
    # t0/t1 are clamped into [0, duration]
    h, cols = get_window("mviz/vehicle/position", t0=-50.0, t1=1e9)
    assert cols["t"].min() >= 0.0 and cols["t"].max() <= 6000.0 + 1e-6
    # max_points=1 edge -> exactly one sample
    h1, cols1 = get_window("mviz/vehicle/position", max_points=1)
    assert h1["count"] == len(cols1["t"]) == 1
    # max_points above the sample count -> everything, no error
    h2, cols2 = get_window("mviz/vehicle/speed", max_points=10**9)
    assert h2["count"] == len(cols2["t"]) > 1000
    # a window inside a dead part's lifetime past its t_end is empty, not an error
    h3, cols3 = get_window("mviz/booster/position", t0=600.0, t1=700.0)
    assert h3["count"] == 0
    # window starting exactly at a topic's t_start includes that sample
    h4, cols4 = get_window("mviz/kick_stage/position", t0=460.0, t1=461.0)
    assert cols4["t"].min() == 460.0


def test_etag_revalidation_304():
    r = client.get("/api/topics/mviz/vehicle/position", params={"max_points": 100})
    etag = r.headers["etag"]
    assert etag
    r2 = client.get("/api/topics/mviz/vehicle/position", params={"max_points": 100},
                    headers={"If-None-Match": etag})
    assert r2.status_code == 304
    assert r2.headers["etag"] == etag
    # a different window has a different etag and still returns 200
    r3 = client.get("/api/topics/mviz/vehicle/position", params={"max_points": 200})
    assert r3.status_code == 200 and r3.headers["etag"] != etag


def test_text_and_event_envelopes():
    # String topics are served as a small JSON envelope, not binary columns
    r = client.get("/api/topics/mviz/satellite/name")
    assert r.status_code == 200
    assert "json" in r.headers.get("content-type", "")
    d = decode_window(r.content)
    assert d["encoding"] == "json" and d["series"]["v"] == ["SAT-7"]
    # events carry t / name / kind / payload in the catalog
    cat = get_catalog()
    for ev in cat["events"]:
        assert {"t", "name", "kind"} <= set(ev)
        assert isinstance(ev["t"], (int, float))
    kinds = {ev["kind"] for ev in cat["events"]}
    assert {"imported", "derived"} <= kinds
    # segments carry name + bounds
    for s in cat["segments"]:
        assert {"name", "t_start", "t_end"} <= set(s) and s["t_start"] < s["t_end"]


def test_event_positions_in_catalog(tmp_path):
    # events may carry a location as one of the two position messages
    # (EphemerisSample = absolute, RelativeState = TF-relative)
    from missionviz_msgs.bagio import write_bag
    from app.bagstore import BagRecording
    mini = _mini_rec("mini-pos")
    mini["events"] = [
        {"t": 1.0, "name": "plain", "kind": "imported"},
        {"t": 2.0, "name": "eph", "kind": "derived",
         "position": {"type": "ephemeris", "position": [1.0, 2.0, 3.0], "frame": 1,
                      "center_body": "EARTH", "frame_id": "ecef"}},
        {"t": 3.0, "name": "rel", "kind": "imported",
         "position": {"type": "relative", "reference_id": "v", "target_id": "bay", "frame_type": 1,
                      "position": [0.0, 0.0, 6.0], "orientation": [1.0, 0.0, 0.0, 0.0]}},
    ]
    rec = BagRecording(write_bag(tmp_path / "pos.bag", mini))
    evs = {e["name"]: e for e in rec.events}
    assert "position" not in evs["plain"]
    assert evs["eph"]["position"] == {"type": "ephemeris", "position": [1.0, 2.0, 3.0],
                                        "frame": 1, "time_system": 0,
                                        "center_body": "EARTH", "frame_id": "ecef"}
    assert evs["rel"]["position"]["type"] == "relative"
    assert evs["rel"]["position"]["reference_id"] == "v"
    assert evs["rel"]["position"]["position"] == [0.0, 0.0, 6.0]
    assert evs["rel"]["position"]["orientation"] == [1.0, 0.0, 0.0, 0.0]


def test_event_positions_v1_bag_still_loads(tmp_path):
    # bags written before Event.msg gained the location fields must keep loading
    from missionviz_msgs.bagio import write_bag
    from missionviz_msgs.types import get_typestore
    from app.bagstore import BagRecording
    bag = write_bag(tmp_path / "old.bag", _mini_rec("old"), typestore=get_typestore(event_v1=True))
    rec = BagRecording(bag)
    assert rec.events[0]["name"] == "test-event"
    assert "position" not in rec.events[0]


def test_watch_sse_endpoint():
    with client.stream("GET", "/api/watch") as r:
        assert r.status_code == 200
        assert "text/event-stream" in r.headers["content-type"]


def test_bag_download():
    r = client.get("/api/recording/bag")
    assert r.status_code == 200
    assert r.content.startswith(b"#ROSBAG")
    assert "attachment" in r.headers.get("content-disposition", "")


def test_upload_bag_roundtrip(tmp_path):
    # build a minimal valid bag with the missionviz_msgs writer
    mini = {
        "name": "mini", "epoch": "2026-01-01T00:00:00Z", "duration_s": 10.0,
        "events": [{"t": 1.0, "name": "test-event", "kind": "imported"}],
        "segments": [],
        "parts": [{
            "id": "v", "label": "V", "parent": None, "born": 0.0, "died": None, "model": None,
            "topics": [{
                "name": "position", "type": "position_lla", "units": ["deg", "deg", "m"],
                "frame": "LLA", "t_start": 0.0, "t_end": 10.0,
                "series": {"t": [0.0, 10.0], "lat": [0.0, 0.0], "lon": [-52.0, -52.0], "alt": [0.0, 100.0]},
            }],
        }],
    }
    bag = write_bag(tmp_path / "mini.bag", mini)
    r = client.post("/api/recording?filename=mini.bag", content=bag.read_bytes())
    assert r.status_code == 200 and r.json()["name"] == "mini"
    assert client.get("/api/meta").json()["name"] == "mini"
    h, cols = get_window("mviz/v/position")
    assert list(cols["alt"]) == [0.0, 100.0]
    # restore the demo recording
    r2 = client.post("/api/recording?filename=invented-ascent-multipart.bag",
                    content=DEFAULT_BAG.read_bytes())
    assert r2.status_code == 200
    assert client.get("/api/meta").json()["name"] == "invented-ascent-multipart"


def test_upload_invalid_rejected():
    r = client.post("/api/recording?filename=x.bag", content=b"this is not a bag")
    assert r.status_code == 400
    r = client.post("/api/recording?filename=x.json", content=b"#ROSBAG V2.0\n{}")
    assert r.status_code == 400


# ---------------- Rosbag builder + reload/watch ----------------

from pathlib import Path  # noqa: E402

from rosbags.rosbag1 import Reader  # noqa: E402

from missionviz_msgs import Rosbag, get_typestore  # noqa: E402
from app import main as main_mod  # noqa: E402


def _mini_rec(name="mini", extra_topic=False, duration=10.0):
    topics = [{
        "name": "position", "type": "position_lla", "units": ["deg", "deg", "m"],
        "frame": "LLA", "t_start": 0.0, "t_end": duration,
        "series": {"t": [0.0, duration], "lat": [0.0, 0.0], "lon": [-52.0, -52.0], "alt": [0.0, 100.0]},
    }]
    if extra_topic:
        topics.append({
            "name": "speed", "type": "scalar", "units": "m/s", "t_start": 0.0, "t_end": duration,
            "series": {"t": [0.0, duration], "v": [0.0, 50.0]},
        })
    return {
        "name": name, "epoch": "2026-01-01T00:00:00Z", "duration_s": duration,
        "events": [{"t": 1.0, "name": "test-event", "kind": "imported"}],
        "segments": [{"name": "burn", "t_start": 0.0, "t_end": duration}],
        "parts": [{"id": "v", "label": "V", "parent": None, "born": 0.0, "died": None,
                   "model": None, "topics": topics}],
    }


def test_rosbag_builder_append_roundtrip(tmp_path):
    from missionviz_msgs.bagio import write_bag, META_TOPIC, topic_path
    bag_path = tmp_path / "built.bag"
    with Rosbag(bag_path, epoch="2026-01-01T00:00:00Z") as bag:
        bag.append(META_TOPIC, 0.0, latching=True, msg_type="missionviz_msgs/RecordingMeta",
                   fields={"name": "built", "epoch": "2026-01-01T00:00:00Z", "duration_s": 10.0,
                           "parts": [{"id": "v", "label": "V", "parent": "", "born": 0.0, "died": -1.0,
                                      "model": {"kind": "rocket", "body_length": 5.0}}],
                           "segments": [], "topics": []})
        bag.append_series("/mviz/v/speed", "std_msgs/Float64", t=[0.0, 0.5, 1.0], v=[1.0, 2.0, 3.0])
        bag.append("/mviz/v/label", 0.0, msg_type="std_msgs/String", fields={"data": "hello"})
    # atomic publish: bag exists, no leftover tmp
    assert bag_path.exists() and not Path(str(bag_path) + ".tmp").exists()
    ts = get_typestore()
    with Reader(bag_path) as r:
        conns = {c.topic: c for c in r.connections}
        assert set(conns) == {META_TOPIC, "/mviz/v/speed", "/mviz/v/label"}
        # latched meta, nested dict fields, auto header.stamp
        meta = ts.deserialize_ros1(next(iter(r.messages(connections=[conns[META_TOPIC]])))[2], conns[META_TOPIC].msgtype)
        assert meta.name == "built" and meta.parts[0].model.kind == "rocket"
        msgs = list(r.messages(connections=[conns["/mviz/v/speed"]]))
        assert [ts.deserialize_ros1(raw, conns["/mviz/v/speed"].msgtype).data for _, _, raw in msgs] == [1.0, 2.0, 3.0]
        # stamps = epoch + t (ns)
        epoch_ns = 1767225600 * 10**9
        assert [t for _, t, _ in msgs] == [epoch_ns, epoch_ns + 500_000_000, epoch_ns + 10**9]
        s = ts.deserialize_ros1(next(iter(r.messages(connections=[conns["/mviz/v/label"]])))[2], conns["/mviz/v/label"].msgtype)
        assert s.data == "hello"
    # write_bag (dict API) is built on the same builder
    p2 = write_bag(tmp_path / "dict.bag", _mini_rec("dictbag"))
    with Reader(p2) as r:
        assert "/mviz/v/position" in {c.topic for c in r.connections}


def test_reload_endpoint_and_diff(tmp_path):
    # upload a v1 bag, then overwrite the same file with a v2 (extra topic,
    # longer duration) and force a reload
    from missionviz_msgs.bagio import write_bag
    bag = write_bag(tmp_path / "live.bag", _mini_rec("live", extra_topic=False, duration=10.0))
    r = client.post("/api/recording?filename=live.bag", content=bag.read_bytes())
    assert r.status_code == 200 and r.json()["name"] == "live"
    # overwrite the file the server actually has open (the upload copy)
    write_bag(main_mod.RECORDING.path, _mini_rec("live", extra_topic=True, duration=20.0))
    r = client.post("/api/reload")
    assert r.status_code == 200
    d = r.json()
    assert d["changed"] is True
    assert d["added_topics"] == ["/mviz/v/speed"]
    assert d["duration_s"] == [10.0, 20.0]
    # changed topic: position t_end 10 -> 20 and message count 2 -> 2... t range changed
    pos = next(c for c in d["changed_topics"] if c["topic"] == "/mviz/v/position")
    assert pos["t1"] == [10.0, 20.0]
    # the API now serves the new revision
    assert client.get("/api/meta").json()["duration_s"] == 20.0
    h, cols = get_window("mviz/v/speed")
    assert list(cols["v"]) == [0.0, 50.0]
    # reloading again with no file change -> changed: false
    d2 = client.post("/api/reload").json()
    assert d2["changed"] is False
    # restore the demo recording for other tests
    client.post("/api/recording?filename=invented-ascent-multipart.bag",
                content=DEFAULT_BAG.read_bytes())
    assert client.get("/api/meta").json()["name"] == "invented-ascent-multipart"


def test_watcher_detects_file_change(tmp_path):
    from missionviz_msgs.bagio import write_bag
    bag = write_bag(tmp_path / "watched.bag", _mini_rec("watched", extra_topic=False))
    client.post("/api/recording?filename=watched.bag", content=bag.read_bytes())
    w = main_mod.WATCHER
    w.reset_baseline()
    assert w.check_once() is None  # no change yet
    write_bag(main_mod.RECORDING.path, _mini_rec("watched", extra_topic=True))
    diff = w.check_once()
    assert diff is not None and diff["changed"] is True
    assert diff["added_topics"] == ["/mviz/v/speed"]
    assert w.last_event["type"] == "bag"
    assert client.get("/api/meta").json()["name"] == "watched"
    # restore
    client.post("/api/recording?filename=invented-ascent-multipart.bag",
                content=DEFAULT_BAG.read_bytes())
    w.reset_baseline()
