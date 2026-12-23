// Regression tests for the timeline fixes (pure helpers in timeline_map.js):
//  1. the timeline-map cache key must cover the ACTIVE TAB's compact records
//     (compactRecordsSignature) — width/tView alone reused another tab's geometry;
//  2. a plain click outside an existing selection must clear it BEFORE seek()
//     (resolveSeekClick) — seek() clamps to the selection;
//  3. seek targets and auto-centering must stay finite/clamped/monotonic
//     (clampSeekTime, centeredView), also across compact periods;
//  4. playhead/lifetime geometry must stay visible, finite and ordered across
//     compact boundaries (playheadFraction, spanToPixels);
//  5. single ROS-message selection matching (messageSelKey/messageSelMatches/
//     messageSelSamplePresent) used by the dot click -> messageinspect.js wiring
//     and by reload.js when a topic/sample vanishes.
// The DOM wiring itself (AbortController listener generations, helper adoption)
// is contract-tested in tests/test_timebar_regressions.py.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createTimeMap,
  timeToX,
  xToTime,
  compactRecordsSignature,
  clampSeekTime,
  resolveSeekClick,
  centeredView,
  stableCenteredView,
  compactIntersectsView,
  centerThrottleDue,
  playheadFraction,
  clampPlayheadX,
  spanToPixels,
  messageSelKey,
  messageSelMatches,
  messageSelSamplePresent,
} from "../app/static/js/timeline_map.js";

const close = (actual, expected, eps = 1e-7) => {
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} != ${expected}`);
};

// Mirrors the cache key built by syncTimelineMap() in timebar.js.
const mapCacheKey = (width, t0, t1, records) =>
  `${width}|${t0}|${t1}|${compactRecordsSignature(records)}`;

test("compact-records signature separates tabs that share width and tView", () => {
  const tabA = [];
  const tabB = [{ id: "p1", t0: 20, t1: 40, width: 40, collapsed: true }];
  // Same lane width + same time window, different tab records: the old cache
  // key (width/tView only) collided here and reused tab A's map for tab B.
  assert.notEqual(mapCacheKey(1000, 0, 100, tabA), mapCacheKey(1000, 0, 100, tabB));
  // Identical records -> identical key (cache reuse is safe).
  assert.equal(
    mapCacheKey(1000, 0, 100, tabB),
    mapCacheKey(1000, 0, 100, [{ id: "p1", t0: 20, t1: 40, width: 40, collapsed: true }])
  );
  // Expanded records consume no lane width -> same signature as absent.
  assert.equal(compactRecordsSignature([{ id: "p1", t0: 20, t1: 40, width: 40, collapsed: false }]), "");
  // Every geometry-affecting field moves the signature.
  assert.notEqual(compactRecordsSignature(tabB), compactRecordsSignature([{ id: "p1", t0: 20, t1: 40, width: 55 }]));
  assert.notEqual(compactRecordsSignature(tabB), compactRecordsSignature([{ id: "p1", t0: 20, t1: 45, width: 40 }]));
  assert.notEqual(compactRecordsSignature(tabB), compactRecordsSignature([{ id: "p2", t0: 20, t1: 40, width: 40 }]));
  // Records that produce no geometry produce no signature.
  assert.equal(compactRecordsSignature([null, { t0: NaN, t1: 20 }, { t0: 30, t1: 30 }, { t0: 50, t1: 40 }]), "");
  assert.equal(compactRecordsSignature(null), "");
  assert.equal(compactRecordsSignature("nope"), "");
  assert.equal(compactRecordsSignature([]), "");
});

test("reusing another tab's map would jump the playhead — the signature key prevents it", () => {
  const mapA = createTimeMap(0, 100, 1000, []); // tab A: no compact periods
  const mapB = createTimeMap(0, 100, 1000, [{ id: "p1", t0: 20, t1: 40, width: 40 }]); // tab B
  // Same width/tView, different geometry: the fractions really differ…
  assert.notEqual(playheadFraction(30, mapA), playheadFraction(30, mapB));
  close(playheadFraction(30, mapA), 0.3);
  close(playheadFraction(30, mapB), 0.26);
  const spanA = spanToPixels(25, 35, mapA);
  const spanB = spanToPixels(25, 35, mapB);
  assert.notEqual(spanA.x1 - spanA.x0, spanB.x1 - spanB.x0);
  // …so the cache key must (and does) distinguish the two record sets.
  assert.notEqual(
    mapCacheKey(1000, 0, 100, []),
    mapCacheKey(1000, 0, 100, [{ id: "p1", t0: 20, t1: 40, width: 40 }])
  );
});

test("click outside a selection clears it BEFORE seeking (no clamp to the old selection)", () => {
  const sel = { t0: 100, t1: 200 };
  const inside = resolveSeekClick(150, sel, 600);
  assert.equal(inside.insideSelection, true);
  assert.equal(inside.clearSelection, false);
  close(inside.t, 150);
  // The regression: clicking at T+50 with selection [100,200] used to seek()
  // first, which clamped the click to T+100 (the selection edge).
  const left = resolveSeekClick(50, sel, 600);
  assert.equal(left.insideSelection, false);
  assert.equal(left.clearSelection, true);
  close(left.t, 50);
  const right = resolveSeekClick(250, sel, 600);
  assert.equal(right.clearSelection, true);
  close(right.t, 250);
  // Selection-boundary epsilon matches the previous in-selection test.
  assert.equal(resolveSeekClick(100 - 5e-7, sel, 600).insideSelection, true);
  assert.equal(resolveSeekClick(200 + 5e-7, sel, 600).insideSelection, true);
  assert.equal(resolveSeekClick(100 - 2e-6, sel, 600).insideSelection, false);
  // No selection: plain seek, nothing to clear.
  const plain = resolveSeekClick(50, null, 600);
  assert.equal(plain.insideSelection, false);
  assert.equal(plain.clearSelection, false);
  close(plain.t, 50);
  // Unmappable click: no seek, no clear.
  const bad = resolveSeekClick(NaN, sel, 600);
  assert.equal(bad.t, null);
  assert.equal(bad.clearSelection, false);
  assert.equal(bad.insideSelection, false);
  // Clamped to the recording, finite.
  close(resolveSeekClick(700, null, 600).t, 600);
  close(resolveSeekClick(-30, null, 600).t, 0);
  // Reversed selection bounds are handled.
  const rev = { t0: 200, t1: 100 };
  assert.equal(resolveSeekClick(150, rev, 600).insideSelection, true);
  assert.equal(resolveSeekClick(50, rev, 600).clearSelection, true);
  close(resolveSeekClick(50, rev, 600).t, 50);
});

test("seek targets stay finite, clamped and monotonic", () => {
  assert.ok(Number.isFinite(clampSeekTime(NaN, null, 600)));
  assert.ok(Number.isFinite(clampSeekTime(Infinity, null, 600)));
  close(clampSeekTime(-5, null, 600), 0);
  close(clampSeekTime(700, null, 600), 600);
  // Selection clamp preserved for programmatic seeks (toolbar Start/End etc.).
  close(clampSeekTime(50, { t0: 100, t1: 200 }, 600), 100);
  close(clampSeekTime(250, { t0: 100, t1: 200 }, 600), 200);
  close(clampSeekTime(150, { t0: 100, t1: 200 }, 600), 150);
  close(clampSeekTime(50, { t0: 200, t1: 100 }, 600), 100); // reversed bounds
  assert.ok(Number.isFinite(clampSeekTime(50, null, NaN))); // unknown duration
  // Monotonic non-decreasing in t for fixed selection/duration.
  let prev = -Infinity;
  for (let t = -50; t <= 650; t += 7) {
    const v = clampSeekTime(t, { t0: 100, t1: 200 }, 600);
    assert.ok(Number.isFinite(v) && v >= prev, `non-monotonic seek at t=${t}`);
    prev = v;
  }
});

test("centeredView keeps the window finite, clamped and width-preserving", () => {
  // Full range: nothing to center.
  assert.equal(centeredView(50, 0, 600, 600).changed, false);
  // Mid-recording: center on the playhead, width preserved.
  const mid = centeredView(200, 0, 100, 600);
  assert.equal(mid.changed, true);
  close(mid.t0, 150);
  close(mid.t1, 250);
  // Clamped at the left/right edges.
  assert.equal(centeredView(10, 0, 100, 600).changed, false); // already at 0
  const right = centeredView(590, 0, 100, 600);
  assert.equal(right.changed, true);
  close(right.t0, 500);
  close(right.t1, 600);
  // Already centered -> no rerender.
  assert.equal(centeredView(200, 150, 250, 600).changed, false);
  // Non-finite / degenerate input never produces a rerender or NaN geometry.
  assert.equal(centeredView(NaN, 0, 100, 600).changed, false);
  assert.equal(centeredView(50, NaN, 100, 600).changed, false);
  assert.equal(centeredView(50, 0, NaN, 600).changed, false);
  assert.equal(centeredView(50, 0, 100, NaN).changed, false);
  assert.equal(centeredView(50, 100, 100, 600).changed, false); // zero-width view
  // Reversed view bounds are normalized.
  const rev = centeredView(200, 100, 0, 600);
  assert.equal(rev.changed, true);
  close(rev.t0, 150);
  close(rev.t1, 250);
});

test("auto-centering throttle uses wall time in both directions and at any rate", () => {
  assert.equal(centerThrottleDue(0, 1000), true);
  assert.equal(centerThrottleDue(1000, 1249), false);
  assert.equal(centerThrottleDue(1000, 1250), true);
  assert.equal(centerThrottleDue(1000, 900), true); // wall-clock jump re-syncs
  assert.equal(centerThrottleDue(Number.NaN, 1000), true);
  assert.equal(centerThrottleDue(1000, Number.NaN), false);
  // The same 250 ms wall interval applies to forward and backward recording
  // time; unlike the old recording-delta check, backward playback cannot stall.
  for (const recordingTimes of [[0, 100, 200], [200, 100, 0]]) {
    let lastAt = 0;
    let centers = 0;
    recordingTimes.forEach((_t, i) => {
      const now = 1000 + i * 250;
      if (centerThrottleDue(lastAt, now, 250)) { centers++; lastAt = now; }
    });
    assert.equal(centers, recordingTimes.length);
  }
});

test("playhead line and pill coordinates stay inside the lane at both endpoints", () => {
  assert.equal(clampPlayheadX(50, 100, 1000, 2), 100);
  assert.equal(clampPlayheadX(500, 100, 1000, 2), 500);
  assert.equal(clampPlayheadX(1100, 100, 1000, 2), 1098);
  assert.equal(clampPlayheadX(1100, 100, 1, 2), 100); // degenerate narrow lane
  assert.equal(clampPlayheadX(Number.NaN, 100, 1000, 2), 100);
  for (const x of [100, 1098]) {
    const clamped = clampPlayheadX(x, 100, 1000, 2);
    assert.ok(clamped >= 100 && clamped + 2 <= 1100);
  }
});

test("compact spans pin auto-centering instead of moving the playhead backwards", () => {
  const periods = [{ id: "c", t0: 100, t1: 200, width: 40, collapsed: true }];
  assert.equal(compactIntersectsView(periods, 0, 600), true);
  assert.equal(compactIntersectsView(periods, 0, 100), false); // touching is not overlap
  assert.equal(compactIntersectsView(periods, 200, 300), false);
  assert.equal(compactIntersectsView(periods, 150, 160), true);
  assert.deepEqual(stableCenteredView(150, 0, 600, 6000, periods), { t0: 0, t1: 600, changed: false });
  // The ordinary candidate would be [100,200], exactly the compact span; it is
  // rejected before fixed-pixel geometry can jump under the cursor.
  assert.deepEqual(stableCenteredView(150, 0, 100, 6000, periods), { t0: 0, t1: 100, changed: false });
  const ordinary = stableCenteredView(500, 400, 500, 6000, periods);
  assert.equal(ordinary.changed, true);
  close(ordinary.t0, 450);
  close(ordinary.t1, 550);
  // Tick-driven centering must not catch up from outside a frozen window across
  // compact geometry. An explicit seek opts in to that intentional recenter.
  assert.deepEqual(stableCenteredView(500, 0, 100, 6000, periods), { t0: 0, t1: 100, changed: false });
  const manual = stableCenteredView(500, 0, 100, 6000, periods, true);
  assert.equal(manual.changed, true);
  close(manual.t0, 450);
  close(manual.t1, 550);
});

test("playback with auto-centering stays monotonic and jump-free with compact periods", () => {
  const dur = 600, W = 100;
  const compacts = [
    { id: "a", t0: 120, t1: 180, width: 40 },
    { id: "b", t0: 300, t1: 360, width: 40 },
  ];
  let cur = { t0: 0, t1: W };
  let prevT0 = -Infinity;
  let prevF = null;
  let frozenView = null;
  for (let t = 0; t <= dur + 1e-9; t += 0.25) {
    const v = stableCenteredView(t, cur.t0, cur.t1, dur, compacts);
    if (v.changed) cur = { t0: v.t0, t1: v.t1 };
    if (t === 120) frozenView = { ...cur };
    if (t > 120 && frozenView) assert.deepEqual(cur, frozenView, `frozen window moved at t=${t}`);
    assert.ok(cur.t0 >= -1e-9 && cur.t1 <= dur + 1e-9, `window out of range at t=${t}`);
    close(cur.t1 - cur.t0, W, 1e-6); // width preserved across every recenter
    assert.ok(cur.t0 >= prevT0 - 1e-9, `window moved backwards at t=${t}`);
    prevT0 = cur.t0;
    const map = createTimeMap(cur.t0, cur.t1, 1000, compacts);
    const f = playheadFraction(t, map);
    assert.ok(Number.isFinite(f) && f >= 0 && f <= 1, `bad playhead fraction at t=${t}`);
    if (prevF !== null) {
      assert.ok(f >= prevF - 1e-9, `playhead moved backwards at t=${t}: ${prevF} -> ${f}`);
      assert.ok(Math.abs(f - prevF) <= 0.01, `playhead jump at t=${t}: ${prevF} -> ${f}`);
    }
    prevF = f;
  }
  close(cur.t0, 20, 1e-6); // no delayed catch-up jump after the compact freeze
  close(cur.t1 - cur.t0, W, 1e-6);
  assert.ok(cur.t0 >= 0 && cur.t1 <= dur);
});

test("backward playback recenters monotonically with the same compact geometry", () => {
  const dur = 600, W = 100;
  const compacts = [
    { id: "a", t0: 120, t1: 180, width: 40 },
    { id: "b", t0: 300, t1: 360, width: 40 },
  ];
  let cur = { t0: dur - W, t1: dur };
  let prevT0 = Infinity, prevF = null, frozenView = null;
  for (let t = dur; t >= -1e-9; t -= 0.25) {
    const v = stableCenteredView(t, cur.t0, cur.t1, dur, compacts);
    if (v.changed) cur = { t0: v.t0, t1: v.t1 };
    if (t === 360) frozenView = { ...cur };
    if (t < 360 && frozenView) assert.deepEqual(cur, frozenView, `backward frozen window moved at t=${t}`);
    assert.ok(cur.t0 <= prevT0 + 1e-9, `window moved forwards at t=${t}`);
    prevT0 = cur.t0;
    const f = playheadFraction(t, createTimeMap(cur.t0, cur.t1, 1000, compacts));
    if (prevF !== null) {
      assert.ok(f <= prevF + 1e-9, `playhead moved forwards at t=${t}: ${prevF} -> ${f}`);
      assert.ok(Math.abs(f - prevF) <= 0.01, `backward playhead jump at t=${t}`);
    }
    prevF = f;
  }
  close(cur.t0, 360, 1e-6);
});

test("playhead fraction stays finite, ordered and moving across compact boundaries", () => {
  const map = createTimeMap(0, 100, 1000, [
    { id: "a", t0: 20, t1: 40, width: 40 },
    { id: "b", t0: 70, t1: 90, width: 55 },
  ]);
  let prev = -Infinity;
  for (let t = 0; t <= 100; t += 0.5) {
    const f = playheadFraction(t, map);
    assert.ok(Number.isFinite(f) && f >= 0 && f <= 1, `bad fraction at t=${t}`);
    assert.ok(f >= prev - 1e-12, `playhead moved backwards at t=${t}`);
    prev = f;
  }
  // Inside a compact span the playhead keeps moving (strictly increasing).
  const fs = [20, 25, 30, 35, 40].map((t) => playheadFraction(t, map));
  for (let i = 1; i < fs.length; i++) assert.ok(fs[i] > fs[i - 1], `playhead stuck inside compact at index ${i}`);
  // Out-of-range and degenerate input clamp safely.
  assert.equal(playheadFraction(-10, map), 0);
  assert.equal(playheadFraction(110, map), 1);
  assert.equal(playheadFraction(NaN, map), 0);
  assert.equal(playheadFraction(50, null), 0);
});

test("lifetime/span geometry stays visible, finite and ordered across compact boundaries", () => {
  const map = createTimeMap(0, 100, 1000, [
    { id: "a", t0: 20, t1: 40, width: 40 },
    { id: "b", t0: 70, t1: 90, width: 55 },
  ]);
  // Lifetime entirely inside a compact span: visible, ordered, inside the span's pixels.
  const inner = spanToPixels(25, 35, map);
  assert.equal(inner.visible, true);
  assert.ok(inner.x0 < inner.x1);
  assert.ok(inner.x0 >= timeToX(20, map) - 1e-9 && inner.x1 <= timeToX(40, map) + 1e-9);
  // Spanning a compact boundary maps exactly onto the piecewise map.
  const span = spanToPixels(10, 50, map);
  assert.equal(span.visible, true);
  close(span.x0, timeToX(10, map));
  close(span.x1, timeToX(50, map));
  // Whole window / partial overlaps at both edges.
  const whole = spanToPixels(0, 100, map);
  assert.equal(whole.visible, true);
  close(whole.x0, 0);
  close(whole.x1, 1000);
  const leftEdge = spanToPixels(-50, 10, map);
  assert.equal(leftEdge.visible, true);
  close(leftEdge.x0, 0);
  close(leftEdge.x1, timeToX(10, map));
  const rightEdge = spanToPixels(95, 150, map);
  assert.equal(rightEdge.visible, true);
  close(rightEdge.x1, 1000);
  // No overlap -> not visible (the row renders no line, as before).
  assert.equal(spanToPixels(-50, -10, map).visible, false);
  assert.equal(spanToPixels(110, 150, map).visible, false);
  assert.equal(spanToPixels(30, 30, map).visible, false); // zero duration
  // Reversed arguments normalize; malformed input is safe.
  assert.deepEqual(spanToPixels(50, 10, map), spanToPixels(10, 50, map));
  assert.deepEqual(spanToPixels(NaN, 10, map), { x0: 0, x1: 0, visible: false });
  assert.equal(spanToPixels(10, 20, createTimeMap(5, 5, 100)).visible, false); // degenerate map
  assert.equal(spanToPixels(10, 20, null).visible, false);
  // Consecutive spans tile the lane with no gaps/overlaps at compact boundaries:
  // lifetime lines cannot disappear between segments.
  const tiles = [[0, 20], [20, 40], [40, 70], [70, 90], [90, 100]];
  let prevX1 = 0;
  for (const [a, b] of tiles) {
    const s = spanToPixels(a, b, map);
    assert.equal(s.visible, true, `tile [${a},${b}] not visible`);
    assert.ok(s.x1 > s.x0, `tile [${a},${b}] collapsed`);
    close(s.x0, prevX1, 1e-9);
    assert.ok(s.x0 >= 0 && s.x1 <= 1000);
    prevX1 = s.x1;
  }
  close(prevX1, 1000, 1e-9);
});

test("playback and seeking inside compact periods stay monotonic, finite and correctly mapped", () => {
  const map = createTimeMap(0, 100, 1000, [{ id: "c", t0: 40, t1: 60, width: 40 }]);
  // Simulated playback at 10 Hz across the compact boundary.
  let prevF = -Infinity;
  for (let t = 0; t <= 100 + 1e-9; t += 0.1) {
    const f = playheadFraction(t, map);
    assert.ok(Number.isFinite(f) && f >= 0 && f <= 1);
    assert.ok(f >= prevF - 1e-12, `playhead jumped backwards at t=${t}`);
    if (prevF >= 0) assert.ok(f - prevF <= 0.01, `playhead jump at t=${t}: ${prevF} -> ${f}`);
    prevF = f;
  }
  // The map is continuous at the compact boundaries (no pixel jump).
  for (const b of [40, 60]) {
    assert.ok(Math.abs(timeToX(b - 1e-6, map) - timeToX(b + 1e-6, map)) < 1e-3, `discontinuity at t=${b}`);
  }
  // Seeking inside the compact span round-trips exactly (correctly mapped).
  for (let t = 40; t <= 60; t += 1) {
    close(xToTime(timeToX(t, map), map), t, 1e-6);
  }
  close(timeToX(50, map), 500);
  close(xToTime(500, map), 50);
  // Pixel -> time inversion is monotonic and bounded across the whole lane.
  let prevT = -Infinity;
  for (let x = 0; x <= 1000; x += 1) {
    const t = xToTime(x, map);
    assert.ok(Number.isFinite(t) && t >= 0 && t <= 100);
    assert.ok(t >= prevT - 1e-12, `xToTime moved backwards at x=${x}`);
    prevT = t;
  }
});

test("single-message selection matching (dot highlight + reload cleanup)", () => {
  // Normalization of state.messageSel ({partId, topicName, t, index}).
  assert.equal(messageSelKey(null), null);
  assert.equal(messageSelKey({}), null);
  assert.equal(messageSelKey({ partId: "p", topicName: "t", t: NaN }), null);
  assert.equal(messageSelKey({ partId: "p", t: 5 }), null);
  assert.deepEqual(messageSelKey({ partId: "p", topicName: "t", t: 5, index: 3 }), {
    partId: "p",
    topicName: "t",
    t: 5,
  });
  assert.deepEqual(messageSelKey({ partId: 7, topicName: "t", t: "2.5" }), { partId: "7", topicName: "t", t: 2.5 });

  const sel = { partId: "p", topicName: "t", t: 5, index: 3 };
  // Dot highlight: same part/topic and sample time within epsilon.
  assert.equal(messageSelMatches(sel, "p", "t", 5), true);
  assert.equal(messageSelMatches(sel, "p", "t", 5 + 5e-7), true);
  assert.equal(messageSelMatches(sel, "p", "t", 5 + 2e-6), false);
  assert.equal(messageSelMatches(sel, "p", "t", 5, 1e-3), true); // custom epsilon
  assert.equal(messageSelMatches(sel, "other", "t", 5), false);
  assert.equal(messageSelMatches(sel, "p", "other", 5), false);
  assert.equal(messageSelMatches(null, "p", "t", 5), false);
  assert.equal(messageSelMatches(sel, "p", "t", NaN), false);

  // Reload cleanup: the sample must still exist in the (new) series.
  assert.equal(messageSelSamplePresent(sel, [0, 5, 10]), true);
  assert.equal(messageSelSamplePresent(sel, [0, 5 + 5e-7, 10]), true);
  assert.equal(messageSelSamplePresent(sel, [0, 5 + 2e-6, 10]), false);
  assert.equal(messageSelSamplePresent(sel, [0, 1, 2]), false); // sample gone after reload
  assert.equal(messageSelSamplePresent(sel, []), false);
  assert.equal(messageSelSamplePresent(sel, null), false);
  assert.equal(messageSelSamplePresent(sel, Float64Array.from([0, 5, 10])), true); // typed arrays
  assert.equal(messageSelSamplePresent(null, [0, 5, 10]), false);
  assert.equal(messageSelSamplePresent({ partId: "p", topicName: "t", t: NaN }, [0, 5]), false);
});
