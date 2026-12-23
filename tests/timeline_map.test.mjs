import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCompactPeriods,
  createTimeMap,
  timeToX,
  xToTime,
} from "../app/static/js/timeline_map.js";

const close = (actual, expected, eps = 1e-7) => {
  assert.ok(Math.abs(actual - expected) <= eps, `${actual} != ${expected}`);
};

test("ordinary time is a linear identity-scaled map", () => {
  const map = createTimeMap(0, 100, 1000);
  assert.equal(map.segments.length, 1);
  assert.equal(map.compactWidth, 0);
  close(timeToX(0, map), 0);
  close(timeToX(25, map), 250);
  close(timeToX(100, map), 1000);
  close(xToTime(750, map), 75);
});

test("a compact span has fixed width and invertible internal time", () => {
  const map = createTimeMap(0, 100, 1000, [{ t0: 20, t1: 40, width: 40 }]);
  assert.equal(map.segments.length, 3);
  close(map.compactWidth, 40);
  close(map.normalDuration, 80);
  close(timeToX(20, map), 240);
  close(timeToX(30, map), 260);
  close(timeToX(40, map), 280);
  close(timeToX(60, map), 520);
  close(xToTime(260, map), 30);
  close(xToTime(520, map), 60);
});

test("round trips hold at segment boundaries and across the lane", () => {
  const map = createTimeMap(10, 110, 777, [
    { t0: 20, t1: 30, width: 35 },
    { t0: 70, t1: 90, width: 55 },
  ]);
  for (const t of [10, 20, 25, 30, 45, 70, 80, 90, 110]) {
    close(xToTime(timeToX(t, map), map), t, 1e-6);
  }
  for (let x = 0; x <= 777; x += 7) {
    const t = xToTime(x, map);
    assert.ok(t >= 10 && t <= 110);
    close(timeToX(t, map), x, 1e-6);
  }
});

test("overlapping and touching compact periods merge deterministically", () => {
  const merged = normalizeCompactPeriods([
    { t0: 20, t1: 40, width: 80, name: "second" },
    { t0: 10, t1: 25, width: 40, name: "first" },
    { t0: 50, t1: 60, width: 30 },
    { t0: 60, t1: 70, width: 50 },
  ], 0, 100, 1000);
  assert.equal(merged.length, 2);
  assert.deepEqual([merged[0].t0, merged[0].t1, merged[0].width], [10, 40, 80]);
  assert.equal(merged[0].name, "first");
  assert.deepEqual([merged[1].t0, merged[1].t1, merged[1].width], [50, 70, 50]);
});

test("compact widths are capped at sixty percent of the lane", () => {
  const map = createTimeMap(0, 100, 1000, [
    { t0: 0, t1: 10, width: 200 },
    { t0: 20, t1: 30, width: 200 },
    { t0: 40, t1: 50, width: 200 },
    { t0: 60, t1: 70, width: 200 },
  ]);
  close(map.compactWidth, 600);
  close(map.segments.reduce((w, s) => w + (s.x1 - s.x0), 0), 1000);
  assert.ok(map.segments.some((s) => !s.compact && s.x1 > s.x0));
});

test("narrow lanes scale widths without producing NaN or negative pixels", () => {
  const map = createTimeMap(0, 10, 10, [
    { t0: 1, t1: 2, width: 40 },
    { t0: 3, t1: 4, width: 40 },
  ]);
  close(map.compactWidth, 6);
  for (const s of map.segments) {
    assert.ok(Number.isFinite(s.x0) && Number.isFinite(s.x1));
    assert.ok(s.x1 >= s.x0);
  }
  assert.ok(Number.isFinite(xToTime(5, map)));
});

test("full-view compact periods consume the whole lane and remain invertible", () => {
  const map = createTimeMap(0, 100, 1000, [{ t0: 0, t1: 100, width: 40 }]);
  assert.equal(map.normalDuration, 0);
  close(map.compactWidth, 1000);
  assert.equal(map.segments.length, 1);
  close(timeToX(50, map), 500);
  close(xToTime(500, map), 50);
  close(timeToX(100, map), 1000);
});

test("records are clamped to the visible recording and invalid ones ignored", () => {
  const merged = normalizeCompactPeriods([
    null,
    { t0: NaN, t1: 20 },
    { t0: 20, t1: 20 },
    { t0: -20, t1: 10, width: 999 },
    { t0: 90, t1: 120, width: -5 },
    { t0: 30, t1: 40, collapsed: false },
  ], 0, 100, 500);
  assert.equal(merged.length, 2);
  assert.deepEqual([merged[0].t0, merged[0].t1, merged[0].width], [0, 10, 200]);
  assert.deepEqual([merged[1].t0, merged[1].t1, merged[1].width], [90, 100, 8]);
});

test("zero duration and malformed inputs are safe", () => {
  assert.deepEqual(normalizeCompactPeriods([{ t0: 0, t1: 1 }], NaN, 10, 100), []);
  assert.deepEqual(normalizeCompactPeriods(null, 0, 10, 100), []);
  const zero = createTimeMap(5, 5, 100, [{ t0: 0, t1: 10 }]);
  assert.equal(zero.segments.length, 0);
  assert.equal(timeToX(5, zero), 0);
  assert.equal(xToTime(50, zero), 5);
  const reversed = createTimeMap(100, 0, 100);
  close(timeToX(25, reversed), 25);
});

test("out-of-range coordinates clamp to recording endpoints", () => {
  const map = createTimeMap(10, 20, 200, [{ t0: 12, t1: 14, width: 40 }]);
  assert.equal(timeToX(-100, map), 0);
  assert.equal(timeToX(100, map), 200);
  assert.equal(xToTime(-1, map), 10);
  assert.equal(xToTime(201, map), 20);
  assert.equal(timeToX(NaN, map), 0);
  assert.equal(xToTime(NaN, map), 10);
});
