// Pure trajectory helper tests (no DOM/Cesium). Run: node tests/trajectory.test.mjs
import assert from "node:assert/strict";
import {
  ecefToLla, isPositionTopic, positionTopic, vectorRows, quaternionRows, metadataArray,
  positionSegments, hasPosition, positionSegmentAt, positionRange, segmentTopic,
} from "../frontend/js/trajectory.js";

function llaToEcef(latDeg, lonDeg, alt) {
  const a = 6378137.0, e2 = 6.69437999014e-3;
  const lat = latDeg * Math.PI / 180, lon = lonDeg * Math.PI / 180;
  const n = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  return [
    (n + alt) * Math.cos(lat) * Math.cos(lon),
    (n + alt) * Math.cos(lat) * Math.sin(lon),
    (n * (1 - e2) + alt) * Math.sin(lat),
  ];
}

for (const [lat, lon, alt] of [[0, 0, 0], [52.5, 13.4, 120], [-33.9, 151.2, 8500], [89.9, -45, 1000]]) {
  const p = llaToEcef(lat, lon, alt);
  const out = ecefToLla(...p);
  assert.ok(Math.abs(out.lat - lat) < 1e-8, `latitude roundtrip ${lat}: ${out.lat}`);
  assert.ok(Math.abs(out.lon - lon) < 1e-8, `longitude roundtrip ${lon}: ${out.lon}`);
  assert.ok(Math.abs(out.alt - alt) < 1e-3, `altitude roundtrip ${alt}: ${out.alt}`);
}
const equator = ecefToLla(6378137, 0, 0);
assert.deepEqual(equator, { lat: 0, lon: 0, alt: 0 });

const absolute = { type: "ephemeris", name: "ephemeris" };
const relative = { type: "relative_state", name: "relative_state" };
assert.equal(isPositionTopic(absolute), true);
assert.equal(isPositionTopic(relative), false);
assert.equal(positionTopic({ topics: [relative, absolute] }), absolute, "ephemeris is preferred independent of topic order");
assert.equal(positionTopic({ topics: [relative] }), null);

assert.deepEqual(vectorRows([1, 2], [3, 4], [5, 6]), [[1, 3, 5], [2, 4, 6]]);
assert.deepEqual(quaternionRows([1], [2], [3], [4]), [[1, 2, 3, 4]]);
assert.deepEqual(metadataArray("vehicle", 3), ["vehicle", "vehicle", "vehicle"]);
assert.deepEqual(metadataArray(new Uint8Array([0, 1, 2]), 3, 9), [0, 1, 2]);
assert.deepEqual(metadataArray(undefined, 2, 1), [1, 1]);

// ---- position segments (kind / reference may change mid-recording) ----------

const segs = [
  { t0: 0, t1: 50, kind: "ephemeris", topic: "/mviz/objects/v/position", label: "position" },
  { t0: 60, t1: 100, kind: "relative_state", topic: "/mviz/objects/v/position/2", label: "position · relative to station" },
];
const multi = { id: "v", position_segments: segs, topics: [
  { path: "/mviz/objects/v/position", intrinsic: true, type: "ephemeris" },
  { path: "/mviz/objects/v/position/2", intrinsic: true, type: "relative_state" },
  { path: "/telecom/link", intrinsic: false, type: "scalar" },
] };
assert.equal(positionSegments(multi), segs, "explicit segment list is returned as-is");
assert.equal(hasPosition(multi), true);
assert.deepEqual(positionRange(multi), [0, 100]);
assert.equal(positionSegmentAt(multi, 25), segs[0]);
assert.equal(positionSegmentAt(multi, 50), segs[0], "segment end is inclusive");
assert.equal(positionSegmentAt(multi, 55), segs[0], "gap -> previous segment");
assert.equal(positionSegmentAt(multi, 60), segs[1]);
assert.equal(positionSegmentAt(multi, 80), segs[1]);
assert.equal(positionSegmentAt(multi, 100), segs[1], "last segment end is inclusive");
assert.equal(positionSegmentAt(multi, 150), segs[1], "after the end -> last segment");
assert.equal(positionSegmentAt(multi, -5), segs[0], "before the start -> first segment");
assert.equal(positionSegmentAt(multi, NaN), segs[0], "non-finite t -> first segment");
assert.equal(segmentTopic(multi, segs[0]).type, "ephemeris");
assert.equal(segmentTopic(multi, segs[1]).type, "relative_state");
assert.equal(segmentTopic(multi, { topic: "/nope" }), null);

// fallback for parts without the segment list (single-value fields)
const singleCamel = { id: "s", positionTopic: "/mviz/objects/s/position", position_type: "ephemeris",
  position_t_start: 3, position_t_end: 9, born: 1, died: 12, topics: [] };
const fb = positionSegments(singleCamel);
assert.equal(fb.length, 1);
assert.deepEqual([fb[0].t0, fb[0].t1, fb[0].kind, fb[0].topic], [3, 9, "ephemeris", "/mviz/objects/s/position"]);
assert.deepEqual(positionRange(singleCamel), [3, 9]);
const singleSnake = { id: "s2", position_topic: "/p", position_type: "relative_state",
  position_t_start: null, position_t_end: null, born: 2, died: 7, topics: [] };
const fb2 = positionSegments(singleSnake);
assert.deepEqual([fb2[0].t0, fb2[0].t1], [2, 7], "null window falls back to born/died");
assert.equal(hasPosition({ id: "x", topics: [] }), false);
assert.deepEqual(positionSegments(null), []);
assert.equal(positionSegmentAt({ id: "x" }, 5), null);
assert.equal(positionRange({ id: "x" }), null);

console.log("trajectory helper tests passed");
