from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_recording_structure():
    r = client.get("/api/recording")
    assert r.status_code == 200
    d = r.json()
    assert d["duration_s"] == 6000.0  # ascent + ~1.1 orbits after SECO
    assert {p["id"] for p in d["parts"]} == {"earth", "vehicle", "booster", "fairing_a", "fairing_b", "electronics_bay", "satellite", "boat", "control_center", "kick_stage"}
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
    assert set(illum["series"]["v"]) <= {0, 1}  # integer (bool-like) dtype
    assert illum["interp"] == "step"
    assert len(illum["series"]["t"]) < 100  # sparse: only samples on change, not every 0.5 s
    # constant topics (zebra rows in the UI)
    sat = next(p for p in d["parts"] if p["id"] == "satellite")
    consts = {t["name"]: t for t in sat["topics"] if t.get("const")}
    assert consts["name"]["series"]["v"] == ["SAT-7"] and consts["name"]["type"] == "text"
    assert consts["mass"]["series"]["v"] == [550.0]
    cc = next(p for p in d["parts"] if p["id"] == "control_center")
    assert any(t.get("const") and t["name"] == "staff/count" and t["series"]["v"] == [42] for t in cc["topics"])
    veh = next(p for p in d["parts"] if p["id"] == "vehicle")
    assert any(t.get("const") and t["name"] == "aero/Cd" for t in veh["topics"])
    # satellite trajectory uses a finer time step (<= 0.1 s)
    satpos = next(t for t in sat["topics"] if t["type"] == "position_lla")
    dts = [satpos["series"]["t"][i + 1] - satpos["series"]["t"][i] for i in range(len(satpos["series"]["t"]) - 1)]
    assert max(dts) <= 0.3  # fine time step survives server decimation (max_points 24000)
    # parts carry 3D model dimensions (cylinder + cone)
    vehicle = next(p for p in d["parts"] if p["id"] == "vehicle")
    assert vehicle["model"]["body_length"] > 0 and vehicle["model"]["nose_length"] > 0
    assert earth["model"] is None
    # every part has a TF (transform frame) quaternion topic
    for p in d["parts"]:
        tf = next(t for t in p["topics"] if t["name"] == "TF")
        assert tf["type"] == "quaternion"
        assert all(len(row) == 4 for row in tf["series"]["q"])
    # the vehicle's TF is NOT identity: it pitches over during ascent
    veh_tf = next(t for t in vehicle["topics"] if t["name"] == "TF")
    assert any(q != [1.0, 0.0, 0.0, 0.0] for q in veh_tf["series"]["q"])
    # satellite separates at SECO with a position of its own
    sat = next(p for p in d["parts"] if p["id"] == "satellite")
    assert sat["born"] == 520.0 and sat["died"] is None
    assert any(t["type"] == "position_lla" for t in sat["topics"])
    assert sat["model"]["kind"] == "satellite"
    # boat + control center are stationary ground/sea vehicles
    for pid in ("boat", "control_center"):
        p = next(x for x in d["parts"] if x["id"] == pid)
        pos = next(t for t in p["topics"] if t["type"] == "position_lla")
        assert max(pos["series"]["alt"]) - min(pos["series"]["alt"]) < 1e-9
        assert p["model"]["kind"] in ("boat", "building")

    names = {e["name"] for e in d["events"]}
    assert {"liftoff", "max-Q", "MECO-1", "staging", "fairing-separation",
            "MECO-2", "kick-ignition", "SECO", "satellite-separation"} <= names

    # topic lifetimes: series within [t_start, t_end], arrays consistent
    for p in d["parts"]:
        for topic in p["topics"]:
            s = topic["series"]
            n = len(s["t"])
            assert n >= 1
            assert all(len(s[k]) == n for k in s)
            assert s["t"][0] >= topic["t_start"] - 1e-6
            assert s["t"][-1] <= topic["t_end"] + 1e-6

    # dead parts: booster and fairings die before the end of the recording
    booster = next(p for p in d["parts"] if p["id"] == "booster")
    pos = next(t for t in booster["topics"] if t["name"] == "position")
    assert booster["died"] < d["duration_s"]
    assert pos["t_end"] == booster["died"]
    # stage 2 thrust on the vehicle; kick stage is its own part with the kick thrust
    vehicle = next(p for p in d["parts"] if p["id"] == "vehicle")
    thrust = {t["name"]: t for t in vehicle["topics"] if "thrust" in t["name"]}
    assert thrust["stage2/thrust"]["t_start"] == 154.0
    kick = next(p for p in d["parts"] if p["id"] == "kick_stage")
    assert kick["born"] == 460.0
    kth = {t["name"]: t for t in kick["topics"] if "thrust" in t["name"]}
    assert kth["thrust"]["t_start"] == 460.0 and kth["thrust"]["t_end"] == 520.0
    assert any(t["type"] == "position_lla" for t in kick["topics"])
    # overlapping segments exist (return burn overlaps stage 2 / kick burns)
    segs = d["segments"]
    ret = next(s for s in segs if s["name"] == "booster return")
    s2 = next(s for s in segs if s["name"] == "stage 2 burn")
    assert ret["t_start"] < s2["t_end"] and ret["t_end"] > s2["t_start"]
    # orbit visible after SECO: satellite stays above 200 km at the end
    sat = next(p for p in d["parts"] if p["id"] == "satellite")
    satpos = next(t for t in sat["topics"] if t["type"] == "position_lla")
    assert min(satpos["series"]["alt"]) > 200_000
    assert max(satpos["series"]["alt"]) < 600_000  # elliptical orbit after separation


def test_meta_endpoint():
    r = client.get("/api/meta")
    assert r.status_code == 200
    m = r.json()
    assert m["n_parts"] == 10
    assert m["n_events"] >= 8
    assert m["n_topics"] >= 10


def test_index_served():
    r = client.get("/")
    assert r.status_code == 200
    assert b"cesium" in r.content.lower()


def test_upload_recording_roundtrip():
    orig = client.get("/api/recording").json()
    mini = {
        "name": "mini", "epoch": "2026-01-01T00:00:00Z", "duration_s": 10.0,
        "events": [], "segments": [],
        "parts": [{"id": "v", "label": "V", "parent": None, "born": 0.0, "died": None,
                   "topics": [{"name": "position", "type": "position_lla", "units": ["deg", "deg", "m"],
                               "t_start": 0.0, "t_end": 10.0,
                               "series": {"t": [0.0, 10.0], "lat": [0.0, 0.0], "lon": [-52.0, -52.0], "alt": [0.0, 100.0]}}]}],
    }
    r = client.post("/api/recording", json=mini)
    assert r.status_code == 200 and r.json()["name"] == "mini"
    assert client.get("/api/meta").json()["name"] == "mini"
    # restore the original recording
    r2 = client.post("/api/recording", json=orig)
    assert r2.status_code == 200
    assert client.get("/api/meta").json()["name"] == "invented-ascent-multipart"


def test_upload_invalid_rejected():
    r = client.post("/api/recording", json={"parts": "nope"})
    assert r.status_code == 400
