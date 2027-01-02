"""Tests against the ROS1 .bag backend (generator/cases/launch/invented-ascent-multipart.bag,
schema 3.0-bag, object-based).

SAFETY (hard requirement): no test in this file ever writes to
generator/cases/launch/ or to the app's active RECORDING.path. Every synthetic bag
is written under pytest tmp_path through _write_bag_safe(), which REFUSES any
target inside generator/cases/launch/ or over the recording the app started with.
Tests that need the server to reload a changed file point backend.main.RECORDING
at a tmp_path bag (see _recording_at) and rewrite only that tmp file.
"""

from contextlib import contextmanager
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.main import app
from backend import main as main_mod
from missionviz.reader import BagReader
from backend.encode import decode_window
from missionviz.model import (DataTopic, EphemerisPosition, Event, MissionObject,
                              PrimitiveGeometry, Recording, RelativePosition, Segment)
from missionviz.translator import write_bag

client = TestClient(app)

EPOCH = "2026-01-01T00:00:00Z"

# Read-only references captured at import, before any test swaps recordings.
_ORIGINAL_BAG_PATH = Path(main_mod.RECORDING.path).resolve()
_ORIGINAL_NAME = main_mod.RECORDING.catalog["name"]
_DATA_RECORDINGS = (Path(__file__).resolve().parent.parent / "generator" / "cases" / "launch").resolve()


def _write_bag_safe(path, rec):
    """Write a synthetic bag to `path` (must be inside pytest tmp_path).

    HARD GUARD: refuse to write inside generator/cases/launch/ or over the recording
    the app started with — writing there is what clobbered the demo bag.
    NB: do not use write_bag()'s return value (see missionviz_msgs/bagio.py:
    its loop variable shadows the path parameter); use the path passed in.
    """
    target = _check_write_target(path)
    assert target != _ORIGINAL_BAG_PATH, (
        f"refusing to overwrite the app's original recording: {target}")
    write_bag(target, rec)
    return target


def _check_write_target(path):
    """Resolve `path` and refuse anything inside generator/cases/launch/."""
    target = Path(path).resolve()
    assert target != _DATA_RECORDINGS and _DATA_RECORDINGS not in target.parents, (
        f"refusing to write a test bag inside {_DATA_RECORDINGS}: {target}")
    return target


@contextmanager
def _recording_at(path):
    """Point the app at a bag under tmp_path; restore the previous recording after.

    /api/reload re-reads RECORDING.path and the watcher polls it, so tests can
    rewrite `path` (always a tmp_path file written via _write_bag_safe) and
    drive reload/watcher behavior without ever touching generator/cases/launch/.
    """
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


def _restore_original_recording():
    """Re-upload the recording this test session started with (read-only)."""
    r = client.post(f"/api/recording?filename={_ORIGINAL_BAG_PATH.name}",
                    content=_ORIGINAL_BAG_PATH.read_bytes())
    assert r.status_code == 200, r.text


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
    assert d["schema_version"] == "3.0-bag"
    assert d["duration_s"] == 6000.0  # ascent + ~1.1 orbits after SECO
    assert d["epoch"] == "2026-01-01T08:30:00Z"
    assert d["parse_errors"] == []
    assert "parts" not in d  # flat object-based catalog
    # flat topic catalog: free-form paths, none under the reserved /mviz/ namespace
    topics = {t["path"]: t for t in d["topics"]}
    assert len(topics) == 73  # 62 user + 11 generated position topics
    for t in d["topics"]:
        assert "series" not in t  # catalog carries typed topics but NO series
        if t.get("generated"):
            # system-generated position topics live under /mviz/position/
            assert t["path"].startswith("/mviz/position/")
        else:
            assert not t["path"].startswith("/mviz/")  # user topics stay outside
        assert t["ros_type"] in ("geometry_msgs/QuaternionStamped",
                                 "std_msgs/Float64", "std_msgs/String",
                                 "std_msgs/Float64MultiArray", "missionviz_msgs/EphemerisSample",
                                 "missionviz_msgs/RelativeState")
    # objects replace parts
    objs = {o["id"]: o for o in d["objects"]}
    assert set(objs) == {"earth", "vehicle", "electronics_bay", "antenna", "booster",
                         "fairing_a", "fairing_b", "kick_stage", "satellite", "boat",
                         "control_center", "telecom_net", "electrical_grid"}
    # every positioned object links to its generated position topic(s)
    for o in d["objects"]:
        if o["abstract"]:
            assert o["position_topic"] is None and o["position_type"] is None
        else:
            assert o["position_topic"] == f"/mviz/position/{o['id']}"
            assert o["position_type"] in ("ephemeris", "relative_state")
            assert o["position_refs"]["topics"][0] == o["position_topic"]
    veh = objs["vehicle"]
    assert veh["parent"] is None and veh["position_type"] == "ephemeris"
    assert veh["geometry"]["type_name"] == "cylinder" and veh["geometry"]["scale"] == [5.0, 5.0, 20.0]
    assert {"/status/vehicle/alt", "/status/vehicle/speed", "/propulsion/vehicle/thrust",
            "/aero/vehicle/Cd", "/aero/vehicle/Cm", "/ephemeris/vehicle",
            "/telecom/link_quality", "/electrical/battery_voltage"} <= set(veh["topics"])
    # relative-position objects: bay and antenna (object tree != TF tree)
    bay = objs["electronics_bay"]
    assert bay["parent"] == "vehicle" and bay["position_type"] == "relative_state"
    assert {"/electrical/electronics_bay/power_consumption", "/status/electronics_bay/status",
            "/electrical/battery_voltage"} <= set(bay["topics"])
    antenna = objs["antenna"]
    assert antenna["parent"] == "electronics_bay" and antenna["position_type"] == "relative_state"
    # earth environment topics
    earth = objs["earth"]
    assert {"/environment/rotation/angle_deg", "/environment/sun/elevation_deg",
            "/environment/sun/azimuth_deg", "/environment/sun/illumination",
            "/environment/wind/speed", "/environment/wind/dir",
            "/environment/atmosphere/humidity", "/environment/atmosphere/pressure",
            "/environment/atmosphere/temperature"} <= set(earth["topics"])
    illum = topics["/environment/sun/illumination"]
    assert illum["interp"] == "step" and illum["ros_type"] == "std_msgs/Float64"
    # constant topics (zebra rows in the UI)
    assert topics["/status/satellite/name"]["const"] and topics["/status/satellite/name"]["type"] == "text"
    assert topics["/status/satellite/name"]["ros_type"] == "std_msgs/String"
    assert topics["/status/satellite/mass"]["const"] and topics["/status/satellite/mass"]["type"] == "scalar"
    assert topics["/status/control_center/staff_count"]["const"] is True
    cd = topics["/aero/vehicle/Cd"]
    assert cd["const"] and cd["type"] == "matrix" and cd["ros_type"] == "std_msgs/Float64MultiArray"
    assert cd["frame"] == "body"
    cm = topics["/aero/vehicle/Cm"]
    assert cm["const"] and cm["type"] == "matrix" and cm["frame"] == "body"
    # shared topics: one path connected to several objects
    for oid in ("vehicle", "satellite", "boat", "control_center", "telecom_net"):
        assert "/telecom/link_quality" in objs[oid]["topics"]
    for oid in ("vehicle", "electronics_bay", "electrical_grid"):
        assert "/electrical/battery_voltage" in objs[oid]["topics"]
    # abstract objects: no position, kept in the object tree
    for oid in ("telecom_net", "electrical_grid"):
        assert objs[oid]["abstract"] is True and objs[oid]["state"] == "active"
    # satellite is onboard before SECO and separates at T+520
    sat = objs["satellite"]
    assert sat["born"] == 0.0 and sat["died"] is None and sat["parent"] == "kick_stage"
    # ...and IDLE while riding onboard (T+0..520): alive, position topic
    # emitting, but not drawn; ACTIVE from separation on
    assert sat["idle"] == [[0.0, 520.0]] and sat["state"] == "active"
    assert all("idle" not in o for o in d["objects"] if o["id"] != "satellite")
    # boat + control center are stationary ground/sea vehicles with geometry
    assert objs["boat"]["geometry"]["type_name"] == "cube"
    assert objs["control_center"]["geometry"]["type_name"] == "cube"
    assert earth["geometry"] is None
    names = {e["name"] for e in d["events"]}
    assert {"liftoff", "max-Q", "MECO-1", "staging", "fairing-separation",
            "MECO-2", "kick-ignition", "SECO", "satellite-separation"} <= names
    # dead objects: booster and fairings die before the end of the recording
    assert objs["booster"]["died"] == 481.0 and objs["booster"]["state"] == "deactivated"
    assert objs["fairing_a"]["died"] == 431.5 and objs["fairing_b"]["died"] == 431.5
    assert objs["booster"]["died"] < d["duration_s"]
    # overlapping segments exist (return burn overlaps stage 2 burn)
    segs = d["segments"]
    assert len(segs) == 7
    ret = next(s for s in segs if s["name"] == "booster return")
    s2 = next(s for s in segs if s["name"] == "stage 2 burn")
    assert ret["t_start"] < s2["t_end"] and ret["t_end"] > s2["t_start"]
    # kick stage is its own object
    kick = objs["kick_stage"]
    assert kick["born"] == 460.0 and kick["parent"] == "vehicle"
    assert kick["position_type"] == "ephemeris"


def test_time_varying_subscriptions_in_demo():
    """The demo recording exercises genuine subscription changes: every change
    is a new full-list TopicList record on /mviz/objects/<id>/topics."""
    d = get_catalog()
    objs = {o["id"]: o for o in d["objects"]}

    # every object: records are time-ordered, never identical consecutively
    for o in d["objects"]:
        conn = o["connections"]
        assert len(conn["t"]) == len(conn["topics"]) and conn["t"]
        assert all(b >= a for a, b in zip(conn["t"], conn["t"][1:]))
        assert all(a != b for a, b in zip(conn["topics"], conn["topics"][1:]))

    # booster: thrust dropped at MECO-1 (150), everything gone at impact (481)
    booster = objs["booster"]["connections"]
    assert booster["t"] == [0.0, 150.0, 481.0]
    assert "/propulsion/booster/thrust" in booster["topics"][0]
    assert "/propulsion/booster/thrust" not in booster["topics"][1]
    assert booster["topics"][2] == []
    # the union still lists every path ever connected (timeline rows)
    assert len(objs["booster"]["topics"]) == 5

    # satellite: no record before separation — first list at T+520
    assert objs["satellite"]["connections"]["t"] == [520.0]
    # antenna: status channel joins at fairing-separation (200)
    antenna = objs["antenna"]["connections"]
    assert antenna["t"] == [0.0, 200.0]
    assert antenna["topics"][0] == ["/attitude/antenna"]
    assert "/status/antenna/status" in antenna["topics"][1]
    # vehicle: stage-2 thrust dropped at MECO-2 (450)
    vehicle = objs["vehicle"]["connections"]
    assert vehicle["t"] == [0.0, 450.0]
    assert "/propulsion/vehicle/thrust" not in vehicle["topics"][1]
    # fairings: empty list at impact (431.5)
    for oid in ("fairing_a", "fairing_b"):
        conn = objs[oid]["connections"]
        assert conn["t"] == [0.0, 431.5] and conn["topics"][-1] == []
    # abstract electrical grid gains the satellite battery channel at separation
    grid = objs["electrical_grid"]["connections"]
    assert grid["t"] == [0.0, 520.0]
    assert "/payload/satellite/battery_voltage" not in grid["topics"][0]
    assert "/payload/satellite/battery_voltage" in grid["topics"][1]


def test_subscription_history_roundtrip(tmp_path):
    """Arbitrary full-list histories (late first record, empty list) survive
    the write/read round trip and the union is still exposed per object."""
    rec = _mini_rec(extra_topic=True)
    obj = rec["objects"][0]
    obj["connections"] = {
        "t": [2.0, 5.0, 8.0],
        "topics": [["/status/v/alt", "/status/v/speed"], ["/status/v/speed"], []],
    }
    bag = BagReader(_write_bag_safe(tmp_path / "subs.bag", rec))
    cat = bag.catalog
    assert cat["parse_errors"] == []
    o = next(o for o in cat["objects"] if o["id"] == "v")
    assert o["connections"]["t"] == [2.0, 5.0, 8.0]
    assert o["connections"]["topics"] == [
        ["/status/v/alt", "/status/v/speed"], ["/status/v/speed"], []]
    assert set(o["topics"]) == {"/status/v/alt", "/status/v/speed"}  # union


def test_meta_endpoint():
    r = client.get("/api/meta")
    assert r.status_code == 200
    m = r.json()
    assert m["name"] == "invented-ascent-multipart"
    assert m["n_objects"] == 13
    assert m["n_topics"] == 73  # 62 user + 11 generated
    assert m["n_events"] == 13
    assert m["n_errors"] == 0
    assert m["bag"] == "invented-ascent-multipart.bag"
    assert m["duration_s"] == 6000.0
    assert "n_parts" not in m  # n_parts is gone


def test_index_served():
    r = client.get("/")
    assert r.status_code == 200
    assert b"cesium" in r.content.lower()


def test_generated_position_window_binary():
    # each positioned object's position is served from its generated stored
    # topic /mviz/position/<id> through the normal topics endpoint
    h, cols = get_window("mviz/position/vehicle")
    assert h["ros_type"] == "missionviz_msgs/EphemerisSample" and h["encoding"] == "bin"
    t = cols["t"]
    assert h["count"] == len(t) == 6001  # deterministic 1 Hz snapshot grid over 6000 s
    assert t[0] == 0.0 and abs(t[-1] - 6000.0) < 1e-6
    assert {"x", "y", "z", "vx", "vy", "vz"} <= set(cols)  # ECEF Cartesian state
    # EphemerisSample attitude (full RelativeState mirror): quaternion
    # (w-first on the wire), angular velocity, 36 covariance columns
    assert {"qw", "qx", "qy", "qz", "wx", "wy", "wz"} <= set(cols)
    assert {f"cov{i}" for i in range(36)} <= set(cols)
    q = np.stack([cols["qw"], cols["qx"], cols["qy"], cols["qz"]], axis=1)
    assert np.allclose(np.linalg.norm(q, axis=1), 1.0, atol=1e-6)  # unit quaternions
    assert not np.allclose(q[0], [1.0, 0.0, 0.0, 0.0])  # real attitude, not identity
    # decimation: max_points caps the served count
    h2, cols2 = get_window("mviz/position/vehicle", max_points=500)
    assert h2["count"] == len(cols2["t"]) == 500
    # time window: only samples inside [t0, t1]
    h3, cols3 = get_window("mviz/position/vehicle", t0=100.0, t1=200.0)
    assert len(cols3["t"]) == 101
    assert cols3["t"].min() >= 100.0 and cols3["t"].max() <= 200.0
    # ETag / immutable caching headers are set
    r = client.get("/api/topics/mviz/position/vehicle", params={"max_points": 100})
    assert r.headers.get("etag") and "immutable" in r.headers.get("cache-control", "")


def test_ephemeris_data_topic_attitude():
    # the /ephemeris/<id> data topics carry the same attitude fields
    h, cols = get_window("ephemeris/vehicle")
    assert h["ros_type"] == "missionviz_msgs/EphemerisSample"
    assert {"qw", "qx", "qy", "qz", "wx", "wy", "wz"} <= set(cols)
    assert {f"cov{i}" for i in range(36)} <= set(cols)
    q = np.stack([cols["qw"], cols["qx"], cols["qy"], cols["qz"]], axis=1)
    assert np.allclose(np.linalg.norm(q, axis=1), 1.0, atol=1e-6)
    # generated-position and data-topic attitude agree at t=0
    _, vcols = get_window("mviz/position/vehicle", t0=0.0, t1=0.0)
    assert cols["qw"][0] == pytest.approx(vcols["qw"][0], abs=1e-6)
    assert cols["qz"][0] == pytest.approx(vcols["qz"][0], abs=1e-6)


def test_attitude_quaternion_topic():
    h, cols = get_window("attitude/vehicle")
    assert h["ros_type"] == "geometry_msgs/QuaternionStamped"
    assert set(cols) == {"t", "w", "x", "y", "z"}
    # the vehicle's attitude is NOT identity: it pitches over during ascent
    q = np.stack([cols["w"], cols["x"], cols["y"], cols["z"]], axis=1)
    assert any(not np.allclose(row, [1.0, 0.0, 0.0, 0.0]) for row in q)
    # quaternions are unit norm
    assert np.allclose(np.linalg.norm(q, axis=1), 1.0, atol=1e-3)


def test_scalar_step_and_const_topics():
    # sparse step topic: only samples on change, not every 0.5 s
    h, cols = get_window("environment/sun/illumination")
    assert h["ros_type"] == "std_msgs/Float64"
    assert list(cols["t"]) == [0.0, 3667.5]
    assert list(cols["v"]) == [0.0, 1.0]  # ordered night -> day transition
    _, wind = get_window("environment/wind/speed")
    assert wind["v"].min() > 0.0
    _, rpm = get_window("status/boat/shaft_rpm")
    assert rpm["v"].min() > 0.0 and len(np.unique(rpm["v"])) > 2  # numeric, not binary
    # const topics: a single sample
    _, name = get_window("status/satellite/name")
    assert name["v"] == ["SAT-7"]
    _, mass = get_window("status/satellite/mass")
    assert list(mass["v"]) == [550.0]
    _, staff = get_window("status/control_center/staff_count")
    assert list(staff["v"]) == [42.0]


def test_satellite_orbit_and_snapshot_grid():
    # generated position topic: deterministic 1 Hz position grid from T+0
    # (the satellite rides onboard before the T+520 separation)
    h, cols = get_window("mviz/position/satellite", max_points=24000)
    t = cols["t"]
    assert h["count"] == len(t) == 6001
    assert np.diff(t).max() <= 1.0 + 1e-9
    # orbit after SECO: stays above 200 km, below 600 km (elliptical)
    m = t >= 520.0
    r = np.sqrt(cols["x"] ** 2 + cols["y"] ** 2 + cols["z"] ** 2)
    alt = r[m] - 6_371_000.0
    assert alt.min() > 200_000
    assert alt.max() < 600_000
    # the high-rate /ephemeris/satellite data topic keeps its finer grid
    h2, cols2 = get_window("ephemeris/satellite", max_points=24000)
    dts = np.diff(cols2["t"])
    assert dts.min() >= 0.25 - 1e-9 and dts.max() <= 0.5 + 1e-9


def test_topic_lifetimes_and_kick_stage():
    d = get_catalog()
    topics = {t["path"]: t for t in d["topics"]}
    assert topics["/propulsion/vehicle/thrust"]["t_start"] == 154.0
    assert topics["/propulsion/vehicle/thrust"]["t_end"] == 450.0
    kth = topics["/propulsion/kick_stage/thrust"]
    assert kth["t_start"] == 460.0 and kth["t_end"] == 520.0
    objs = {o["id"]: o for o in d["objects"]}
    # booster position topic lifetime ends at its death
    booster = objs["booster"]
    assert booster["position_t_end"] == booster["died"] == 481.0
    _, cols = get_window("mviz/position/booster")
    assert cols["t"].max() <= booster["died"] + 1e-6


def test_unknown_topic_404():
    r = client.get("/api/topics/nope/nothing")
    assert r.status_code == 404
    # unknown data path also 404s (not 500)
    r = client.get("/api/topics/status/no_such/topic")
    assert r.status_code == 404
    # unknown generated position path also 404s
    r = client.get("/api/topics/mviz/position/no_such_object")
    assert r.status_code == 404


def test_window_clamping_and_decimation_edges():
    # t0/t1 are clamped into [0, duration]
    h, cols = get_window("mviz/position/vehicle", t0=-50.0, t1=1e9)
    assert cols["t"].min() >= 0.0 and cols["t"].max() <= 6000.0 + 1e-6
    # max_points=1 edge -> exactly one sample
    h1, cols1 = get_window("mviz/position/vehicle", max_points=1)
    assert h1["count"] == len(cols1["t"]) == 1
    # max_points above the sample count -> everything, no error
    h2, cols2 = get_window("status/vehicle/speed", max_points=10**9)
    assert h2["count"] == len(cols2["t"]) == 12001  # 0.5 s grid over 6000 s
    # a window inside a dead object's lifetime past its position_t_end is empty, not an error
    h3, cols3 = get_window("mviz/position/booster", t0=600.0, t1=700.0)
    assert h3["count"] == 0
    # window starting exactly at an object's born includes that sample
    h4, cols4 = get_window("mviz/position/kick_stage", t0=460.0, t1=461.0)
    assert cols4["t"].min() == 460.0


def test_etag_revalidation_304():
    r = client.get("/api/topics/mviz/position/vehicle", params={"max_points": 100})
    etag = r.headers["etag"]
    assert etag
    r2 = client.get("/api/topics/mviz/position/vehicle", params={"max_points": 100},
                    headers={"If-None-Match": etag})
    assert r2.status_code == 304
    assert r2.headers["etag"] == etag
    # a different window has a different etag and still returns 200
    r3 = client.get("/api/topics/mviz/position/vehicle", params={"max_points": 200})
    assert r3.status_code == 200 and r3.headers["etag"] != etag


def test_text_and_event_envelopes():
    # String topics are served as a small JSON envelope, not binary columns
    r = client.get("/api/topics/status/satellite/name")
    assert r.status_code == 200
    assert "json" in r.headers.get("content-type", "")
    d = decode_window(r.content)
    assert d["encoding"] == "json" and d["series"]["v"] == ["SAT-7"]
    # events carry t / name / kind in the catalog
    cat = get_catalog()
    for ev in cat["events"]:
        assert {"t", "name", "kind"} <= set(ev)
        assert isinstance(ev["t"], (int, float))
    kinds = {ev["kind"] for ev in cat["events"]}
    assert {"imported", "derived"} <= kinds
    # the demo bag defines event styling in the messages: shape + color per
    # event, consistent within each kind group (EventStyleRule)
    groups = {}
    for ev in cat["events"]:
        assert {"shape", "color"} <= set(ev), ev
        groups.setdefault(ev["kind"], set()).add((ev["shape"], ev["color"]))
    for kind, styles in groups.items():
        assert len(styles) == 1, f"kind {kind!r} has inconsistent styling: {styles}"
    # segments carry name + bounds
    for s in cat["segments"]:
        assert {"name", "t_start", "t_end"} <= set(s) and s["t_start"] < s["t_end"]


def _mini_rec(name="mini", extra_topic=False, duration=10.0):
    """A minimal valid schema-3.0 recording dict (flat topics + one positioned
    object), built through the model API (which derives the generated
    /mviz/position/v topic + PositionRef link at to_dict() time)."""
    rec = Recording(name, EPOCH, duration)
    rec.add_event(Event(1.0, "test-event", "imported"))
    rec.add_segment(Segment("burn", 0.0, duration))
    paths = ["/status/v/alt"]
    rec.add_topic(DataTopic("/status/v/alt", "scalar",
                            {"t": [0.0, duration], "v": [0.0, 100.0]},
                            name="alt", units="m"))
    if extra_topic:
        paths.append("/status/v/speed")
        rec.add_topic(DataTopic("/status/v/speed", "scalar",
                                {"t": [0.0, duration], "v": [0.0, 50.0]},
                                name="speed", units="m/s"))
    v = MissionObject("v", "V")
    v.add_snapshot(0.0,
                   position=EphemerisPosition((6.4e6, 0.0, 0.0),
                                              frame_id="ecef", object_id="v"),
                   geometry=PrimitiveGeometry("cube", scale=(1.0, 1.0, 2.0)))
    v.add_snapshot(duration,
                   position=EphemerisPosition((6.4e6, 0.0, 100.0),
                                              frame_id="ecef", object_id="v"))
    v.set_topics(0.0, *paths)
    rec.add_object(v)
    return rec.to_dict()


def test_event_positions_in_catalog(tmp_path):
    # events may carry a location as one of the two position messages
    # (EphemerisSample = absolute, RelativeState = TF-relative)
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
    rec = BagReader(_write_bag_safe(tmp_path / "pos.bag", mini))
    try:
        evs = {e["name"]: e for e in rec.events}
        assert "position" not in evs["plain"]
        assert evs["eph"]["position"] == {"type": "ephemeris", "position": [1.0, 2.0, 3.0],
                                          "orientation": [1.0, 0.0, 0.0, 0.0],
                                          "frame": 1, "time_system": 0,
                                          "center_body": "EARTH", "frame_id": "ecef"}
        assert evs["rel"]["position"]["type"] == "relative"
        assert evs["rel"]["position"]["reference_id"] == "v"
        assert evs["rel"]["position"]["position"] == [0.0, 0.0, 6.0]
        assert evs["rel"]["position"]["orientation"] == [1.0, 0.0, 0.0, 0.0]
    finally:
        rec.close()


def test_bag_without_objects_refused(tmp_path):
    """A recording dict without objects yields a bag with no /mviz/objects
    topic — the reader refuses it."""
    rec = {"name": "no-objects", "epoch": EPOCH, "duration_s": 10.0,
           "events": [], "segments": [], "topics": []}
    path = _write_bag_safe(tmp_path / "no-objects.bag", rec)
    with pytest.raises(ValueError, match="no /mviz/objects"):
        BagReader(path)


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
    # build a minimal valid object-based bag with the missionviz_msgs writer
    bag_path = _write_bag_safe(tmp_path / "mini.bag", _mini_rec("mini"))
    try:
        r = client.post("/api/recording?filename=mini.bag", content=bag_path.read_bytes())
        assert r.status_code == 200 and r.json()["name"] == "mini"
        assert client.get("/api/meta").json()["name"] == "mini"
        # the uploaded object's generated position topic is served
        h, cols = get_window("mviz/position/v")
        assert h["ros_type"] == "missionviz_msgs/EphemerisSample"
        assert list(cols["z"]) == [0.0, 100.0]
        h, cols = get_window("status/v/alt")
        assert list(cols["v"]) == [0.0, 100.0]
    finally:
        # restore the recording this session started with (read-only re-upload)
        _restore_original_recording()
    assert client.get("/api/meta").json()["name"] == _ORIGINAL_NAME


def test_upload_invalid_rejected(tmp_path):
    r = client.post("/api/recording?filename=x.bag", content=b"this is not a bag")
    assert r.status_code == 400
    r = client.post("/api/recording?filename=x.json", content=b"#ROSBAG V2.0\n{}")
    assert r.status_code == 400
    # a bag without the objects topic is refused at the HTTP layer too
    no_obj = _write_bag_safe(tmp_path / "no-objects.bag",
                             {"name": "x", "epoch": EPOCH, "duration_s": 1.0,
                              "events": [], "segments": [], "topics": []})
    r = client.post("/api/recording?filename=no-objects.bag", content=no_obj.read_bytes())
    assert r.status_code == 400
    assert client.get("/api/meta").json()["name"] == _ORIGINAL_NAME


# ---------------- Rosbag builder + reload/watch ----------------

from rosbags.rosbag1 import Reader  # noqa: E402

from missionviz.translator import Rosbag  # noqa: E402
from missionviz_msgs import get_typestore  # noqa: E402
from missionviz_msgs.bagio import (META_TOPIC, OBJECTS_TOPIC,  # noqa: E402
                                   connections_topic, position_link_topic)
from missionviz.translator import meta_fields, object_fields  # noqa: E402
from missionviz_msgs.types import epoch_to_ns  # noqa: E402


def test_rosbag_builder_append_roundtrip(tmp_path):
    bag_path = _check_write_target(tmp_path / "built.bag")
    rec = {
        "name": "built", "epoch": EPOCH, "duration_s": 10.0,
        "events": [], "segments": [],
        "topics": [
            {"path": "/status/v/speed", "name": "speed", "type": "scalar", "units": "m/s",
             "frame": "", "t_start": 0.0, "t_end": 1.0},
            {"path": "/status/v/label", "name": "label", "type": "text", "units": "",
             "frame": "", "t_start": 0.0, "t_end": 0.0},
            # generated position topic, declared in meta like any topic
            {"path": "/mviz/position/v", "name": "position", "type": "ephemeris",
             "units": "m,m/s,m/s^2", "frame": "ECEF", "t_start": 0.0, "t_end": 0.0,
             "const": False, "interp": "", "max_points": 0, "generated": True},
        ],
        "objects": [{
            "id": "v", "label": "V", "parent": "",
            "samples": [{
                "t": 0.0,
                "geometry": {"type": "cube", "scale": [1.0, 1.0, 2.0]},
            }],
            "connections": {"t": [0.0], "topics": [["/status/v/speed", "/status/v/label"]]},
            "position_refs": {"t": [0.0], "topics": ["/mviz/position/v"]},
        }],
    }
    with Rosbag(bag_path, epoch=EPOCH) as bag:
        bag.append(META_TOPIC, 0.0, latching=True, msg_type="missionviz_msgs/RecordingMeta",
                   fields=meta_fields(rec))
        for obj in rec["objects"]:
            for s in obj["samples"]:
                bag.append(OBJECTS_TOPIC, float(s["t"]), msg_type="missionviz_msgs/Object",
                           fields=object_fields(obj, s))
            conn = obj.get("connections")
            if conn:
                for t, paths in zip(conn["t"], conn["topics"]):
                    bag.append(connections_topic(obj["id"]), float(t),
                               msg_type="missionviz_msgs/TopicList",
                               fields={"topics": list(paths)})
        bag.append_series("/status/v/speed", "std_msgs/Float64", t=[0.0, 0.5, 1.0], v=[1.0, 2.0, 3.0])
        bag.append("/status/v/label", 0.0, msg_type="std_msgs/String", fields={"data": "hello"})
        # generated position topic + the object's PositionRef link record
        bag.append_series("/mviz/position/v", "missionviz_msgs/EphemerisSample",
                          t=[0.0], position=[[6.4e6, 0.0, 0.0]],
                          frame=1, frame_id="ecef", object_id="v")
        bag.append(position_link_topic("v"), 0.0,
                   msg_type="missionviz_msgs/PositionRef",
                   fields={"topic": "/mviz/position/v"})
    # atomic publish: bag exists, no leftover tmp
    assert bag_path.exists() and not Path(str(bag_path) + ".tmp").exists()
    ts = get_typestore()
    with Reader(bag_path) as r:
        conns = {c.topic: c for c in r.connections}
        assert set(conns) == {META_TOPIC, OBJECTS_TOPIC, connections_topic("v"),
                              position_link_topic("v"), "/mviz/position/v",
                              "/status/v/speed", "/status/v/label"}
        # latched meta with the flat topic catalog
        meta = ts.deserialize_ros1(next(iter(r.messages(connections=[conns[META_TOPIC]])))[2],
                                   conns[META_TOPIC].msgtype)
        assert meta.name == "built" and meta.epoch == EPOCH and meta.duration_s == 10.0
        assert [(t.topic, t.ros_type) for t in meta.topics] == [
            ("/status/v/speed", "std_msgs/Float64"), ("/status/v/label", "std_msgs/String"),
            ("/mviz/position/v", "missionviz_msgs/EphemerisSample")]
        # object snapshot on /mviz/objects
        raw_obj = next(iter(r.messages(connections=[conns[OBJECTS_TOPIC]])))[2]
        obj_msg = ts.deserialize_ros1(raw_obj, conns[OBJECTS_TOPIC].msgtype)
        assert obj_msg.id == "v" and obj_msg.label == "V" and obj_msg.state == 0
        # position is NOT part of the Object message anymore (generated topic)
        assert not hasattr(obj_msg, "position_kind")
        assert obj_msg.has_geometry and obj_msg.geometry.type == 1  # CUBE
        # per-object topic connections
        raw_conn = next(iter(r.messages(connections=[conns[connections_topic("v")]])))[2]
        conn_msg = ts.deserialize_ros1(raw_conn, conns[connections_topic("v")].msgtype)
        assert list(conn_msg.topics) == ["/status/v/speed", "/status/v/label"]
        msgs = list(r.messages(connections=[conns["/status/v/speed"]]))
        assert [ts.deserialize_ros1(raw, conns["/status/v/speed"].msgtype).data
                for _, _, raw in msgs] == [1.0, 2.0, 3.0]
        # stamps = epoch + t (ns)
        epoch_ns = epoch_to_ns(EPOCH)
        assert [t for _, t, _ in msgs] == [epoch_ns, epoch_ns + 500_000_000, epoch_ns + 10**9]
        s = ts.deserialize_ros1(next(iter(r.messages(connections=[conns["/status/v/label"]])))[2],
                                conns["/status/v/label"].msgtype)
        assert s.data == "hello"
    # the reader accepts the builder-produced bag
    rec_built = BagReader(bag_path)
    try:
        assert rec_built.catalog["schema_version"] == "3.0-bag"
        assert rec_built.catalog["parse_errors"] == []
        assert [t["path"] for t in rec_built.catalog["topics"]] == [
            "/status/v/speed", "/status/v/label", "/mviz/position/v"]
        assert rec_built.catalog["objects"][0]["topics"] == ["/status/v/speed", "/status/v/label"]
        assert rec_built.catalog["objects"][0]["position_topic"] == "/mviz/position/v"
        assert rec_built.catalog["objects"][0]["position_refs"] == {
            "t": [0.0], "topics": ["/mviz/position/v"]}
    finally:
        rec_built.close()
    # write_bag (dict API) is built on the same builder
    p2 = _write_bag_safe(tmp_path / "dict.bag", _mini_rec("dictbag"))
    with Reader(p2) as r:
        topics = {c.topic for c in r.connections}
        assert {"/status/v/alt", OBJECTS_TOPIC, connections_topic("v"), META_TOPIC} <= topics


def test_reload_endpoint_and_diff(tmp_path):
    # SAFETY: the app is pointed at a bag under tmp_path and only that tmp
    # file is rewritten. main_mod.RECORDING.path of the demo bag is never a
    # write target (guarded by _write_bag_safe).
    live = tmp_path / "live.bag"
    _write_bag_safe(live, _mini_rec("live", extra_topic=False, duration=10.0))
    with _recording_at(live):
        # re-reading an unchanged file reports no change
        r = client.post("/api/reload")
        assert r.status_code == 200 and r.json()["changed"] is False
        # overwrite the TMP file with a new revision (extra topic, longer duration)
        _write_bag_safe(live, _mini_rec("live", extra_topic=True, duration=20.0))
        r = client.post("/api/reload")
        assert r.status_code == 200
        d = r.json()
        assert d["changed"] is True
        assert d["added_topics"] == ["/status/v/speed"]
        assert d["duration_s"] == [10.0, 20.0]
        assert d["schema_version"] == ["3.0-bag", "3.0-bag"]
        # changed topic: alt t_end 10 -> 20
        alt = next(c for c in d["changed_topics"] if c["topic"] == "/status/v/alt")
        assert alt["t1"] == [10.0, 20.0]
        # the API now serves the new revision
        assert client.get("/api/meta").json()["duration_s"] == 20.0
        h, cols = get_window("status/v/speed")
        assert list(cols["v"]) == [0.0, 50.0]
        # reloading again with no file change -> changed: false
        d2 = client.post("/api/reload").json()
        assert d2["changed"] is False


def test_watcher_detects_file_change(tmp_path):
    # SAFETY: the watcher polls the app's RECORDING.path, which this test
    # points at a TMP copy via _recording_at; the mini bag is written only to
    # that tmp file. generator/cases/launch/ is never written.
    watched = tmp_path / "watched.bag"
    _write_bag_safe(watched, _mini_rec("watched", extra_topic=False))
    with _recording_at(watched):
        w = main_mod.WATCHER
        w.reset_baseline()
        assert w.check_once() is None  # no change yet
        _write_bag_safe(watched, _mini_rec("watched", extra_topic=True))
        diff = w.check_once()
        assert diff is not None and diff["changed"] is True
        assert diff["added_topics"] == ["/status/v/speed"]
        assert w.last_event["type"] == "bag"
        # the app reloaded the tmp file and serves the new revision
        meta = client.get("/api/meta").json()
        assert meta["name"] == "watched" and meta["n_topics"] == 3  # 2 user + 1 generated


def _kind_switch_rec():
    """Visiting vehicle: ephemeris cruise -> relative approach (station) ->
    relative with a changed reference parent (tug) -> ephemeris departure.
    Built through the model API (generated topics + links derived at to_dict)."""
    rec = Recording("switch", EPOCH, 100.0)
    station = MissionObject("station", "Station")
    station.add_snapshot(0.0, position=EphemerisPosition((6.4e6, 0.0, 0.0),
                                                         frame_id="ecef", object_id="station"))
    rec.add_object(station)
    tug = MissionObject("tug", "Tug")
    tug.add_snapshot(0.0, position=EphemerisPosition((6.45e6, 0.0, 0.0),
                                                    frame_id="ecef", object_id="tug"))
    rec.add_object(tug)
    vv = MissionObject("visiting_vehicle", "Visiting vehicle")
    vv.add_snapshot(0.0, position=EphemerisPosition((6.5e6, 0.0, 0.0),      # cruise (absolute)
                                                    frame_id="ecef", object_id="visiting_vehicle"))
    vv.add_snapshot(40.0, position=RelativePosition("station", "visiting_vehicle",
                                                   (0.0, 0.0, 100.0)))       # approach
    vv.add_snapshot(60.0, position=RelativePosition("station", "visiting_vehicle",
                                                   (0.0, 0.0, 10.0)))
    vv.add_snapshot(70.0, position=RelativePosition("tug", "visiting_vehicle",
                                                   (0.0, 0.0, 5.0)))         # reference switch
    vv.add_snapshot(90.0, position=EphemerisPosition((6.6e6, 0.0, 0.0),      # departure
                                                    frame_id="ecef", object_id="visiting_vehicle"))
    rec.add_object(vv)
    return rec.to_dict()


def test_position_kind_switching_endpoints(tmp_path):
    """Mid-recording position kind / reference changes are legal: the catalog
    exposes one segment per contiguous run and each segment topic is served
    over HTTP with its own message type. No parse errors are raised."""
    bag = tmp_path / "switch.bag"
    _write_bag_safe(bag, _kind_switch_rec())
    with _recording_at(bag):
        cat = get_catalog()
        assert cat["parse_errors"] == []
        vv = next(o for o in cat["objects"] if o["id"] == "visiting_vehicle")
        segs = vv["position_segments"]
        assert [s["kind"] for s in segs] == [
            "ephemeris", "relative_state", "relative_state", "ephemeris"]
        assert [s["topic"] for s in segs] == [
            "/mviz/position/visiting_vehicle",
            "/mviz/position/visiting_vehicle/2",
            "/mviz/position/visiting_vehicle/3",
            "/mviz/position/visiting_vehicle/4",
        ]
        assert segs[1]["reference_id"] == "station"
        assert segs[2]["reference_id"] == "tug"
        assert (segs[1]["t0"], segs[1]["t1"]) == (40.0, 60.0)
        # single-value fields still describe the first segment
        assert vv["position_type"] == "ephemeris"
        assert vv["position_topic"] == "/mviz/position/visiting_vehicle"
        # the object links to one generated topic per segment, at segment starts
        assert vv["position_refs"] == {
            "t": [0.0, 40.0, 70.0, 90.0],
            "topics": ["/mviz/position/visiting_vehicle",
                       "/mviz/position/visiting_vehicle/2",
                       "/mviz/position/visiting_vehicle/3",
                       "/mviz/position/visiting_vehicle/4"],
        }
        # every segment topic is served with its own message type
        d, cols = get_window("mviz/position/visiting_vehicle", t0=0.0, t1=100.0)
        assert d["ros_type"] == "missionviz_msgs/EphemerisSample"
        assert list(cols["x"]) == [6.5e6]
        d, _ = get_window("mviz/position/visiting_vehicle/2", t0=0.0, t1=100.0)
        assert d["ros_type"] == "missionviz_msgs/RelativeState"
        assert d["string_columns"]["reference_id"] == ["station", "station"]
        d, _ = get_window("mviz/position/visiting_vehicle/3", t0=0.0, t1=100.0)
        assert d["ros_type"] == "missionviz_msgs/RelativeState"
        assert d["string_columns"]["reference_id"] == ["tug"]
        d, cols = get_window("mviz/position/visiting_vehicle/4", t0=0.0, t1=100.0)
        assert d["ros_type"] == "missionviz_msgs/EphemerisSample"
        assert list(cols["x"]) == [6.6e6]
