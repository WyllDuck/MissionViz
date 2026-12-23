// Pure trajectory helper tests (no DOM/Cesium). Run: node tests/trajectory.test.mjs
import assert from "node:assert/strict";
import {
  ecefToLla, isPositionTopic, positionTopic, vectorRows, quaternionRows, metadataArray,
} from "../app/static/js/trajectory.js";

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

const legacy = { type: "position_lla", name: "position" };
const absolute = { type: "ephemeris", name: "ephemeris" };
const relative = { type: "relative_state", name: "relative_state" };
assert.equal(isPositionTopic(legacy), true);
assert.equal(isPositionTopic(absolute), true);
assert.equal(isPositionTopic(relative), false);
assert.equal(positionTopic({ topics: [legacy, absolute] }), absolute, "ephemeris is preferred independent of topic order");
assert.equal(positionTopic({ topics: [legacy] }), legacy, "legacy NavSatFix fallback");
assert.equal(positionTopic({ topics: [relative] }), null);

assert.deepEqual(vectorRows([1, 2], [3, 4], [5, 6]), [[1, 3, 5], [2, 4, 6]]);
assert.deepEqual(quaternionRows([1], [2], [3], [4]), [[1, 2, 3, 4]]);
assert.deepEqual(metadataArray("vehicle", 3), ["vehicle", "vehicle", "vehicle"]);
assert.deepEqual(metadataArray(new Uint8Array([0, 1, 2]), 3, 9), [0, 1, 2]);
assert.deepEqual(metadataArray(undefined, 2, 1), [1, 1]);

console.log("trajectory helper tests passed");
