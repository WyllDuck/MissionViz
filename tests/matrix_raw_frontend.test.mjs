import test from "node:test";
import assert from "node:assert/strict";

// state.js reads preferences at module evaluation; provide the small browser
// surface needed by these pure value-formatting tests.
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const {
  topicDtype,
  matrixSampleAt,
  matrixInline,
  topicValueAt,
  topicValueLines,
} = await import("../app/static/js/state.js");
const { matrixTableHtml } = await import("../app/static/js/matrixview.js");

const matrixTopic = () => ({
  name: "aero/Cd",
  type: "matrix",
  const: true,
  interp: "step",
  units: "1",
  series: {
    t: [0, 10],
    v: [
      [[0.32, 0.01], [0.01, 0.28]],
      [[0.4, 0.02], [0.02, 0.3]],
    ],
    row_labels: [["x", "y"], ["x", "y"]],
    column_labels: [["x", "y"], ["x", "y"]],
  },
});

test("matrix topics have their own dtype and labeled sample metadata", () => {
  const topic = matrixTopic();
  assert.equal(topicDtype(topic), "matrix");
  const sample = matrixSampleAt(topic, 10);
  assert.equal(sample.index, 1);
  assert.deepEqual(sample.value, [[0.4, 0.02], [0.02, 0.3]]);
  assert.deepEqual(sample.rowLabels, ["x", "y"]);
  assert.deepEqual(sample.columnLabels, ["x", "y"]);
});

test("constant matrix sampling holds the last value at and after its sample", () => {
  const topic = matrixTopic();
  assert.equal(matrixSampleAt(topic, 0).index, 0);
  assert.equal(matrixSampleAt(topic, 5).index, 0);
  assert.equal(matrixSampleAt(topic, 500).index, 1);
  assert.equal(matrixSampleAt(topic, -1).index, 0);
});

test("matrix readouts preserve two dimensions instead of flattening to scalar text", () => {
  const topic = matrixTopic();
  assert.equal(matrixInline(topic.series.v[0]), "[[0.32, 0.01], [0.01, 0.28]]");
  const value = topicValueAt(topic, 0, "vehicle|aero/Cd");
  assert.match(value, /^2×2 \[\[0\.32, 0\.01\], \[0\.01, 0\.28\]\]/);
  const lines = topicValueLines(topic, 0, "vehicle|aero/Cd");
  assert.equal(lines[0].value, "2×2");
  assert.equal(lines[1].name, "x");
  assert.equal(lines[1].value, "0.32, 0.01");
  assert.equal(lines[2].name, "y");
});

test("matrix inspector renders a labeled table, not flattened scalar text", () => {
  const html = matrixTableHtml(matrixTopic(), 0, "vehicle|aero/Cd");
  assert.match(html, /<table class="matrix-table"/);
  assert.match(html, /<th>x<\/th><th>y<\/th>/);
  assert.match(html, /<td>0.32<\/td><td>0.01<\/td>/);
  assert.match(html, /2 × 2 · row-major Float64MultiArray/);
});

test("missing and malformed matrix samples fail soft", () => {
  const topic = matrixTopic();
  topic.series = { t: [], v: [] };
  assert.equal(matrixSampleAt(topic, 0), null);
  assert.equal(topicValueAt(topic, 0, "vehicle|aero/Cd"), "—");
});
