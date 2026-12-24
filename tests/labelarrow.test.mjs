// Unit tests for the movable label arrows + event selection helpers — Node CI.
import assert from "node:assert/strict";
import {
  eventKey, visibleEvents, arrowPath, diamondPoints, shapePoints, shapePrimitives, textWidth,
} from "../app/static/js/labelarrow.js";

let count = 0;
function test(name, fn) {
  fn();
  count++;
  console.log(`ok ${count} - ${name}`);
}

const segKind = (a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  if (Math.abs(dx) < 1e-9) return "V";
  if (Math.abs(dy) < 1e-9) return "H";
  assert.ok(Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-9, `not 45°: ${dx},${dy}`);
  return "D";
};

test("arrowPath uses only H/V/45° segments and ends at the tip", () => {
  for (const [x0, y0, x1, y1] of [[0, 0, 10, -4], [0, 0, 3, 10], [0, 0, -8, -8], [5, 5, 5, 9], [5, 5, 9, 5], [0, 0, 7, 3], [10, 10, 2, 3]]) {
    const pts = arrowPath(x0, y0, x1, y1);
    assert.deepEqual(pts[0], [x0, y0]);
    assert.deepEqual(pts[pts.length - 1], [x1, y1]);
    assert.ok(pts.length <= 3, `at most one 45° + one H/V segment, got ${JSON.stringify(pts)}`);
    for (let i = 1; i < pts.length; i++) segKind(pts[i - 1], pts[i]);
  }
});

test("arrowPath degenerate cases collapse to a single straight segment", () => {
  assert.deepEqual(arrowPath(3, 3, 3, 3), [[3, 3], [3, 3]]);
  assert.deepEqual(arrowPath(0, 0, 0, 5), [[0, 0], [0, 5]]);
  assert.deepEqual(arrowPath(0, 0, 5, 0), [[0, 0], [5, 0]]);
  assert.deepEqual(arrowPath(0, 0, 6, 6), [[0, 0], [6, 6]]); // pure 45°
});

test("diamondPoints is a closed diamond around the tip", () => {
  const d = diamondPoints(10, 20, 4);
  assert.deepEqual(d, [[10, 16], [14, 20], [10, 24], [6, 20]]);
});

test("shapePoints matches the timebar shapes", () => {
  assert.equal(shapePoints("circle", 0, 0, 5), null);
  assert.equal(shapePoints("cross", 0, 0, 5), null);
  const sq = shapePoints("square", 0, 0, 5);
  assert.equal(sq.length, 4);
  assert.ok(sq.every(([x, y]) => Math.abs(x) === 5 && Math.abs(y) === 5));
  assert.equal(shapePoints("triangle", 0, 0, 5).length, 3);
  assert.equal(shapePoints("diamond", 0, 0, 5).length, 4);
  assert.equal(shapePoints("star", 0, 0, 5).length, 10);
  assert.equal(shapePoints("pentagon", 0, 0, 5).length, 5);
  assert.equal(shapePoints("hexagon", 0, 0, 5).length, 6);
  // star alternates outer/inner radius
  const star = shapePoints("star", 0, 0, 10);
  assert.ok(Math.abs(Math.hypot(...star[0]) - 10) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...star[1]) - 4.5) < 1e-9);
});

test("shapePrimitives: circle -> circle, cross -> two bars, others -> polygon", () => {
  assert.equal(shapePrimitives("circle", 1, 2, 5, "#fff")[0].type, "circle");
  const cross = shapePrimitives("cross", 1, 2, 5, "#fff");
  assert.equal(cross.length, 2);
  assert.ok(cross.every((p) => p.type === "line"));
  const tri = shapePrimitives("triangle", 1, 2, 5, "#fff");
  assert.equal(tri[0].type, "polygon");
  assert.equal(tri[0].points.length, 3);
  assert.equal(tri[0].stroke, "#fff");
});

test("eventKey is stable and distinguishes same-name events", () => {
  const a = { kind: "imported", name: "SECO", t: 520 };
  const b = { kind: "imported", name: "SECO", t: 521 };
  assert.equal(eventKey(a), "imported|SECO|520");
  assert.notEqual(eventKey(a), eventKey(b));
  assert.equal(eventKey({ name: "x", t: 1 }), "event|x|1");
});

test("visibleEvents: null shows all, otherwise only selected keys", () => {
  const evs = [
    { kind: "imported", name: "a", t: 1 },
    { kind: "derived", name: "b", t: 2 },
    { kind: "imported", name: "c", t: 3 },
  ];
  assert.equal(visibleEvents(evs, null).length, 3);
  assert.equal(visibleEvents(evs, undefined).length, 3);
  const sel = [eventKey(evs[0]), eventKey(evs[2])];
  assert.deepEqual(visibleEvents(evs, sel).map((e) => e.name), ["a", "c"]);
  assert.equal(visibleEvents(evs, []).length, 0);
  assert.equal(visibleEvents(null, null).length, 0);
});

test("textWidth approximates the scene's text metric", () => {
  assert.equal(textWidth("", 10), 0);
  assert.ok(Math.abs(textWidth("abcd", 10) - 21.6) < 1e-9);
});

console.log(`labelarrow: ${count} tests passed`);
