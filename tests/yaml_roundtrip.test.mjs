import test from "node:test";
import assert from "node:assert/strict";
import { toYaml, fromYaml } from "../app/static/js/yaml.js";

const viewConfig = {
  app: "missionviz",
  config_version: 2,
  saved: "2026-01-02T03:04:05.000Z",
  tabs: [
    {
      name: "Tab 1: ascent",
      color: "#ff9500",
      panes: [
        {
          type: "globe",
          camMode: "attach",
          camAttach: "vehicle",
          camRot: { on: true, h: 45, p: 0, r: 0 },
          opts: { labels: true, traces: false },
        },
        {
          type: "plot",
          series: [{ partId: "vehicle", topicName: "alt" }],
          colorBy: null,
          limits: { x: [0, 600], y: null },
        },
        {
          type: "raw",
          rawTopic: { partId: "vehicle", topicName: "aero/Cd" },
        },
      ],
      compactPeriods: [
        { id: "staging", name: "staging: hold", t0: 150, t1: 154, width: 40, collapsed: true },
        { id: "coast", name: "", t0: 300.5, t1: 301.25, width: 55.5, collapsed: false },
      ],
    },
    { name: "empty", color: "#00ff00", panes: [], compactPeriods: [] },
  ],
};

test("MissionViz view config survives a YAML round trip", () => {
  const yaml = toYaml(viewConfig) + "\n";
  assert.deepEqual(fromYaml(yaml), viewConfig);
});

test("nested arrays and objects round trip, including empty collections", () => {
  const doc = {
    matrix: [[1, 2], [3, 4]],
    firstNested: { child: { value: true }, list: [{ a: 1 }, { a: 2 }] },
    emptyObject: {},
    emptyArray: [],
    nothing: null,
  };
  assert.deepEqual(fromYaml(toYaml(doc)), doc);
});

test("plain, quoted, numeric, boolean, and null scalars retain their types", () => {
  const doc = fromYaml(`
string: plain text
quoted: "yes"
single: 'it''s fine'
number: -1.25e2
integer: 42
truth: true
lie: false
nothing: null
tilde: ~
colon: plain: value
`);
  assert.deepEqual(doc, {
    string: "plain text",
    quoted: "yes",
    single: "it's fine",
    number: -125,
    integer: 42,
    truth: true,
    lie: false,
    nothing: null,
    tilde: null,
    colon: "plain: value",
  });
});

test("comments and flow collections are parsed without losing quoted delimiters", () => {
  const doc = fromYaml(`
# leading comment
root: {a: 1, b: [true, null, "x,y"]} # trailing comment
emptyList: []
emptyMap: {}
hash: "#not-a-comment"
`);
  assert.deepEqual(doc, {
    root: { a: 1, b: [true, null, "x,y"] },
    emptyList: [],
    emptyMap: {},
    hash: "#not-a-comment",
  });
});

test("block lists support scalars, maps, and nested lists", () => {
  const doc = fromYaml(`
items:
  - one
  - two
  - name: third
    value: 3
  - nested:
      - a
      - b
    after: done
`);
  assert.deepEqual(doc, {
    items: ["one", "two", { name: "third", value: 3 }, { nested: ["a", "b"], after: "done" }],
  });
});

test("empty mapping values and empty documents are well-defined", () => {
  assert.deepEqual(fromYaml("a:\nb: 1\n"), { a: null, b: 1 });
  assert.equal(fromYaml(""), null);
  assert.equal(fromYaml("# only a comment\n"), null);
});

test("malformed YAML fails with a useful error instead of partial data", () => {
  const bad = [
    "a: [broken\n",
    "a: 1\n  b: 2\n",
    "a: 1\na: 2\n",
    "a: 1\n\t b: 2\n",
    "---\na: 1\n",
    "a: \"unterminated\n",
    "items:\n  - scalar\n    nested: nope\n",
    "a: {broken}\n",
  ];
  for (const source of bad) {
    assert.throws(() => fromYaml(source), /invalid YAML/, source);
  }
  assert.throws(() => fromYaml(null), /must be a string/);
});
