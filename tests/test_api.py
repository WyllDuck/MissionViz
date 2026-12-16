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
    assert d["epoch"] == "2026-01-01T00:00:00Z"
    assert {p["id"] for p in d["parts"]} == {"earth", "vehicle", "booster", "fairing_a", "fairing_b", "electronics_bay", "satellite", "boat", "control_center", "kick_stage"}
    # catalog carries typed topics but NO series (series are fetched per window)
    for p in d["parts"]:
        for t in p["topics"]:
            assert "series" not in t
            assert t["path"].startswith(f"/mviz/{p['id']}/")
            assert t["ros_type"] in ("sensor_msgs/NavSatFix", "geometry_msgs/QuaternionStamped", "std_msgs/Float64", "std_msgs/String")
    # the electronics bay has no visual component: no position topic, no model
    bay = next(p for p in d["parts"] if p["id"] == "electronics_bay")
    assert bay["model"] is None
    assert not any(t["type"] == "position_lla" for t in bay["topics"])
    bay_topics = {t["name"] for t in bay["topics"]}
    assert {"power/consumption", "datalink/throughput", "TF"} <= bay_topics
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
    assert any(t.get("const") and t["name"] == "aero/Cd" for t in veh["topics"])
    # parts carry 3D model dimensions
    vehicle = next(p for p in d["parts"] if p["id"] == "vehicle")
    assert vehicle["model"]["body_length"] > 0 and vehicle["model"]["nose_length"] > 0
    assert earth["model"] is None
    # every part has a TF (QuaternionStamped) topic
    for p in d["parts"]:
        tf = next(t for t in p["topics"] if t["name"] == "TF")
        assert tf["type"] == "quaternion" and tf["ros_type"] == "geometry_msgs/QuaternionStamped"
    # satellite separates at SECO
    assert sat["born"] == 520.0 and sat["died"] is None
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
    assert m["n_parts"] == 10
    assert m["n_events"] >= 8
    assert m["n_topics"] == 48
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
    assert len(cols["t"]) < 100
    assert set(np.unique(cols["v"])) <= {0.0, 1.0}  # bool-like dtype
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
