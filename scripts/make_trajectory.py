"""Generate an invented multi-part launch recording -> data/recording.json.

Scenario (all invented, plausible-looking):
  - stage 1 (booster) burns 0-150 s, MECO-1, staging at 152 s
  - booster flies on ballistically and impacts ~481 s
  - stage 2 burns 154-450 s; fairing halves separate at 200 s and fall
    back, impacting ~432 s; MECO-2 at 450 s
  - kick stage burns 460-520 s, SECO at 520 s, coast to 600 s

One file = one recording: parts (each with topics + lifetime), events
(imported + derived), segments, epoch. Launch site 0 N, 52.78 W.
"""

import json
import math
from pathlib import Path

import numpy as np

DT = 0.5          # s
T = 600.0         # s, recording duration
LAT0, LON0 = 0.0, -52.78
M_PER_DEG = 111_320.0

# Vehicle keyframes: (t_s, alt_m, downrange_m, speed_mps)
KF = [
    (0,   0,        0,         0),
    (10,  1_200,    50,        150),
    (60,  25_000,   3_000,     900),
    (150, 90_000,   55_000,    2_200),   # MECO-1
    (152, 92_000,   57_000,    2_200),
    (154, 94_000,   59_000,    2_250),   # stage 2 ignition
    (200, 125_000,  160_000,   3_100),   # fairing separation
    (300, 165_000,  500_000,   4_300),
    (450, 195_000,  1_500_000, 5_600),   # MECO-2
    (460, 198_000,  1_580_000, 5_700),   # kick ignition
    (520, 240_000,  2_400_000, 7_600),   # SECO
    (600, 260_000,  3_200_000, 7_600),
]

OUT = Path(__file__).resolve().parent.parent / "data" / "recording.json"


def rnd(arr):
    return [round(float(x), 3) for x in arr]


def trim(t, *arrs, t_start, t_end):
    """Keep only samples inside the topic lifetime [t_start, t_end]."""
    t = np.asarray(t)
    m = (t >= t_start - 1e-9) & (t <= t_end + 1e-9)
    return t[m], *[np.asarray(a)[m] for a in arrs]


def pos_topic(t, lat, lon, alt, t_start, t_end):
    t, lat, lon, alt = trim(t, lat, lon, alt, t_start=t_start, t_end=t_end)
    return {
        "name": "position", "type": "position_lla", "units": ["deg", "deg", "m"],
        "frame": "LLA", "t_start": t_start, "t_end": t_end,
        "series": {"t": rnd(t), "lat": rnd(lat), "lon": rnd(lon), "alt": rnd(alt)},
    }


def scalar_topic(name, units, t, v, t_start, t_end):
    t, v = trim(t, v, t_start=t_start, t_end=t_end)
    return {
        "name": name, "type": "scalar", "units": units,
        "t_start": t_start, "t_end": t_end,
        "series": {"t": rnd(t), "v": rnd(v)},
    }


def tf_topic(t_start, t_end):
    """ROS-style TF: part body-frame orientation as quaternions (w,x,y,z).
    Identity here (parts fly upright in ENU); the topic is what the viewer
    uses to orient the 3D model and draw the X/Y/Z arrows."""
    ts = np.arange(t_start, t_end + DT, DT)
    return {
        "name": "TF", "type": "quaternion", "units": "1", "frame": "body",
        "t_start": t_start, "t_end": t_end,
        "series": {"t": rnd(ts), "q": [[1.0, 0.0, 0.0, 0.0]] * len(ts)},
    }


def main() -> None:
    t = np.arange(0.0, T + DT, DT)
    alt = np.interp(t, [k[0] for k in KF], [k[1] for k in KF])
    down = np.interp(t, [k[0] for k in KF], [k[2] for k in KF])
    spd = np.interp(t, [k[0] for k in KF], [k[3] for k in KF])
    lat = LAT0 + 0.6 * np.sin(np.pi * t / T)
    lon = LON0 + down / M_PER_DEG / np.cos(np.radians(lat))

    # ---- derived event: max-Q (simple exponential atmosphere) ----
    q = 0.5 * 1.225 * np.exp(-alt / 8500.0) * spd**2
    t_maxq = float(t[int(np.argmax(q))])

    # ---- booster: rides along until staging (152 s), then ballistic ----
    t_stag = 152.0
    g = 9.0
    tau = t - t_stag
    after = t > t_stag
    b_alt = alt.copy()
    b_down = down.copy()
    b_spd = spd.copy()
    b_alt[after] = 92_000 + 1_200 * tau[after] - 0.5 * g * tau[after] ** 2
    b_down[after] = 57_000 + 2_000 * tau[after]
    vy = 1_200 - g * tau[after]
    b_spd[after] = np.sqrt(2_000**2 + vy**2)
    b_alt = np.maximum(b_alt, 0.0)
    hit = np.nonzero(after & (b_alt <= 0))[0]
    t_impact_b = float(t[hit[0]]) if hit.size else T
    b_lon = LON0 + b_down / M_PER_DEG / np.cos(np.radians(lat))

    # ---- fairing halves: detach at 200 s with small lateral kick ----
    t_fair = 200.0
    tau_f = t - t_fair
    after_f = t > t_fair
    f_base_alt = float(alt[t <= t_fair][-1])
    f_base_down = float(down[t <= t_fair][-1])
    f_base_lat = float(lat[t <= t_fair][-1])
    f_alt = alt.copy()
    f_down = down.copy()
    f_spd = spd.copy()
    f_alt[after_f] = f_base_alt + 500 * tau_f[after_f] - 0.5 * g * tau_f[after_f] ** 2
    f_down[after_f] = f_base_down + 3_000 * tau_f[after_f]
    vyf = 500 - g * tau_f[after_f]
    f_spd[after_f] = np.sqrt(3_000**2 + vyf**2)
    f_alt = np.maximum(f_alt, 0.0)
    hitf = np.nonzero(after_f & (f_alt <= 0))[0]
    t_impact_f = float(t[hitf[0]]) if hitf.size else T
    f_lat_a = lat.copy()
    f_lat_b = lat.copy()
    f_lat_a[after_f] = f_base_lat + 0.05 * tau_f[after_f] / max(t_impact_f - t_fair, 1)
    f_lat_b[after_f] = f_base_lat - 0.05 * tau_f[after_f] / max(t_impact_f - t_fair, 1)
    f_lon = LON0 + f_down / M_PER_DEG / np.cos(np.radians(lat))

    # ---- thrust topics ----
    def thrust(t0, t1, peak):
        m = (t >= t0) & (t <= t1)
        tt = t[m]
        ramp_up = 1 - np.exp(-(tt - t0) / 4.0)
        ramp_down = 1 - np.clip((tt - (t1 - 10)) / 10.0, 0, 1)
        return tt, peak * ramp_up * ramp_down

    th_b_t, th_b_v = thrust(0, 150, 3500.0)        # kN
    th_2_t, th_2_v = thrust(154, 450, 1200.0)
    th_k_t, th_k_v = thrust(460, 520, 300.0)

    events = [
        {"t": 0.0, "name": "liftoff", "kind": "imported"},
        {"t": round(t_maxq, 1), "name": "max-Q", "kind": "derived"},
        {"t": 150.0, "name": "MECO-1", "kind": "imported"},
        {"t": t_stag, "name": "staging", "kind": "imported",
         "payload": {"frame_edges_killed": ["body:booster->vehicle"]}},
        {"t": 154.0, "name": "stage2-ignition", "kind": "imported"},
        {"t": t_fair, "name": "fairing-separation", "kind": "imported",
         "payload": {"frame_edges_killed": ["body:fairing_a->vehicle", "body:fairing_b->vehicle"]}},
        {"t": 450.0, "name": "MECO-2", "kind": "imported"},
        {"t": 460.0, "name": "kick-ignition", "kind": "imported"},
        {"t": 520.0, "name": "SECO", "kind": "imported"},
        {"t": round(t_impact_f, 1), "name": "fairing-impact", "kind": "derived",
         "payload": {"parts_died": ["fairing_a", "fairing_b"]}},
        {"t": round(t_impact_b, 1), "name": "booster-impact", "kind": "derived",
         "payload": {"parts_died": ["booster"]}},
    ]
    events.sort(key=lambda e: e["t"])

    segments = [
        {"name": "boost (stage 1)", "t_start": 0.0, "t_end": 150.0},
        {"name": "staging coast", "t_start": 150.0, "t_end": 154.0},
        {"name": "stage 2 burn", "t_start": 154.0, "t_end": 450.0},
        {"name": "kick stage burn", "t_start": 460.0, "t_end": 520.0},
        {"name": "coast", "t_start": 520.0, "t_end": T},
    ]

    # ---- Earth environment topics (invented but plausible) ----
    # Sun position for launch site (lat 0, lon -52.78) at epoch 2026-01-01T00:00Z
    decl = np.radians(-23.0)  # solar declination ~Jan 1
    H = np.radians(15.0 * (t / 3600.0 + LON0 / 15.0 - 12.0))  # hour angle
    lat0 = np.radians(LAT0)
    sin_elev = np.sin(lat0) * np.sin(decl) + np.cos(lat0) * np.cos(decl) * np.cos(H)
    elev = np.degrees(np.arcsin(np.clip(sin_elev, -1, 1)))
    azim = np.degrees(np.arctan2(np.sin(H), np.cos(H) * np.sin(lat0) - np.tan(decl) * np.cos(lat0))) + 180.0
    illum = (elev > 0).astype(int)  # 1 = day, 0 = night (integer dtype)
    wind_speed = 5.0 + 4.0 * np.sin(2 * np.pi * t / 240.0) + 2.0 * np.sin(2 * np.pi * t / 37.0)
    wind_dir = 90.0 + 30.0 * np.sin(2 * np.pi * t / T)
    humidity = np.clip(0.75 + 0.12 * np.sin(2 * np.pi * t / 180.0), 0, 1)
    pressure = 101325.0 - 40.0 * np.sin(2 * np.pi * t / 300.0)
    temperature = 288.0 - 3.0 * np.sin(2 * np.pi * t / 360.0)

    parts = [
        {
            # Earth as a part: owns global environment topics + a position anchor
            "id": "earth", "label": "Earth", "parent": None,
            "born": 0.0, "died": None, "model": None,
            "topics": [
                tf_topic(0.0, T),
                pos_topic(np.array([0.0]), np.array([0.0]), np.array([0.0]), np.array([0.0]), 0.0, T),
                scalar_topic("rotation/angle_deg", "deg", t, 2.5 * t / T, 0.0, T),
                scalar_topic("sun/elevation_deg", "deg", t, elev, 0.0, T),
                scalar_topic("sun/azimuth_deg", "deg", t, azim, 0.0, T),
                scalar_topic("sun/illumination", "1", t, illum, 0.0, T),
                scalar_topic("wind/speed", "m/s", t, wind_speed, 0.0, T),
                scalar_topic("wind/dir", "deg", t, wind_dir, 0.0, T),
                scalar_topic("atmosphere/humidity", "1", t, humidity, 0.0, T),
                scalar_topic("atmosphere/pressure", "Pa", t, pressure, 0.0, T),
                scalar_topic("atmosphere/temperature", "K", t, temperature, 0.0, T),
            ],
        },
        {
            "id": "vehicle", "label": "Vehicle (stage 2 + kick)", "parent": None,
            "born": 0.0, "died": None,
            "model": {"body_length": 20.0, "body_radius": 2.5, "nose_length": 6.0},
            "topics": [
                tf_topic(0.0, T),
                pos_topic(t, lat, lon, alt, 0.0, T),
                scalar_topic("alt", "m", t, alt, 0.0, T),
                scalar_topic("speed", "m/s", t, spd, 0.0, T),
                scalar_topic("stage2/thrust", "kN", th_2_t, th_2_v, 154.0, 450.0),
                scalar_topic("kick/thrust", "kN", th_k_t, th_k_v, 460.0, 520.0),
            ],
        },
        {
            # a part with NO visual component (no position, no model):
            # avionics only — power consumption and data link
            "id": "electronics_bay", "label": "Electronics bay", "parent": "vehicle",
            "born": 0.0, "died": None, "model": None,
            "topics": [
                tf_topic(0.0, T),
                scalar_topic("power/consumption", "W", t, 120 + 80 * np.sin(2 * np.pi * t / 90.0) + 40 * np.sin(2 * np.pi * t / 13.0), 0.0, T),
                scalar_topic("datalink/throughput", "kbps", t, 800 + 600 * np.sin(2 * np.pi * t / 45.0), 0.0, T),
            ],
        },
        {
            "id": "booster", "label": "Booster (stage 1)", "parent": "vehicle",
            "born": 0.0, "died": round(t_impact_b, 1),
            "model": {"body_length": 30.0, "body_radius": 2.5, "nose_length": 8.0},
            "topics": [
                tf_topic(0.0, t_impact_b),
                pos_topic(t, lat, b_lon, b_alt, 0.0, t_impact_b),
                scalar_topic("speed", "m/s", t, b_spd, 0.0, t_impact_b),
                scalar_topic("thrust", "kN", th_b_t, th_b_v, 0.0, 150.0),
            ],
        },
        {
            "id": "fairing_a", "label": "Fairing half A", "parent": "vehicle",
            "born": 0.0, "died": round(t_impact_f, 1),
            "model": {"body_length": 6.0, "body_radius": 2.5, "nose_length": 0.0},
            "topics": [
                tf_topic(0.0, t_impact_f),
                pos_topic(t, f_lat_a, f_lon, f_alt, 0.0, t_impact_f),
                scalar_topic("speed", "m/s", t, f_spd, 0.0, t_impact_f),
            ],
        },
        {
            "id": "fairing_b", "label": "Fairing half B", "parent": "vehicle",
            "born": 0.0, "died": round(t_impact_f, 1),
            "model": {"body_length": 6.0, "body_radius": 2.5, "nose_length": 0.0},
            "topics": [
                tf_topic(0.0, t_impact_f),
                pos_topic(t, f_lat_b, f_lon, f_alt, 0.0, t_impact_f),
                scalar_topic("speed", "m/s", t, f_spd, 0.0, t_impact_f),
            ],
        },
    ]

    recording = {
        "schema_version": "0.1-mvp",
        "name": "invented-ascent-multipart",
        "epoch": "2026-01-01T00:00:00Z",
        "duration_s": T,
        "events": events,
        "segments": segments,
        "parts": parts,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(recording))
    print(f"wrote {OUT} ({OUT.stat().st_size/1024:.0f} KB, {len(parts)} parts, "
          f"{sum(len(p['topics']) for p in parts)} topics, {len(events)} events, "
          f"booster impact T+{t_impact_b:.0f}s, fairing impact T+{t_impact_f:.0f}s, max-Q T+{t_maxq:.0f}s)")


if __name__ == "__main__":
    main()
