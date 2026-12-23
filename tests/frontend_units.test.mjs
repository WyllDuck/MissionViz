// Frontend unit tests for the PURE JS helper modules (no DOM/Cesium needed):
// timeutil.js (time-axis steps + skip markers), cammath.js (camera offset math),
// yaml.js (view-config export). Run in CI with node (js-syntax job).
//   node tests/frontend_units.test.mjs
import { niceStep, prevMarkerOf, nextMarkerOf } from "../app/static/js/timeutil.js";
import { hprToLocal, localToHpr, clampRange } from "../app/static/js/cammath.js";
import { yamlScalar, toYaml } from "../app/static/js/yaml.js";

let failures = 0;
function ok(cond, label) {
  if (cond) console.log(`ok ${label}`);
  else { console.error(`FAIL ${label}`); failures++; }
}
function eq(a, b, label) { ok(a === b, `${label} (got ${a}, want ${b})`); }
function near(a, b, label, eps = 1e-9) { ok(Math.abs(a - b) <= eps, `${label} (got ${a}, want ${b})`); }

// ---------- timeutil: niceStep ----------
// pixel-aware: lane 359 px over a 6000 s window -> 600 s labels are only ~36 px apart, so 900
eq(niceStep(6000, 359 / 6000), 900, "niceStep pixel-aware narrow lane");
eq(niceStep(6000, 1000 / 6000), 300, "niceStep wide lane fits 300 s labels (50 px)");
eq(niceStep(6000, 1e9), 1, "niceStep huge lane picks 1 s");
eq(niceStep(6000), 600, "niceStep legacy rule (<=12 labels)");
eq(niceStep(60), 5, "niceStep small window");
eq(niceStep(3600), 300, "niceStep 1 h window");
// monotonicity: bigger lane -> never a bigger step
const steps = [100, 300, 600, 1000, 3000, 100000].map((lw) => niceStep(6000, lw / 6000));
ok(steps.every((s, i) => i === 0 || s <= steps[i - 1]), "niceStep monotonic in lane width");

// ---------- timeutil: skip markers ----------
const M = [0, 35.5, 150, 152, 154, 200, 431.5, 481, 520, 6000];
eq(prevMarkerOf(M, 100), 35.5, "prev marker below t");
eq(nextMarkerOf(M, 100), 150, "next marker above t");
eq(prevMarkerOf(M, 0), null, "no prev at start");
eq(nextMarkerOf(M, 6000), null, "no next at end");
eq(prevMarkerOf(M, 150), 35.5, "standing on a marker skips it (prev)");
eq(nextMarkerOf(M, 150), 152, "standing on a marker skips it (next)");
eq(prevMarkerOf([], 10), null, "empty markers");
eq(nextMarkerOf([5], 5), null, "single marker at t");

// ---------- cammath: hpr <-> local ----------
let v = hprToLocal(0, Math.PI / 2, 1000); // straight up
near(v[0], 0, "hprToLocal up x"); near(v[1], 0, "hprToLocal up y"); near(v[2], 1000, "hprToLocal up z");
v = hprToLocal(Math.PI / 2, 0, 1000); // due east
near(v[0], 1000, "hprToLocal east x"); near(v[1], 0, "hprToLocal east y"); near(v[2], 0, "hprToLocal east z");
v = hprToLocal(0, 0, 1000); // due north
near(v[0], 0, "hprToLocal north x"); near(v[1], 1000, "hprToLocal north y");
// round-trip
for (const [h, p, r] of [[0.6, -0.5, 5000], [3.1, 0.9, 123], [-2.0, 0.0, 8000], [0, Math.PI / 2, 1]]) {
  const [x, y, z] = hprToLocal(h, p, r);
  const o = localToHpr(x, y, z);
  near(o.h, h, `round-trip h ${h}`); near(o.p, p, `round-trip p ${p}`); near(o.r, r, `round-trip r ${r}`);
}
eq(clampRange(2.5e7), 8000, "clampRange caps globe-view distance");
eq(clampRange(100), 500, "clampRange floors tiny range");
eq(clampRange(4000), 4000, "clampRange keeps in-range");
eq(clampRange(0), 4000, "clampRange default");

// ---------- yaml ----------
eq(yamlScalar(null), "null", "yaml null");
eq(yamlScalar(3.5), "3.5", "yaml number");
eq(yamlScalar(true), "true", "yaml bool");
eq(yamlScalar("plain"), "plain", "yaml plain string");
eq(yamlScalar("yes"), '"yes"', "yaml quotes yes-like");
eq(yamlScalar("a: b"), '"a: b"', "yaml quotes colon");
eq(yamlScalar(""), '""', "yaml quotes empty");
const doc = {
  app: "missionviz",
  config_version: 2,
  tabs: [
    { name: "Tab 1", color: "#ff9500", panes: [
      { type: "globe", camMode: "attach", camAttach: "vehicle", camRot: { on: true, h: 45, p: 0, r: 0 } },
      { type: "plot", series: [{ partId: "vehicle", topicName: "alt" }], colorBy: null },
    ], compactPeriods: [
      { id: "staging", name: "staging", t0: 150, t1: 154, width: 40, collapsed: true },
    ]},
  ],
};
const y = toYaml(doc) + "\n";
ok(y.includes("app: missionviz"), "yaml doc app key");
ok(y.includes("tabs:"), "yaml tabs key");
ok(y.includes("- name: Tab 1"), "yaml tab list item");
ok(y.includes("camMode: attach"), "yaml camMode");
ok(y.includes("camAttach: vehicle"), "yaml camAttach");
ok(y.includes("h: 45"), "yaml nested camRot");
ok(y.includes("colorBy: null"), "yaml null field");
ok(y.includes("compactPeriods:") && y.includes("width: 40") && y.includes("collapsed: true"), "yaml compact periods");
ok(y.includes("- partId: vehicle") && y.includes("topicName: alt"), "yaml nested array of objects");
eq(toYaml({}), "{}", "yaml empty object");
eq(toYaml([]), "[]", "yaml empty array");
ok(toYaml({ a: [1, 2] }).includes("a:\n  - 1\n  - 2"), "yaml array of scalars");

if (failures) {
  console.error(`${failures} frontend-unit test(s) failed`);
  process.exit(1);
}
console.log("all frontend unit tests passed");
