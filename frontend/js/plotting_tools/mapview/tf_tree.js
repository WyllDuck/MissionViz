// tf_tree.js — pure (no Cesium, no DOM, no imports) TF graph + quaternion math
// for the MissionViz map view. Unit-tested in CI with node
// (tests/tf_tree.test.mjs), so this module must stay dependency-free ESM.
//
// Conventions
// -----------
// - Quaternions are [w, x, y, z] (scalar first) everywhere. Wire columns
//   are converted to this order by api.js before any series reaches this
//   module.
// - A `relative_state` topic describes ONE directed frame edge:
//     reference_id = parent (reference) frame, target_id = child (target) frame.
//   series.position[i]    = child origin expressed in the parent frame [x,y,z]
//   series.orientation[i] = rotation taking child-frame vectors into the parent
//                           frame, so ECEF poses compose as
//     qChild = qParent * qRelative                 (quaternion multiply)
//     pChild = pParent + quatRotate(qParent, pRelative)
// - reference_id / target_id / frame_id / frame_type are series *metadata*.
//   They are constant across samples in practice, but may arrive as per-sample
//   arrays or as scalar strings/numbers (the bag writer broadcasts scalars) —
//   normalize defensively: for arrays the first valid entry defines the edge.
//
// Graph semantics (buildTFTree)
// -----------------------------
// - Nodes come from rec.parts in arbitrary recording order. Part.parent is NOT
//   used for transform math — only relative_state topics define edges.
// - One edge per topic with type "relative_state". Endpoints come from series
//   metadata; target_id defaults to the topic's owner part when missing, and a
//   missing reference_id leaves the edge unusable for pose reconstruction (it
//   still appears in `edges`).
// - sample(id, t) clamps t to the node's own [born, died] lifetime (dead or
//   not-yet-born frames freeze consistently), then:
//     position:    absolutePose(id, t) wins when it supplies one (source of
//                  truth); otherwise parent.position + quatRotate(parent.q,
//                  relPos) through the incoming relative edge (this is what
//                  makes TF-only frames such as electronics_bay work); null
//                  when no position can be determined.
//     orientation: qParent * qRelative through the incoming relative edge;
//                  falls back to absolutePose orientation, then identity.
//   Position samples interpolate linearly, orientation samples use normalized
//   shortest-path slerp between the bracketing samples; evaluation outside a
//   series' sample range freezes at the nearest end sample. Cycles, self-edges
//   and missing parents are guarded (the offending edge is skipped) and never
//   throw. When several incoming edges exist, recording order decides and
//   position/orientation are sourced independently.
// - edgeActive(edge, t) is a pure time-window predicate: inside the topic's
//   [t_start, t_end] (inclusive) and inside the child node's [born, died]
//   (inclusive). It never throws, even for edges with missing parents or
//   cycles.
// - linkPositions(edge, t) returns [parentPosition, childPosition] (both
//   sampled at the same t) only when the edge is active, both poses exist, and
//   the segment is non-zero; otherwise null.

// Identity quaternion [w,x,y,z]; also the fallback for invalid/zero inputs.
export const QUAT_IDENTITY = Object.freeze([1, 0, 0, 0]);

const NORM_EPS = 1e-12;
// linkPositions treats segments shorter than 1e-9 position units as zero-length.
const LINK_EPS2 = 1e-18;

// ---------- small defensive helpers ----------

// Plain-array view of anything array-like (typed arrays included), else null.
function toArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    return Array.from(v);
  }
  return null;
}

// Normalize a frame/part id: trimmed non-empty string, or finite number ->
// string. Anything else -> null.
function normId(v) {
  if (typeof v === "string") {
    const s = v.trim();
    return s ? s : null;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

// finite number (numbers and numeric strings accepted) or fallback.
function finiteOr(v, fallback) {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

// [w,x,y,z] numbers from anything quaternion-like, or null when unusable.
function quatParts(q) {
  const a = toArray(q);
  if (!a || a.length < 4) return null;
  const w = Number(a[0]), x = Number(a[1]), y = Number(a[2]), z = Number(a[3]);
  if (!Number.isFinite(w) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [w, x, y, z];
}

// [x,y,z] numbers from anything vector-like, or null when unusable.
function vec3OrNull(v) {
  const a = toArray(v);
  if (!a || a.length < 3) return null;
  const x = Number(a[0]), y = Number(a[1]), z = Number(a[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

// Normalized quaternion from anything quaternion-like with a usable norm,
// or null (a zero-norm quaternion is invalid data, not the identity).
function quatOrNull(q) {
  const p = quatParts(q);
  if (!p) return null;
  const n = Math.hypot(p[0], p[1], p[2], p[3]);
  if (!Number.isFinite(n) || n < NORM_EPS) return null;
  return [p[0] / n, p[1] / n, p[2] / n, p[3] / n];
}

// Series metadata value (reference_id, target_id, frame_id, ...): accepts a
// per-sample array (first valid entry wins — metadata is expected constant),
// a scalar string/number, or nothing.
function metaId(series, key) {
  if (!series || typeof series !== "object") return null;
  const raw = series[key];
  if (raw == null) return null;
  const arr = toArray(raw);
  if (arr) {
    for (const el of arr) {
      const v = normId(el);
      if (v) return v;
    }
    return null;
  }
  return normId(raw);
}

// Numeric series metadata (frame_type): scalar or per-sample array.
function metaNumber(series, key) {
  if (!series || typeof series !== "object") return null;
  const raw = series[key];
  if (raw == null) return null;
  const arr = toArray(raw);
  if (arr) {
    for (const el of arr) {
      const n = finiteOr(el, NaN);
      if (Number.isFinite(n)) return n;
    }
    return null;
  }
  const n = finiteOr(raw, NaN);
  return Number.isFinite(n) ? n : null;
}

// ---------- quaternion math ([w,x,y,z]) ----------

// Normalize q; invalid or zero-norm input returns the identity (zero-norm guard).
export function quatNormalize(q) {
  const p = quatParts(q);
  if (!p) return [1, 0, 0, 0];
  const n = Math.hypot(p[0], p[1], p[2], p[3]);
  if (!Number.isFinite(n) || n < NORM_EPS) return [1, 0, 0, 0];
  return [p[0] / n, p[1] / n, p[2] / n, p[3] / n];
}

// Hamilton product a⊗b: applying the result rotates by b first, then by a.
// Invalid inputs are treated as identity. The product is not renormalized
// (unit inputs give a unit product up to floating-point error).
export function quatMultiply(a, b) {
  const A = quatParts(a) || [1, 0, 0, 0];
  const B = quatParts(b) || [1, 0, 0, 0];
  const [aw, ax, ay, az] = A;
  const [bw, bx, by, bz] = B;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

// Conjugate [w,-x,-y,-z] (= inverse for unit quaternions). Invalid input -> identity.
export function quatConjugate(q) {
  const p = quatParts(q);
  if (!p) return [1, 0, 0, 0];
  return [p[0], -p[1], -p[2], -p[3]];
}

// Rotate vector v by q (active rotation, q ⊗ [0,v] ⊗ q*). Invalid/zero-norm q
// acts as identity (zero-norm guard); an invalid v returns [0,0,0].
export function quatRotate(q, v) {
  const vec = vec3OrNull(v);
  if (!vec) return [0, 0, 0];
  const [x, y, z] = vec;
  const p = quatParts(q);
  if (!p) return [x, y, z];
  const n = Math.hypot(p[0], p[1], p[2], p[3]);
  if (!Number.isFinite(n) || n < NORM_EPS) return [x, y, z];
  const w = p[0] / n, qx = p[1] / n, qy = p[2] / n, qz = p[3] / n;
  // t = 2 * (q_xyz × v); v' = v + w*t + (q_xyz × t)
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [
    x + w * tx + (qy * tz - qz * ty),
    y + w * ty + (qz * tx - qx * tz),
    z + w * tz + (qx * ty - qy * tx),
  ];
}

// Spherical linear interpolation between a and b at u (clamped to [0,1]).
// Always takes the shortest path (b is negated when dot(a,b) < 0) and returns
// a normalized quaternion. Invalid/zero-norm inputs are skipped (the remaining
// valid endpoint is returned); two invalid inputs give the identity.
export function quatSlerp(a, b, u) {
  const A = quatOrNull(a);
  const B0 = quatOrNull(b);
  if (!A && !B0) return [1, 0, 0, 0];
  if (!A) return B0.slice();
  if (!B0) return A.slice();
  const t = Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0;
  let B = B0;
  let dot = A[0] * B[0] + A[1] * B[1] + A[2] * B[2] + A[3] * B[3];
  if (dot < 0) { // shortest path: negate b (same rotation, opposite hemisphere)
    B = [-B[0], -B[1], -B[2], -B[3]];
    dot = -dot;
  }
  if (dot > 0.9995) { // nearly parallel: normalized lerp is indistinguishable
    return quatNormalize([
      A[0] + (B[0] - A[0]) * t,
      A[1] + (B[1] - A[1]) * t,
      A[2] + (B[2] - A[2]) * t,
      A[3] + (B[3] - A[3]) * t,
    ]);
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
  const sinTheta = Math.sin(theta);
  if (Math.abs(sinTheta) < NORM_EPS) return A.slice(); // degenerate guard
  const s0 = Math.sin((1 - t) * theta) / sinTheta;
  const s1 = Math.sin(t * theta) / sinTheta;
  return quatNormalize([
    A[0] * s0 + B[0] * s1,
    A[1] * s0 + B[1] * s1,
    A[2] * s0 + B[2] * s1,
    A[3] * s0 + B[3] * s1,
  ]);
}

// ---------- relative series sanitizing + sampling ----------

// Reduce a raw RelativeState series to two independent tracks of clean samples:
//   posTrack = { t: number[], v: [x,y,z][] }
//   qTrack   = { t: number[], v: [w,x,y,z][] }   (pre-normalized)
// Samples with non-finite or out-of-order timestamps are dropped; rows that are
// missing/invalid simply do not contribute to that track. Only position and
// orientation are used for graph math (velocity/covariance are ignored here).
function sanitizeRelativeSeries(series) {
  const posTrack = { t: [], v: [] };
  const qTrack = { t: [], v: [] };
  if (!series || typeof series !== "object") return { posTrack, qTrack };
  const ts = toArray(series.t);
  if (!ts) return { posTrack, qTrack };
  const pos = toArray(series.position);
  const ori = toArray(series.orientation);
  let lastT = -Infinity;
  for (let i = 0; i < ts.length; i++) {
    const t = Number(ts[i]);
    if (!Number.isFinite(t) || t < lastT) continue; // bad or out-of-order sample
    lastT = t;
    const p = pos ? vec3OrNull(pos[i]) : null;
    const q = ori ? quatOrNull(ori[i]) : null;
    if (p) { posTrack.t.push(t); posTrack.v.push(p); }
    if (q) { qTrack.t.push(t); qTrack.v.push(q); }
  }
  return { posTrack, qTrack };
}

// Linear interpolation of a position track at t; freezes at the end samples
// outside the track's range. Null when the track is empty.
function sampleTrackVec(track, t) {
  const ts = track.t, vs = track.v, n = ts.length;
  if (!n) return null;
  if (t <= ts[0]) return vs[0].slice();
  if (t >= ts[n - 1]) return vs[n - 1].slice();
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (ts[m] <= t) lo = m; else hi = m;
  }
  const span = ts[hi] - ts[lo];
  const u = span > 0 ? (t - ts[lo]) / span : 0;
  const a = vs[lo], b = vs[hi];
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
}

// Normalized shortest-path slerp of an orientation track at t (same clamping).
function sampleTrackQuat(track, t) {
  const ts = track.t, vs = track.v, n = ts.length;
  if (!n) return null;
  if (t <= ts[0]) return vs[0].slice();
  if (t >= ts[n - 1]) return vs[n - 1].slice();
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (ts[m] <= t) lo = m; else hi = m;
  }
  const span = ts[hi] - ts[lo];
  const u = span > 0 ? (t - ts[lo]) / span : 0;
  return quatSlerp(vs[lo], vs[hi], u);
}

// ---------- TF tree ----------

// Build the TF graph for a recording.
//   rec          — the browser recording catalog ({ parts, events, ... }); every
//                  part may carry topics, and relative_state topics carry the
//                  series shape described at the top of this file.
//   absolutePose — injected callback (id, t) -> { position: [x,y,z] ECEF,
//                  orientation?: [w,x,y,z] ECEF } | null. It is the source of
//                  truth for absolute positions and may clamp to
//                  its own topic lifetime; it is called with the node-lifetime
//                  clamped time. Missing/throwing callbacks behave as null.
// Returns { nodes, edges, hasRelative, sample, edgeActive, linkPositions }:
//   nodes       Map<id, { id, label, part, born, died }>
//   edges       [{ index, topic, ownerPartId, reference_id, target_id,
//                  frameType, frameId, tStart, tEnd, childBorn, childDied,
//                  posTrack, qTrack }]
//   hasRelative true when any edge carries at least one usable sample
//   sample(id, t)      -> { position: [x,y,z], orientation: [w,x,y,z] } | null
//   edgeActive(edge, t) -> boolean
//   linkPositions(edge, t) -> [parentPos, childPos] | null
export function buildTFTree(rec, absolutePose) {
  const parts = rec && Array.isArray(rec.parts) ? rec.parts : [];
  const abs = typeof absolutePose === "function" ? absolutePose : null;

  // ---- nodes (arbitrary recording order; first part with a given id wins) ----
  const nodes = new Map();
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const id = normId(part.id);
    if (!id || nodes.has(id)) continue;
    const born = finiteOr(part.born, -Infinity);
    let died = finiteOr(part.died, Infinity);
    if (died < 0) died = Infinity; // Part.msg sentinel: died < 0 (e.g. -1) = alive
    if (died < born) died = born; // degenerate lifetime: freeze at born
    nodes.set(id, {
      id,
      label: typeof part.label === "string" && part.label ? part.label : id,
      part,
      born,
      died,
    });
  }

  // ---- sub-TF frame nodes (frames with no object of their own) ----
  // Registered so sample(frameName, t) resolves relative sub-TFs through the
  // graph and relative edges may reference other sub-TF frames. The /mviz/tf/
  // namespace is global and names are unique recording-wide (TFRule), so the
  // first occurrence wins; a segmented frame's lifetime spans all its
  // segment topics' windows.
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const subTfs = Array.isArray(part.sub_tfs) ? part.sub_tfs : [];
    if (!subTfs.length) continue;
    const topics = Array.isArray(part.topics) ? part.topics : [];
    const byName = new Map();
    for (const st of subTfs) {
      const id = normId(st && st.name);
      if (!id) continue;
      const topic = topics.find((tp) => tp && (tp.path === st.path || tp.name === st.path));
      const t0 = finiteOr(topic && topic.t_start, NaN);
      const t1 = finiteOr(topic && topic.t_end, NaN);
      const cur = byName.get(id);
      if (!cur) byName.set(id, { t0, t1 });
      else {
        if (Number.isFinite(t0)) cur.t0 = Number.isFinite(cur.t0) ? Math.min(cur.t0, t0) : t0;
        if (Number.isFinite(t1)) cur.t1 = Number.isFinite(cur.t1) ? Math.max(cur.t1, t1) : t1;
      }
    }
    for (const [id, w] of byName) {
      if (nodes.has(id)) continue; // never shadow an object id
      const born = Number.isFinite(w.t0) ? w.t0 : finiteOr(part.born, -Infinity);
      let died = Number.isFinite(w.t1) ? w.t1 : finiteOr(part.died, Infinity);
      if (died < 0) died = Infinity;
      if (died < born) died = born;
      nodes.set(id, {
        id, label: id, part: null, isSubTf: true,
        ownerPartId: normId(part.id), born, died,
      });
    }
  }

  // ---- edges: one per relative_state topic, in recording order ----
  // Schema 3.0: a topic path can be connected to several objects, so dedup
  // edges by topic path (the first occurrence wins) to avoid duplicate edges.
  const edges = [];
  const incoming = new Map(); // target_id -> [edge]
  const seenPaths = new Set();
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const ownerId = normId(part.id);
    const topics = Array.isArray(part.topics) ? part.topics : [];
    for (const topic of topics) {
      if (!topic || typeof topic !== "object" || topic.type !== "relative_state") continue;
      const pathKey = typeof topic.path === "string" && topic.path ? topic.path : null;
      if (pathKey) {
        if (seenPaths.has(pathKey)) continue;
        seenPaths.add(pathKey);
      }
      const series = topic.series && typeof topic.series === "object" ? topic.series : null;
      const referenceId = metaId(series, "reference_id");
      // target defaults to the owner part when the metadata is missing
      const targetId = metaId(series, "target_id") || ownerId;
      const { posTrack, qTrack } = sanitizeRelativeSeries(series);
      const trackStart = posTrack.t.length ? posTrack.t[0] : qTrack.t.length ? qTrack.t[0] : null;
      const trackEnd = posTrack.t.length ? posTrack.t[posTrack.t.length - 1]
        : qTrack.t.length ? qTrack.t[qTrack.t.length - 1] : null;
      let tStart = finiteOr(topic.t_start, trackStart ?? -Infinity);
      let tEnd = finiteOr(topic.t_end, trackEnd ?? Infinity);
      if (tEnd < tStart) tEnd = tStart; // defensive: reversed window collapses
      const edge = {
        index: edges.length,
        topic,
        ownerPartId: ownerId,
        reference_id: referenceId,
        target_id: targetId,
        frameType: metaNumber(series, "frame_type"),
        frameId: metaId(series, "frame_id"),
        tStart,
        tEnd,
        childBorn: -Infinity, // resolved from the child node below
        childDied: Infinity,
        posTrack,
        qTrack,
      };
      edges.push(edge);
      if (targetId) {
        if (!incoming.has(targetId)) incoming.set(targetId, []);
        incoming.get(targetId).push(edge);
      }
    }
  }
  for (const edge of edges) {
    const child = edge.target_id ? nodes.get(edge.target_id) : null;
    if (child) { edge.childBorn = child.born; edge.childDied = child.died; }
  }

  const hasRelative = edges.some((e) => e.posTrack.t.length > 0 || e.qTrack.t.length > 0);

  // ---- pose reconstruction ----

  function callAbsolute(id, t) {
    if (!abs) return null;
    try {
      const r = abs(id, t);
      return r && typeof r === "object" ? r : null;
    } catch {
      return null; // a throwing callback must not break sampling
    }
  }

  function sampleRec(id, t, visiting) {
    if (!id || !Number.isFinite(t)) return null;
    const node = nodes.get(id);
    if (!node || visiting.has(id)) return null; // unknown id or cycle guard
    // Clamp to the node's own lifetime so dead/not-yet-born frames freeze.
    const tEval = Math.max(node.born, Math.min(node.died, t));
    visiting.add(id);
    try {
      const absPose = callAbsolute(id, tEval);
      const absPos = absPose ? vec3OrNull(absPose.position) : null;
      const absQ = absPose ? quatOrNull(absPose.orientation) : null;

      // Incoming relative edges (parent -> this node), in recording order.
      // Position and orientation are sourced independently: the first edge
      // with usable data at tEval and a resolvable parent pose wins each aspect.
      // Two passes: edges whose topic window contains tEval are preferred;
      // only when nothing in-window could supply an aspect do out-of-window
      // edges contribute (their tracks clamp/freeze at the window bounds).
      // An out-of-window edge must never override an available absolute
      // attitude, so the second pass requires !absQ for orientation.
      let posSrc = null, qSrc = null;
      const inWindow = (edge) =>
        tEval >= edge.tStart - 1e-9 && tEval <= edge.tEnd + 1e-9;
      const consider = (edge, inWin) => {
        if (posSrc && qSrc) return;
        const refId = edge.reference_id;
        if (!refId || refId === id) return; // missing parent / self-edge
        const needPos = !absPos && !posSrc && edge.posTrack.t.length > 0;
        const needQ = !qSrc && edge.qTrack.t.length > 0 && (inWin || !absQ);
        if (!needPos && !needQ) return;
        const relPos = needPos ? sampleTrackVec(edge.posTrack, tEval) : null;
        const relQ = needQ ? sampleTrackQuat(edge.qTrack, tEval) : null;
        const wantPos = needPos && !!relPos;
        const wantQ = needQ && !!relQ;
        if (!wantPos && !wantQ) return; // no usable data at tEval
        const parentPose = sampleRec(refId, tEval, visiting);
        if (!parentPose) return; // missing/unresolvable parent (or cycle)
        if (wantPos && !posSrc) posSrc = { parentPose, relPos };
        if (wantQ && !qSrc) qSrc = { parentPose, relQ };
      };
      const inc = incoming.get(id) || [];
      for (const edge of inc) if (inWindow(edge)) consider(edge, true);
      if (!posSrc || !qSrc) {
        // Out-of-window edges contribute only as a freeze fallback, nearest
        // window first (the same "previous segment applies in a gap, last
        // segment after the end" convention as positionSegmentAt), recording
        // order breaking ties.
        const dist = (edge) =>
          tEval < edge.tStart ? edge.tStart - tEval
            : tEval > edge.tEnd ? tEval - edge.tEnd : 0;
        const outside = inc
          .map((edge, i) => ({ edge, i }))
          .filter(({ edge }) => !inWindow(edge))
          .sort((a, b) => dist(a.edge) - dist(b.edge) || a.i - b.i);
        for (const { edge } of outside) consider(edge, false);
      }

      // Position: absolutePose is the source of truth when it supplies one;
      // otherwise reconstruct through the relative parent (TF-only frames).
      let position = absPos ? absPos.slice() : null;
      if (!position && posSrc) {
        const r = quatRotate(posSrc.parentPose.orientation, posSrc.relPos);
        const p = posSrc.parentPose.position;
        position = [p[0] + r[0], p[1] + r[1], p[2] + r[2]];
      }
      if (!position) return null; // no position can be determined

      // Orientation: qChild = qParent * qRelative through the relative edge;
      // fall back to absolutePose orientation, then identity. (An edge that
      // carries only position samples contributes no relative rotation.)
      // Kill times never affect sampling: measurements stay valid after a kill.
      let orientation;
      if (qSrc) orientation = quatNormalize(quatMultiply(qSrc.parentPose.orientation, qSrc.relQ));
      else if (absQ) orientation = absQ.slice();
      else orientation = [1, 0, 0, 0];
      return { position, orientation };
    } finally {
      visiting.delete(id);
    }
  }

  function sample(id, t) {
    return sampleRec(normId(id), t, new Set());
  }

  // Pure time-window predicate: topic [tStart, tEnd] inclusive, child
  // [born, died] inclusive. Never throws, even with missing parents.
  function edgeActive(edge, t) {
    if (!edge || !Number.isFinite(t)) return false;
    if (t < edge.tStart || t > edge.tEnd) return false;
    if (t < edge.childBorn || t > edge.childDied) return false;
    return true;
  }

  // [parentPosition, childPosition] at the same t, only when the edge is
  // active, both poses exist, and the segment is non-zero; otherwise null.
  function linkPositions(edge, t) {
    if (!edgeActive(edge, t)) return null;
    const parent = sample(edge.reference_id, t);
    const child = sample(edge.target_id, t);
    if (!parent || !child) return null;
    const a = parent.position, b = child.position;
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    if (dx * dx + dy * dy + dz * dz <= LINK_EPS2) return null; // zero-length link
    return [a.slice(), b.slice()];
  }

  return { nodes, edges, hasRelative, sample, edgeActive, linkPositions };
}
