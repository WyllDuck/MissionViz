// Unit tests for the pure TF graph / quaternion module (mapview/tf_tree.js) —
// run with Node in CI (js-syntax job), no DOM/Cesium needed:
//   node tests/tf_tree.test.mjs
import assert from "node:assert/strict";
import {
  QUAT_IDENTITY, quatNormalize, quatMultiply, quatConjugate, quatRotate, quatSlerp,
  parseFrameEdgeKills, buildTFTree,
} from "../frontend/js/plotting_tools/mapview/tf_tree.js";

let count = 0;
function test(name, fn) { fn(); count++; console.log(`ok ${name}`); }
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
function nearVec(a, b, eps = 1e-9) {
  assert.ok(Array.isArray(a) && a.length === b.length, `vector length ${a} vs ${b}`);
  for (let i = 0; i < b.length; i++) near(a[i], b[i], eps);
}
// quaternions are equal up to sign (q and -q are the same rotation)
function nearQuat(a, b, eps = 1e-9) {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = dot < 0 ? -1 : 1;
  for (let i = 0; i < 4; i++) near(a[i], s * b[i], eps);
}

// rotation of `deg` degrees about +z / +x, as [w,x,y,z]
const qz = (deg) => { const h = (deg * Math.PI) / 360; return [Math.cos(h), 0, 0, Math.sin(h)]; };
const qx = (deg) => { const h = (deg * Math.PI) / 360; return [Math.cos(h), Math.sin(h), 0, 0]; };

// ---- recording builders ----------------------------------------------------

// A relative_state topic. samples = [{ t, p?: [x,y,z], q?: [w,x,y,z] }];
// ref/tgt may be scalars, per-sample arrays, or null (missing metadata).
function relTopic({ ref = null, tgt = null, samples = [], tStart, tEnd, name = "relative_state", seriesExtra = {}, topicExtra = {} }) {
  const n = samples.length;
  const series = {
    t: samples.map((s) => s.t),
    position: samples.map((s) => (s.p ? s.p.slice() : null)),
    orientation: samples.map((s) => (s.q ? s.q.slice() : null)),
    reference_id: Array.isArray(ref) ? ref.slice() : new Array(n).fill(ref),
    target_id: Array.isArray(tgt) ? tgt.slice() : new Array(n).fill(tgt),
    frame_type: new Array(n).fill(1),
    frame_id: new Array(n).fill("body"),
    ...seriesExtra,
  };
  return {
    name, type: "relative_state",
    t_start: tStart ?? (n ? samples[0].t : 0),
    t_end: tEnd ?? (n ? samples[n - 1].t : 0),
    series,
    ...topicExtra,
  };
}

function part(id, { parent = null, born = null, died = null, topics = [], label } = {}) {
  return { id, label: label ?? id, parent, born, died, model: null, topics };
}

function makeRec(parts, events = []) {
  return { schema_version: "3.0-bag", name: "tf-test", duration_s: 1000, parts, events, segments: [] };
}

// absolutePose callback from { id: pose | (t) => pose | null }; pose =
// { position: [x,y,z], orientation?: [w,x,y,z] }
function absPose(map) {
  return (id, t) => {
    const entry = map[id];
    if (entry == null) return null;
    const pose = typeof entry === "function" ? entry(t) : entry;
    if (!pose) return null;
    return {
      position: pose.position.slice(),
      ...(pose.orientation ? { orientation: pose.orientation.slice() } : {}),
    };
  };
}

const IDQ = [1, 0, 0, 0];

// ---- quaternion math --------------------------------------------------------

test("quaternion normalization and zero-norm guards", () => {
  assert.deepEqual(QUAT_IDENTITY, [1, 0, 0, 0]);
  assert.deepEqual(quatNormalize([2, 0, 0, 0]), [1, 0, 0, 0]);
  assert.deepEqual(quatNormalize([0, 0, 0, 0]), [1, 0, 0, 0]); // zero-norm guard
  assert.deepEqual(quatNormalize(null), [1, 0, 0, 0]);
  assert.deepEqual(quatNormalize([1, 2]), [1, 0, 0, 0]); // too short
  assert.deepEqual(quatNormalize(["a", "b", "c", "d"]), [1, 0, 0, 0]); // non-numeric
  nearVec(quatNormalize([0, 3, 0, 4]), [0, 0.6, 0, 0.8]);
  nearVec(quatNormalize(qz(33)), qz(33)); // unit input unchanged
  near(Math.hypot(...quatNormalize([1, 2, 3, 4])), 1);
});

test("quaternion component order is [w,x,y,z]", () => {
  nearVec(quatRotate(qz(90), [1, 0, 0]), [0, 1, 0]); // +90 deg about z: +x -> +y
  nearVec(quatRotate(qx(90), [0, 1, 0]), [0, 0, 1]); // +90 deg about x: +y -> +z
  nearVec(quatRotate([0, 1, 0, 0], [0, 1, 0]), [0, -1, 0]); // w=0,x=1: 180 deg about x
  nearVec(quatRotate(qz(90), [0, 0, 5]), [0, 0, 5]); // rotation axis unchanged
  nearVec(quatRotate([0, 0, 0, 0], [1, 2, 3]), [1, 2, 3]); // zero-norm quat = identity
  nearVec(quatRotate(null, [1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(quatRotate(qz(90), null), [0, 0, 0]); // invalid vector
});

test("quaternion multiply/conjugate compose rotations in order", () => {
  nearQuat(quatMultiply(qz(90), qz(90)), qz(180));
  nearQuat(quatMultiply(QUAT_IDENTITY, qx(30)), qx(30));
  nearQuat(quatMultiply(qx(30), QUAT_IDENTITY), qx(30));
  nearQuat(quatMultiply(null, qz(45)), qz(45)); // invalid input = identity
  assert.deepEqual(quatConjugate(null), [1, 0, 0, 0]);
  // a⊗b applies b first, then a
  nearVec(
    quatRotate(quatMultiply(qz(90), qx(90)), [0, 1, 0]),
    quatRotate(qz(90), quatRotate(qx(90), [0, 1, 0])),
  );
  nearVec(quatRotate(quatMultiply(qz(90), qx(90)), [0, 1, 0]), [0, 0, 1]);
  nearVec(quatRotate(quatMultiply(qx(90), qz(90)), [0, 1, 0]), [-1, 0, 0]); // reverse order differs
  // conjugate inverts a unit quaternion
  nearQuat(quatMultiply(qz(70), quatConjugate(qz(70))), QUAT_IDENTITY);
  nearVec(quatRotate(quatConjugate(qz(70)), quatRotate(qz(70), [1, 2, 3])), [1, 2, 3]);
  // quatRotate agrees with q ⊗ [0,v] ⊗ q*
  nearVec(
    quatRotate(qz(50), [1, 2, 3]),
    quatMultiply(quatMultiply(qz(50), [0, 1, 2, 3]), quatConjugate(qz(50))).slice(1),
  );
});

test("slerp endpoints, normalization, clamping, and shortest path", () => {
  nearQuat(quatSlerp(qz(10), qz(80), 0), qz(10));
  nearQuat(quatSlerp(qz(10), qz(80), 1), qz(80));
  nearQuat(quatSlerp(QUAT_IDENTITY, qz(180), 0.5), qz(90));
  nearQuat(quatSlerp(qz(10), qz(80), 0.25), qz(27.5));
  // shortest path: 270 deg is reached via -90 deg, not +270 deg
  nearQuat(quatSlerp(QUAT_IDENTITY, qz(270), 0.5), qz(-45));
  nearVec(quatRotate(quatSlerp(QUAT_IDENTITY, qz(270), 0.5), [1, 0, 0]),
    [Math.cos(-Math.PI / 4), Math.sin(-Math.PI / 4), 0]);
  nearQuat(quatSlerp(qz(350), qz(10), 0.5), QUAT_IDENTITY); // short way through 0 deg
  nearQuat(quatSlerp(qz(0), qz(360), 0.5), QUAT_IDENTITY); // antipodal degeneracy
  // results are normalized
  near(Math.hypot(...quatSlerp(qz(10), qx(50), 0.3)), 1);
  // u is clamped to [0,1]; non-finite u -> 0
  nearQuat(quatSlerp(qz(10), qz(80), 5), qz(80));
  nearQuat(quatSlerp(qz(10), qz(80), -2), qz(10));
  nearQuat(quatSlerp(qz(10), qz(80), NaN), qz(10));
  // zero-norm / invalid guards
  nearQuat(quatSlerp([0, 0, 0, 0], qz(90), 0.5), qz(90));
  nearQuat(quatSlerp(qz(30), [0, 0, 0, 0], 0.5), qz(30));
  assert.deepEqual(quatSlerp(null, null, 0.5), [1, 0, 0, 0]);
  // nearly-parallel inputs take the normalized-lerp branch
  nearQuat(quatSlerp(qz(10), qz(10.001), 0.5), qz(10.0005), 1e-6);
});

// ---- parseFrameEdgeKills ----------------------------------------------------

test("demo body:child->parent entries parse to canonical reference/target", () => {
  const events = [
    { t: 150, name: "staging", kind: "imported", payload: { frame_edges_killed: ["body:booster->vehicle"] } },
  ];
  assert.deepEqual(parseFrameEdgeKills(events), [
    { reference_id: "vehicle", target_id: "booster", t: 150 },
  ]);
  // multiple entries and events, sorted by t then ids
  const many = parseFrameEdgeKills([
    { t: 520, payload: { frame_edges_killed: ["body:satellite->vehicle", "body:kick_stage->vehicle"] } },
    { t: 150, payload: { frame_edges_killed: ["body:booster->vehicle"] } },
  ]);
  assert.deepEqual(many, [
    { reference_id: "vehicle", target_id: "booster", t: 150 },
    { reference_id: "vehicle", target_id: "kick_stage", t: 520 },
    { reference_id: "vehicle", target_id: "satellite", t: 520 },
  ]);
  // payload may arrive as a JSON string (defensive)
  assert.deepEqual(parseFrameEdgeKills([{ t: 1, payload: '{"frame_edges_killed":["body:a->b"]}' }]), [
    { reference_id: "b", target_id: "a", t: 1 },
  ]);
  // body: entries need no knowledge of part ids
  assert.deepEqual(parseFrameEdgeKills([{ t: 2, payload: { frame_edges_killed: ["body:x->y"] } }]), [
    { reference_id: "y", target_id: "x", t: 2 },
  ]);
});

test("malformed kill entries and events are ignored safely", () => {
  assert.deepEqual(parseFrameEdgeKills(null), []);
  assert.deepEqual(parseFrameEdgeKills("nope"), []);
  assert.deepEqual(parseFrameEdgeKills([null, 42, "x", {}]), []);
  assert.deepEqual(parseFrameEdgeKills([{ t: NaN, payload: { frame_edges_killed: ["body:a->b"] } }]), []);
  assert.deepEqual(parseFrameEdgeKills([{ payload: { frame_edges_killed: ["body:a->b"] } }]), []);
  for (const bad of [null, 42, "not json", { other: 1 }]) {
    assert.deepEqual(parseFrameEdgeKills([{ t: 1, payload: bad }]), []);
  }
  assert.deepEqual(parseFrameEdgeKills([{ t: 1 }]), []);
  assert.deepEqual(parseFrameEdgeKills([{ t: 1, payload: { frame_edges_killed: "body:a->b" } }]), []);
  const malformed = ["no-arrow", "->b", "a->", "a->b", "a->b->c", "body:->b", "body:x->", "", "  ->  ", 42, null, {}, ["a->b"]];
  assert.deepEqual(parseFrameEdgeKills([{ t: 5, payload: { frame_edges_killed: malformed } }]), []);
  // valid entries survive next to malformed ones
  assert.deepEqual(
    parseFrameEdgeKills([{ t: 5, payload: { frame_edges_killed: ["garbage", "body:a->b", 42] } }]),
    [{ reference_id: "b", target_id: "a", t: 5 }],
  );
});


// ---- buildTFTree: structure -------------------------------------------------

test("nodes and edges are built from parts and relative_state topics in recording order", () => {
  // child listed BEFORE its parent on purpose (arbitrary recording order)
  const parts = [
    part("booster", {
      parent: "vehicle", born: 0, died: 481.5,
      topics: [
        relTopic({
          ref: "vehicle", tgt: "booster", tStart: 0, tEnd: 481.5,
          samples: [{ t: 0, p: [1, 0, 0], q: IDQ }, { t: 100, p: [1, 0, 0], q: IDQ }],
        }),
        { name: "speed", type: "scalar", t_start: 0, t_end: 100, series: { t: [0], v: [1] } },
      ],
    }),
    part("vehicle", {
      born: 0, died: null,
      topics: [{ name: "speed", type: "scalar", t_start: 0, t_end: 100, series: { t: [0], v: [0] } }],
    }),
    part("electronics_bay", {
      parent: "vehicle",
      topics: [relTopic({ ref: "vehicle", tgt: "electronics_bay", samples: [{ t: 0, p: [0, 1, 0], q: IDQ }] })],
    }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({ vehicle: { position: [0, 0, 0], orientation: IDQ } }));
  assert.ok(tree.nodes instanceof Map);
  assert.equal(tree.nodes.size, 3);
  assert.equal(tree.nodes.get("booster").died, 481.5);
  assert.equal(tree.nodes.get("vehicle").died, Infinity); // null died = alive
  assert.equal(tree.edges.length, 2); // scalar topics are not edges
  assert.equal(tree.edges[0].reference_id, "vehicle"); // recording order kept
  assert.equal(tree.edges[0].target_id, "booster");
  assert.equal(tree.edges[1].target_id, "electronics_bay");
  assert.equal(tree.hasRelative, true);
  // reconstruction works even though the child part comes first in rec.parts
  nearVec(tree.sample("booster", 50).position, [1, 0, 0]);

  // no relative topics -> no edges, hasRelative false
  const plain = buildTFTree(makeRec([part("a", { topics: [{ name: "s", type: "scalar" }] })]));
  assert.equal(plain.edges.length, 0);
  assert.equal(plain.hasRelative, false);

  // a relative topic without a loaded series still yields an (empty) edge
  const unloaded = buildTFTree(makeRec([
    part("a", { topics: [{ name: "relative_state", type: "relative_state", t_start: 0, t_end: 10 }] }),
  ]));
  assert.equal(unloaded.edges.length, 1);
  assert.equal(unloaded.hasRelative, false);

  // died < 0 is the "still alive" sentinel; born > died collapses to born
  const lifetimes = buildTFTree(makeRec([
    part("old", { died: -1 }),
    part("weird", { born: 200, died: 100 }),
  ]));
  assert.equal(lifetimes.nodes.get("old").died, Infinity);
  assert.equal(lifetimes.nodes.get("weird").died, 200);
  assert.equal(lifetimes.nodes.get("weird").born, 200);
});

test("series metadata may be scalar strings/numbers and is normalized defensively", () => {
  const samples = [{ t: 0, p: [1, 0, 0], q: IDQ }];
  // scalar string metadata (not per-sample arrays)
  const t1 = buildTFTree(makeRec([
    part("vehicle"),
    part("booster", { topics: [relTopic({ samples, seriesExtra: { reference_id: "vehicle", target_id: "booster" } })] }),
  ]), absPose({ vehicle: { position: [0, 0, 0], orientation: IDQ } }));
  assert.equal(t1.edges[0].reference_id, "vehicle");
  assert.equal(t1.edges[0].target_id, "booster");

  // numeric ids are normalized to strings and match string part ids
  const t2 = buildTFTree(makeRec([
    part("7"),
    part("8", { topics: [relTopic({ samples, seriesExtra: { reference_id: 7, target_id: 8 } })] }),
  ]), absPose({ 7: { position: [5, 0, 0], orientation: IDQ } }));
  assert.equal(t2.edges[0].reference_id, "7");
  assert.equal(t2.edges[0].target_id, "8");
  nearVec(t2.sample("8", 0).position, [6, 0, 0]);
  nearVec(t2.sample(8, 0).position, [6, 0, 0]); // numeric sample id also normalized

  // per-sample arrays: first valid entry wins
  const t3 = buildTFTree(makeRec([
    part("vehicle"),
    part("booster", { topics: [relTopic({ ref: [null, "", "vehicle"], tgt: "booster", samples })] }),
  ]));
  assert.equal(t3.edges[0].reference_id, "vehicle");

  // frame_type / frame_id metadata (scalar or array)
  const t4 = buildTFTree(makeRec([
    part("booster", { topics: [relTopic({ ref: "vehicle", tgt: "booster", samples, seriesExtra: { frame_type: 1, frame_id: "body" } })] }),
  ]));
  assert.equal(t4.edges[0].frameType, 1);
  assert.equal(t4.edges[0].frameId, "body");

  // missing target_id defaults to the topic's owner part
  const t5 = buildTFTree(makeRec([
    part("vehicle"),
    part("booster", { topics: [relTopic({ ref: "vehicle", tgt: null, samples })] }),
  ]));
  assert.equal(t5.edges[0].target_id, "booster");

  // missing reference_id leaves the edge present but unusable for sampling
  const t6 = buildTFTree(makeRec([
    part("booster", { topics: [relTopic({ ref: null, tgt: "booster", samples })] }),
  ]), absPose({ booster: { position: [3, 0, 0] } }));
  assert.equal(t6.edges.length, 1);
  assert.equal(t6.edges[0].reference_id, null);
  assert.equal(t6.hasRelative, true);
  nearVec(t6.sample("booster", 0).position, [3, 0, 0]); // falls back to absolute
});

// ---- buildTFTree: sampling --------------------------------------------------

test("arbitrary part order: TF-only child reconstructs through a rotated parent", () => {
  const parts = [
    part("booster", {
      topics: [relTopic({
        ref: "vehicle", tgt: "booster", tStart: 0, tEnd: 10,
        samples: [{ t: 0, p: [1, 0, 0], q: IDQ }, { t: 10, p: [1, 0, 0], q: IDQ }],
      })],
    }),
    part("vehicle"), // parent listed after the child
  ];
  const tree = buildTFTree(makeRec(parts), absPose({
    vehicle: { position: [100, 0, 0], orientation: qz(90) },
    // booster has no absolute pose: TF-only frame
  }));
  const b = tree.sample("booster", 5);
  nearVec(b.position, [100, 1, 0]); // [100,0,0] + rot(qz90, [1,0,0])
  nearQuat(b.orientation, qz(90)); // qParent * identity
  const v = tree.sample("vehicle", 5);
  nearVec(v.position, [100, 0, 0]);
  nearQuat(v.orientation, qz(90));
});

test("multi-level relative orientation composes qChild = qParent * qRelative", () => {
  const parts = [
    part("A"),
    part("B", { topics: [relTopic({
      ref: "A", tgt: "B", tStart: 0, tEnd: 10,
      samples: [{ t: 0, p: [1, 0, 0], q: qz(90) }, { t: 10, p: [1, 0, 0], q: qz(90) }],
    })] }),
    part("C", { topics: [relTopic({
      ref: "B", tgt: "C", tStart: 0, tEnd: 10,
      samples: [{ t: 0, p: [1, 0, 0], q: qz(90) }, { t: 10, p: [1, 0, 0], q: qz(90) }],
    })] }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({ A: { position: [0, 0, 0], orientation: qz(90) } }));
  const b = tree.sample("B", 5);
  nearVec(b.position, [0, 1, 0]); // rot(qz90, [1,0,0])
  nearQuat(b.orientation, qz(180)); // qz90 * qz90
  const c = tree.sample("C", 5);
  nearVec(c.position, [-1, 1, 0]); // [0,1,0] + rot(qz180, [1,0,0])
  nearQuat(c.orientation, qz(270)); // qz180 * qz90
  nearVec(quatRotate(c.orientation, [1, 0, 0]), [0, -1, 0]); // qz270 applied to +x
});

test("TF-only translation (electronics_bay style) and orientation fallback", () => {
  const parts = [
    part("vehicle"),
    part("electronics_bay", { topics: [relTopic({
      ref: "vehicle", tgt: "electronics_bay", tStart: 0, tEnd: 10,
      samples: [{ t: 0, p: [10, 0, 0], q: IDQ }, { t: 10, p: [10, 0, 0], q: IDQ }],
    })] }),
    part("pos_only", { topics: [relTopic({
      ref: "vehicle", tgt: "pos_only", tStart: 0, tEnd: 10,
      samples: [{ t: 0, p: [0, 5, 0] }, { t: 10, p: [0, 5, 0] }], // no orientation rows
    })] }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({
    vehicle: { position: [1000, 2000, 3000], orientation: qz(90) },
  }));
  const eb = tree.sample("electronics_bay", 5);
  nearVec(eb.position, [1000, 2010, 3000]); // parent pos + rot(qz90, [10,0,0])
  nearQuat(eb.orientation, qz(90));
  // an edge with position but no orientation samples contributes no rotation:
  // orientation falls back to absolutePose (none here), then identity
  const po = tree.sample("pos_only", 5);
  nearVec(po.position, [995, 2000, 3000]); // rot(qz90, [0,5,0]) = [-5,0,0]
  assert.deepEqual(po.orientation, [1, 0, 0, 0]);
});

test("absolute position takes precedence; relative orientation wins over absolute", () => {
  const parts = [
    part("vehicle"),
    part("booster", { topics: [relTopic({
      ref: "vehicle", tgt: "booster", tStart: 0, tEnd: 10,
      samples: [{ t: 0, p: [1, 0, 0], q: qz(90) }, { t: 10, p: [1, 0, 0], q: qz(90) }],
    })] }),
    part("solo"),
    part("nothing"),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({
    vehicle: { position: [100, 0, 0], orientation: qz(90) },
    booster: { position: [5, 5, 5], orientation: qx(90) }, // absolute pose exists too
    solo: { position: [1, 1, 1], orientation: qx(45) },
  }));
  const b = tree.sample("booster", 5);
  nearVec(b.position, [5, 5, 5]); // absolute position is the source of truth
  nearQuat(b.orientation, qz(180)); // but orientation composes through the relative edge (qz90*qz90), not qx90
  nearQuat(tree.sample("vehicle", 5).orientation, qz(90)); // no relative parent -> absolute orientation
  nearQuat(tree.sample("solo", 0).orientation, qx(45)); // lone node falls back to absolutePose
  assert.equal(tree.sample("nothing", 0), null); // no position can be determined
});

test("position lerp and normalized shortest-path slerp between bracketing samples", () => {
  const parts = [
    part("p"),
    part("c", { topics: [relTopic({
      ref: "p", tgt: "c", tStart: 0, tEnd: 10,
      samples: [
        { t: 0, p: [0, 0, 0], q: IDQ },
        { t: 10, p: [10, 0, 0], q: qz(180) },
      ],
    })] }),
    part("c2", { topics: [relTopic({
      ref: "p", tgt: "c2", tStart: 0, tEnd: 10,
      samples: [
        { t: 0, p: [0, 0, 0], q: qz(350) },
        { t: 10, p: [0, 0, 0], q: qz(10) },
      ],
    })] }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({ p: { position: [0, 0, 0], orientation: IDQ } }));
  const mid = tree.sample("c", 5);
  nearVec(mid.position, [5, 0, 0]); // linear interpolation
  nearQuat(mid.orientation, qz(90)); // slerp halfway
  nearVec(tree.sample("c", 2.5).position, [2.5, 0, 0]);
  nearQuat(tree.sample("c", 2.5).orientation, qz(45));
  // outside the series range the nearest end sample freezes
  nearVec(tree.sample("c", -5).position, [0, 0, 0]);
  nearQuat(tree.sample("c", -5).orientation, IDQ);
  nearVec(tree.sample("c", 99).position, [10, 0, 0]);
  nearQuat(tree.sample("c", 99).orientation, qz(180));
  // shortest-path slerp through the sampling path: 350 deg -> 10 deg passes
  // through 0 deg at the midpoint, not through 180 deg
  nearQuat(tree.sample("c2", 5).orientation, QUAT_IDENTITY);
});

test("lifetime freezing clamps each node's evaluation time to born/died", () => {
  const parts = [
    part("probe", { born: 100, died: 200 }),
    part("parent"),
    part("child", { born: 100, died: 200, topics: [relTopic({
      ref: "parent", tgt: "child", tStart: 0, tEnd: 300,
      samples: [{ t: 0, p: [1, 0, 0], q: IDQ }],
    })] }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({
    probe: (t) => ({ position: [t, 0, 0], orientation: IDQ }),
    parent: (t) => ({ position: [t, 0, 0], orientation: IDQ }),
  }));
  nearVec(tree.sample("probe", 50).position, [100, 0, 0]); // clamped to born
  nearVec(tree.sample("probe", 150).position, [150, 0, 0]);
  nearVec(tree.sample("probe", 500).position, [200, 0, 0]); // clamped to died
  nearVec(tree.sample("probe", 50).position, tree.sample("probe", 100).position);
  // the clamped time propagates through the relative chain
  nearVec(tree.sample("child", 50).position, [101, 0, 0]); // parent frozen at t=100
  nearVec(tree.sample("child", 500).position, [201, 0, 0]); // parent frozen at t=200
  nearVec(tree.sample("child", 150).position, [151, 0, 0]);
});

// ---- edge activity, kills, links -------------------------------------------

test("born=died edge cases: alive only at the single instant, frozen elsewhere", () => {
  const parts = [
    part("parent"),
    part("blink", { born: 100, died: 100, topics: [relTopic({
      ref: "parent", tgt: "blink", tStart: 0, tEnd: 300,
      samples: [{ t: 100, p: [1, 0, 0], q: IDQ }],
    })] }),
    part("weird", { born: 200, died: 100, topics: [relTopic({ // degenerate born>died
      ref: "parent", tgt: "weird", tStart: 0, tEnd: 300,
      samples: [{ t: 200, p: [2, 0, 0], q: IDQ }],
    })] }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({ parent: { position: [0, 0, 0], orientation: IDQ } }));
  const edge = tree.edges.find((e) => e.target_id === "blink");
  assert.equal(tree.edgeActive(edge, 100), true); // alive exactly at the instant
  assert.equal(tree.edgeActive(edge, 99.999), false);
  assert.equal(tree.edgeActive(edge, 100.001), false);
  // sampling freezes at the born=died instant
  nearVec(tree.sample("blink", 50).position, [1, 0, 0]);
  nearVec(tree.sample("blink", 100).position, [1, 0, 0]);
  nearVec(tree.sample("blink", 500).position, [1, 0, 0]);
  const link = tree.linkPositions(edge, 100);
  assert.ok(link);
  nearVec(link[0], [0, 0, 0]);
  nearVec(link[1], [1, 0, 0]);
  assert.equal(tree.linkPositions(edge, 101), null); // inactive -> no link
  // degenerate born>died collapses to born (200)
  const weirdEdge = tree.edges.find((e) => e.target_id === "weird");
  assert.equal(tree.edgeActive(weirdEdge, 200), true);
  assert.equal(tree.edgeActive(weirdEdge, 150), false);
  // a kill exactly at the born=died instant wins over the lifetime
  const killed = buildTFTree(makeRec(parts, [
    { t: 100, payload: { frame_edges_killed: ["body:blink->parent"] } },
  ]), absPose({ parent: { position: [0, 0, 0], orientation: IDQ } }));
  const killedEdge = killed.edges.find((e) => e.target_id === "blink");
  assert.equal(killedEdge.killTime, 100);
  assert.equal(killed.edgeActive(killedEdge, 100), false);
});

test("link activity immediately before, at, and after a kill", () => {
  const parts = [
    part("vehicle"),
    part("booster", { parent: "vehicle", topics: [relTopic({
      ref: "vehicle", tgt: "booster", tStart: 0, tEnd: 300,
      samples: [{ t: 0, p: [10, 0, 0], q: IDQ }, { t: 300, p: [10, 0, 0], q: IDQ }],
    })] }),
  ];
  const abs = absPose({ vehicle: { position: [0, 0, 0], orientation: IDQ } });
  const tree = buildTFTree(makeRec(parts, [
    { t: 150, name: "staging", payload: { frame_edges_killed: ["body:booster->vehicle"] } },
  ]), abs);
  const edge = tree.edges[0];
  assert.equal(edge.killTime, 150);
  assert.equal(tree.edgeActive(edge, 149.999), true);
  assert.equal(tree.edgeActive(edge, 150), false); // at the kill time the link is gone
  assert.equal(tree.edgeActive(edge, 150.001), false);
  assert.equal(tree.edgeActive(edge, 299), false);
  const before = tree.linkPositions(edge, 149.999);
  assert.ok(before);
  nearVec(before[0], [0, 0, 0]);
  nearVec(before[1], [10, 0, 0]);
  assert.equal(tree.linkPositions(edge, 150), null);
  assert.equal(tree.linkPositions(edge, 200), null);
  // the kill controls link visibility only: measurements stay valid for pose
  nearVec(tree.sample("booster", 200).position, [10, 0, 0]);
  nearQuat(tree.sample("booster", 200).orientation, IDQ);

  // earliest kill wins when several kills hit the same edge
  const multi = buildTFTree(makeRec(parts, [
    { t: 150, payload: { frame_edges_killed: ["body:booster->vehicle"] } },
    { t: 120, payload: { frame_edges_killed: ["body:booster->vehicle"] } },
  ]), abs);
  assert.equal(multi.edges[0].killTime, 120);

  // kills for unknown edges are inert and never throw
  const unknown = buildTFTree(makeRec(parts, [
    { t: 150, payload: { frame_edges_killed: ["body:ghost->vehicle", "nonsense"] } },
  ]), abs);
  assert.equal(unknown.edges[0].killTime, null);
  assert.equal(unknown.edgeActive(unknown.edges[0], 200), true);
});

test("topic window and child lifetime bound edgeActive", () => {
  const mk = (childOpts, tStart, tEnd) => buildTFTree(makeRec([
    part("parent"),
    part("child", { ...childOpts, topics: [relTopic({
      ref: "parent", tgt: "child", tStart, tEnd,
      samples: [{ t: tStart, p: [1, 0, 0], q: IDQ }, { t: tEnd, p: [1, 0, 0], q: IDQ }],
    })] }),
  ]), absPose({ parent: { position: [0, 0, 0], orientation: IDQ } }));
  // topic [t_start, t_end] inclusive
  const a = mk({}, 10, 20);
  const ea = a.edges[0];
  assert.equal(a.edgeActive(ea, 9.99), false);
  assert.equal(a.edgeActive(ea, 10), true);
  assert.equal(a.edgeActive(ea, 20), true);
  assert.equal(a.edgeActive(ea, 20.01), false);
  // child born/died inclusive inside a wide topic window
  const b = mk({ born: 15, died: 18 }, 0, 300);
  const eb = b.edges[0];
  assert.equal(b.edgeActive(eb, 14.99), false);
  assert.equal(b.edgeActive(eb, 15), true);
  assert.equal(b.edgeActive(eb, 18), true);
  assert.equal(b.edgeActive(eb, 18.01), false);
  // non-finite t and null edges are safe
  assert.equal(a.edgeActive(ea, NaN), false);
  assert.equal(a.edgeActive(null, 5), false);
  assert.equal(a.linkPositions(null, 5), null);
});

test("zero-length links return null while the edge stays active", () => {
  const parts = [
    part("parent"),
    part("same", { topics: [relTopic({
      ref: "parent", tgt: "same", tStart: 0, tEnd: 100,
      samples: [{ t: 0, p: [0, 0, 0], q: IDQ }],
    })] }),
    part("tiny", { topics: [relTopic({
      ref: "parent", tgt: "tiny", tStart: 0, tEnd: 100,
      samples: [{ t: 0, p: [0, 0, 1e-10], q: IDQ }],
    })] }),
    part("small", { topics: [relTopic({
      ref: "parent", tgt: "small", tStart: 0, tEnd: 100,
      samples: [{ t: 0, p: [0, 0, 1e-6], q: IDQ }],
    })] }),
    part("coincident"),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({
    parent: { position: [0, 0, 0], orientation: IDQ },
    coincident: { position: [0, 0, 0], orientation: IDQ },
  }));
  const edgeOf = (id) => tree.edges.find((e) => e.target_id === id);
  assert.equal(tree.edgeActive(edgeOf("same"), 50), true);
  assert.equal(tree.linkPositions(edgeOf("same"), 50), null); // zero-length segment
  assert.equal(tree.linkPositions(edgeOf("tiny"), 50), null); // below the 1e-9 epsilon
  const small = tree.linkPositions(edgeOf("small"), 50);
  assert.ok(small); // 1e-6 is a real segment
  nearVec(small[1], [0, 0, 1e-6]);
  // two nodes at the same absolute position also give no link
  const coincidentEdge = relTopic({
    ref: "parent", tgt: "coincident", tStart: 0, tEnd: 100,
    samples: [{ t: 0, p: [4, 0, 0], q: IDQ }],
  });
  const tree2 = buildTFTree(makeRec([
    part("parent"),
    part("coincident", { topics: [coincidentEdge] }),
  ]), absPose({
    parent: { position: [7, 7, 7], orientation: IDQ },
    coincident: { position: [7, 7, 7], orientation: IDQ }, // absolute wins -> same spot
  }));
  assert.equal(tree2.linkPositions(tree2.edges[0], 50), null);
});

// ---- robustness -------------------------------------------------------------

test("missing parents and unknown ids never throw", () => {
  const parts = [
    part("child", { topics: [relTopic({
      ref: "ghost", tgt: "child", tStart: 0, tEnd: 100,
      samples: [{ t: 0, p: [1, 0, 0], q: IDQ }],
    })] }),
    part("withAbs", { topics: [relTopic({
      ref: "ghost", tgt: "withAbs", tStart: 0, tEnd: 100,
      samples: [{ t: 0, p: [1, 0, 0], q: IDQ }],
    })] }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({ withAbs: { position: [1, 2, 3] } }));
  const edge = tree.edges[0];
  assert.equal(tree.sample("child", 0), null); // parent unresolvable, no absolute
  assert.equal(tree.sample("ghost", 0), null); // unknown node
  assert.equal(tree.sample("nope", 0), null);
  assert.equal(tree.sample("child", NaN), null); // non-finite t
  assert.equal(tree.edgeActive(edge, 0), true); // pure time predicate, no throw
  assert.equal(tree.linkPositions(edge, 0), null); // parent pose missing
  nearVec(tree.sample("withAbs", 0).position, [1, 2, 3]); // absolute fallback
  assert.deepEqual(tree.sample("withAbs", 0).orientation, [1, 0, 0, 0]);

  // empty / malformed recordings yield an empty, safe tree
  for (const rec of [null, undefined, {}, { parts: "nope", events: 42 }]) {
    const empty = buildTFTree(rec);
    assert.equal(empty.nodes.size, 0);
    assert.equal(empty.edges.length, 0);
    assert.equal(empty.hasRelative, false);
    assert.equal(empty.sample("x", 0), null);
    assert.equal(empty.edgeActive(null, 0), false);
    assert.equal(empty.linkPositions(null, 0), null);
  }
});

test("cycles and self-edges are guarded and never hang", () => {
  const cycParts = [
    part("A", { topics: [relTopic({
      ref: "B", tgt: "A", tStart: 0, tEnd: 100,
      samples: [{ t: 0, p: [5, 0, 0], q: IDQ }, { t: 100, p: [5, 0, 0], q: IDQ }],
    })] }),
    part("B", { topics: [relTopic({
      ref: "A", tgt: "B", tStart: 0, tEnd: 100,
      samples: [{ t: 0, p: [1, 0, 0], q: IDQ }, { t: 100, p: [1, 0, 0], q: IDQ }],
    })] }),
  ];
  // with an absolute anchor the cycle resolves through the fallback
  const tree = buildTFTree(makeRec(cycParts), absPose({ A: { position: [0, 0, 0], orientation: IDQ } }));
  nearVec(tree.sample("A", 0).position, [0, 0, 0]);
  nearVec(tree.sample("B", 0).position, [1, 0, 0]);
  const link = tree.linkPositions(tree.edges.find((e) => e.reference_id === "B"), 0);
  assert.ok(link);
  nearVec(link[0], [1, 0, 0]);
  nearVec(link[1], [0, 0, 0]);
  // without any absolute pose both sides are undeterminable, still no hang
  const bare = buildTFTree(makeRec(cycParts), absPose({}));
  assert.equal(bare.sample("A", 0), null);
  assert.equal(bare.sample("B", 0), null);
  assert.equal(bare.linkPositions(bare.edges[0], 0), null);
  // self-edge is skipped
  const selfParts = [part("X", { topics: [relTopic({
    ref: "X", tgt: "X", tStart: 0, tEnd: 10,
    samples: [{ t: 0, p: [9, 9, 9], q: IDQ }],
  })] })];
  const selfTree = buildTFTree(makeRec(selfParts), absPose({ X: { position: [2, 0, 0], orientation: IDQ } }));
  nearVec(selfTree.sample("X", 0).position, [2, 0, 0]);
  const selfBare = buildTFTree(makeRec(selfParts), absPose({}));
  assert.equal(selfBare.sample("X", 0), null);
});

test("malformed topics, series rows, and callbacks are handled defensively", () => {
  // garbage part/topic entries do not throw
  const messy = buildTFTree(makeRec([
    null,
    42,
    { id: "a", topics: "nope" },
    { id: "b", topics: [null, { type: "scalar" }, { type: "relative_state" }] },
  ]));
  assert.equal(messy.nodes.size, 2);
  assert.equal(messy.edges.length, 1);
  assert.equal(messy.hasRelative, false);

  // garbage series rows: bad timestamps dropped, out-of-order dropped,
  // invalid rows skipped per track, scalar metadata accepted
  const garbageTopic = {
    name: "relative_state", type: "relative_state", t_start: 0, t_end: 10,
    series: {
      t: [1, "x", 3, 2],
      position: [[1, 0, 0], [9, 9, 9], [3, 0, 0], [2, 0, 0]],
      orientation: [null, [0, 0, 0, 0], [0, 0, 0, 2], [1, 0, 0, 0]],
      reference_id: "p",
      target_id: "c",
    },
  };
  const tree = buildTFTree(makeRec([
    part("p"),
    part("c", { topics: [garbageTopic] }),
  ]), absPose({ p: { position: [0, 0, 0], orientation: IDQ } }));
  const edge = tree.edges[0];
  assert.deepEqual(edge.posTrack.t, [1, 3]); // "x" and out-of-order 2 dropped
  assert.deepEqual(edge.qTrack.t, [3]); // null and zero-norm rows skipped
  assert.equal(edge.reference_id, "p");
  assert.equal(edge.target_id, "c");
  nearVec(tree.sample("c", 2).position, [2, 0, 0]); // lerp between t=1 and t=3
  nearQuat(tree.sample("c", 2).orientation, [0, 0, 0, 1]); // single q sample frozen
  nearVec(tree.sample("c", 0).position, [1, 0, 0]); // frozen at first sample

  // a throwing absolutePose callback behaves as null instead of breaking sampling
  const throwing = buildTFTree(makeRec([
    part("p"),
    part("c", { topics: [relTopic({
      ref: "p", tgt: "c", tStart: 0, tEnd: 10,
      samples: [{ t: 0, p: [1, 0, 0], q: IDQ }],
    })] }),
  ]), (id) => {
    if (id === "c") throw new Error("boom");
    return { position: [0, 0, 0], orientation: IDQ };
  });
  nearVec(throwing.sample("c", 0).position, [1, 0, 0]);

  // garbage events never break tree building
  const badEvents = buildTFTree(makeRec([
    part("p"),
    part("c", { topics: [relTopic({
      ref: "p", tgt: "c", tStart: 0, tEnd: 10,
      samples: [{ t: 0, p: [1, 0, 0], q: IDQ }],
    })] }),
  ], [null, { t: "x" }, { t: 1, payload: "<<<" }, { t: 2, payload: { frame_edges_killed: [null, 4] } }]), absPose({ p: { position: [0, 0, 0], orientation: IDQ } }));
  assert.equal(badEvents.edges[0].killTime, null);
  nearVec(badEvents.sample("c", 5).position, [1, 0, 0]);
});

// ---- position kind / reference switching mid-recording ----------------------

test("kind switching: in-window segment edge wins and a reference switch resolves via the correct parent", () => {
  // visitor: relative to station on [0,50], then relative to tug on [60,100]
  // (two intrinsic segment topics, as adaptCatalog builds them).
  const seg1 = relTopic({
    ref: "station", tgt: "visitor", name: "/mviz/objects/visitor/position",
    tStart: 0, tEnd: 50,
    samples: [{ t: 0, p: [1, 0, 0], q: IDQ }, { t: 50, p: [2, 0, 0], q: IDQ }],
  });
  const seg2 = relTopic({
    ref: "tug", tgt: "visitor", name: "/mviz/objects/visitor/position/2",
    tStart: 60, tEnd: 100,
    samples: [{ t: 60, p: [0, 1, 0], q: IDQ }, { t: 100, p: [0, 2, 0], q: IDQ }],
  });
  const parts = [
    part("station", { born: 0, died: null, topics: [] }),
    part("tug", { born: 0, died: null, topics: [] }),
    part("visitor", { born: 0, died: null, topics: [seg1, seg2] }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({
    station: { position: [1000, 0, 0], orientation: IDQ },
    tug: { position: [0, 2000, 0], orientation: IDQ },
  }));
  // inside segment 1 -> station parent, lerped relative offset
  nearVec(tree.sample("visitor", 25).position, [1001.5, 0, 0]);
  // inside segment 2 -> tug parent (the reference switched mid-recording)
  nearVec(tree.sample("visitor", 80).position, [0, 2001.5, 0]);
  // gap between the segments -> the PREVIOUS segment applies (freeze at its
  // last sample), not the first-recorded edge
  nearVec(tree.sample("visitor", 55).position, [1002, 0, 0]);
  // after the last segment -> the LAST segment applies (frozen at its end)
  nearVec(tree.sample("visitor", 110).position, [0, 2002, 0]);
  // before the first segment -> the FIRST segment applies (frozen at its start)
  nearVec(tree.sample("visitor", -10).position, [1001, 0, 0]);
});

test("an out-of-window edge never overrides an available absolute attitude", () => {
  const parts = [
    part("base", { born: 0, died: null, topics: [] }),
    part("craft", {
      born: 0, died: 200,
      topics: [relTopic({
        ref: "base", tgt: "craft", tStart: 0, tEnd: 10,
        samples: [{ t: 0, p: [1, 0, 0], q: qz(30) }],
      })],
    }),
  ];
  const tree = buildTFTree(makeRec(parts), absPose({
    base: { position: [0, 0, 0], orientation: IDQ },
    craft: { position: [5, 5, 5], orientation: qz(90) },
  }));
  // t=50 is outside the edge window [0,10]: the absolute attitude wins and
  // the absolute position is used (the stale edge contributes nothing).
  const out = tree.sample("craft", 50);
  nearVec(out.position, [5, 5, 5]);
  nearQuat(out.orientation, qz(90));
  // t=5 is INSIDE the edge window: the in-window edge still supplies the
  // relative orientation (preserved behavior), absolute position still wins.
  const inWin = tree.sample("craft", 5);
  nearVec(inWin.position, [5, 5, 5]);
  nearQuat(inWin.orientation, qz(30));
});

console.log(`all ${count} tf_tree tests passed`);
