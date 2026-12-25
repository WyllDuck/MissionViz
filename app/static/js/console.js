// console.js — the permanent Console tab (rightmost view tab). It reports, in
// plain text, the user errors found in the rosbag while the server built the
// object model (catalog.parse_errors, produced by app/bagstore.py): unknown
// parents, parent cycles, connections to undeclared topics, invalid
// state/position_kind/geometry, undeclared or reserved-namespace topics, ...
// Errors are REPORTED here and the offending information is IGNORED —
// MissionViz never corrects bag data.
import { state } from "./state.js";

export function consoleErrorCount() {
  return ((state.rec && state.rec.parse_errors) || []).length;
}

export function renderConsole() {
  const el = document.getElementById("console-view");
  if (!el) return;
  const rec = state.rec;
  const errors = (rec && rec.parse_errors) || [];
  el.innerHTML = "";
  const head = document.createElement("div");
  head.className = "console-head";
  const title = document.createElement("span");
  title.className = "console-title";
  title.textContent = "Console — bag parse report";
  const sub = document.createElement("span");
  sub.className = "console-sub";
  sub.textContent = rec
    ? `${rec.name} · schema ${rec.schema_version || "?"} · ${errors.length} error${errors.length === 1 ? "" : "s"}`
    : "no recording loaded";
  head.appendChild(title);
  head.appendChild(sub);
  el.appendChild(head);
  const body = document.createElement("pre");
  body.className = "console-body";
  if (!errors.length) {
    body.textContent =
      "No parse errors — all objects, connections and topics were read cleanly.\n\n" +
      "This console lists user errors found in the rosbag while building the object model:\n" +
      "  · object snapshots with an empty id, invalid state or position_kind\n" +
      "  · object-tree parents that do not exist, or parent cycles\n" +
      "  · /mviz/objects/<id>/topics lists naming undeclared topics or unknown objects\n" +
      "  · topics declared in /mviz/meta but missing from the bag (or vice versa)\n" +
      "  · data topics under the reserved /mviz/ namespace\n" +
      "  · unsupported geometry marker types, geometry without position\n\n" +
      "Errors are reported here in plain text and the offending information is ignored —\n" +
      "MissionViz never corrects bag data. Fix the recording and reload (⟳) to re-check.";
  } else {
    body.textContent = errors.map((e, i) => `[${i + 1}] ${e}`).join("\n");
  }
  el.appendChild(body);
}
