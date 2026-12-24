// Unit tests for the movable label arrows + event selection helpers — Node CI.
import assert from "node:assert/strict";
import {
  eventKey, visibleEvents, arrowPath, diamondPoints, shapePoints, shapePrimitives, textWidth,
  arrangeLabels, boxEdgeAnchor, labelBoxPoints, darkenColor, LABEL_SLANT,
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

test("boxEdgeAnchor attaches the arrow to the box border nearest the tip", () => {
  // tip below-left of the box -> bottom-left corner area
  const [ax, ay] = boxEdgeAnchor(100, 50, 80, 20, 60, 200);
  assert.equal(ax, 100);
  assert.equal(ay, 70);
  // tip right of the box -> right edge
  const [bx, by] = boxEdgeAnchor(100, 50, 80, 20, 300, 60);
  assert.equal(bx, 180);
  assert.equal(by, 60);
  // tip inside the box -> nearest edge midpoint
  const [cx] = boxEdgeAnchor(100, 50, 80, 20, 105, 60);
  assert.equal(cx, 100);
});

test("arrangeLabels separates overlapping boxes and keeps free ones exactly", () => {
  const items = [
    { key: "a", x: 100, y: 100, w: 60, h: 16, tipX: 130, tipY: 160 },
    { key: "b", x: 110, y: 104, w: 60, h: 16, tipX: 140, tipY: 164 }, // overlaps a
    { key: "c", x: 400, y: 300, w: 60, h: 16, tipX: 430, tipY: 360 }, // far away
  ];
  const placed = arrangeLabels(items, { width: 800, height: 600 });
  const A = placed.get("a"), B = placed.get("b"), C = placed.get("c");
  const overlap = (p, q) =>
    Math.min(p.x + 60, q.x + 60) - Math.max(p.x, q.x) > 0 &&
    Math.min(p.y + 16, q.y + 16) - Math.max(p.y, q.y) > 0;
  assert.ok(!overlap(A, B), `a and b still overlap: ${JSON.stringify(A)} ${JSON.stringify(B)}`);
  assert.deepEqual(A, { x: 100, y: 100 }); // first label keeps its desired spot
  assert.deepEqual(C, { x: 400, y: 300 }); // free label does not move at all
  for (const p of [A, B, C]) {
    assert.ok(p.x >= 0 && p.y >= 0 && p.x + 60 <= 800 && p.y + 16 <= 600);
  }
});

test("arrangeLabels clamps boxes into the view bounds", () => {
  const placed = arrangeLabels([{ key: "a", x: -50, y: -50, w: 60, h: 16 }], { width: 200, height: 100 });
  const A = placed.get("a");
  assert.ok(A.x >= 0 && A.y >= 0 && A.x + 60 <= 200 && A.y + 16 <= 100);
});

test("arrangeLabels handles a pile of coincident labels", () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ key: "k" + i, x: 200, y: 200, w: 50, h: 14, tipX: 200, tipY: 200 }));
  const placed = arrangeLabels(items, { width: 800, height: 600 });
  const pts = [...placed.values()];
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) {
      const ox = Math.min(pts[i].x + 50, pts[j].x + 50) - Math.max(pts[i].x, pts[j].x);
      const oy = Math.min(pts[i].y + 14, pts[j].y + 14) - Math.max(pts[i].y, pts[j].y);
      assert.ok(ox <= 0 || oy <= 0, `labels ${i}/${j} still overlap`);
    }
});

test("arrangeLabels: fixed (dragged) labels keep their spot and block others", () => {
  const items = [
    { key: "dragged", x: 100, y: 100, w: 60, h: 16, tipX: 130, tipY: 160, fixed: true },
    { key: "auto", x: 110, y: 104, w: 60, h: 16, tipX: 140, tipY: 164 },
  ];
  const placed = arrangeLabels(items, { width: 800, height: 600 });
  assert.deepEqual(placed.get("dragged"), { x: 100, y: 100 }); // fixed stays
  const B = placed.get("auto");
  const overlap =
    Math.min(B.x + 60, 160) - Math.max(B.x, 100) > 0 &&
    Math.min(B.y + 16, 116) - Math.max(B.y, 100) > 0;
  assert.ok(!overlap, "auto label must avoid the fixed one");
});

test("labelBoxPoints: rectangle without slant, parallelogram with slant", () => {
  assert.deepEqual(labelBoxPoints(10, 20, 100, 18), [[10, 20], [110, 20], [110, 38], [10, 38]]);
  const s = Math.round(18 * LABEL_SLANT);
  const pts = labelBoxPoints(10, 20, 100, 18, s);
  assert.deepEqual(pts, [[10 + s, 20], [110, 20], [110 - s, 38], [10, 38]]);
  // the parallelogram stays inside the bounding box
  for (const [x, y] of pts) {
    assert.ok(x >= 10 && x <= 110 && y >= 20 && y <= 38);
  }
  // slant is clamped to half the width
  const wide = labelBoxPoints(0, 0, 10, 100, 999);
  assert.deepEqual(wide, [[5, 0], [10, 0], [5, 100], [0, 100]]);
});

test("darkenColor darkens hex colors and passes others through", () => {
  assert.equal(darkenColor("#4a90d9", 0.45), "#294f77"); // (74,144,217) * 0.55
  assert.equal(darkenColor("#ffffff", 0.5), "#808080");
  assert.equal(darkenColor("#000000", 0.45), "#000000");
  assert.equal(darkenColor("#f00", 0), "#ff0000");
  assert.equal(darkenColor("rgb(1,2,3)", 0.45), "rgb(1,2,3)");
  assert.equal(darkenColor("#4a90d9", 0), "#4a90d9");
});

test("boxEdgeAnchor follows the slanted edges of a parallelogram", () => {
  const x = 100, y = 50, w = 100, h = 20, s = 7;
  // tip left of the box at mid height -> left edge, shifted right by s/2
  const [ax, ay] = boxEdgeAnchor(x, y, w, h, 40, 60, s);
  assert.equal(ay, 60);
  assert.equal(ax, x + s / 2);
  // tip right of the box at mid height -> right edge, shifted left by s/2
  const [bx] = boxEdgeAnchor(x, y, w, h, 300, 60, s);
  assert.equal(bx, x + w - s / 2);
  // tip above the box -> top edge, clamped to the shifted top span
  const [cx, cy] = boxEdgeAnchor(x, y, w, h, 102, 10, s);
  assert.equal(cy, y);
  assert.equal(cx, x + s);
  // tip below the box, left of the bottom span -> bottom-left corner (x, y+h)
  const [dx2, dy2] = boxEdgeAnchor(x, y, w, h, 90, 200, s);
  assert.equal(dy2, y + h);
  assert.equal(dx2, x);
  // slant = 0 keeps the rectangle behavior
  assert.deepEqual(boxEdgeAnchor(x, y, w, h, 40, 60), boxEdgeAnchor(x, y, w, h, 40, 60, 0));
});

console.log(`labelarrow: ${count} tests passed`);
