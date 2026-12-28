// console.js — the permanent Console tab (rightmost view tab). It works as a
// terminal for the app's data operations: every bag lifecycle event (startup
// load, ⟳ reload, auto-reload when the .bag changes on disk, upload) and every
// failure is appended to a timestamped operation log, and the bag parse report
// (catalog.parse_errors, produced by app/bagstore.py) stays below it.
// Errors are REPORTED here and the offending information is IGNORED —
// MissionViz never corrects bag data.
//
// The log persists in sessionStorage (key mviz-console-log) so it survives the
// page reload that follows a bag upload; it is capped at LOG_MAX entries.
// Producers call consoleLog(kind, text) — this module imports nothing but
// state.js, so there is no import cycle with the operation sites.
import { state } from "./state.js";

const LOG_KEY = "mviz-console-log";
const LOG_MAX = 200;
let logCache = null;

function loadLog() {
  if (logCache) return logCache;
  try {
    const raw = JSON.parse(sessionStorage.getItem(LOG_KEY) || "[]");
    logCache = Array.isArray(raw) ? raw.filter((e) => e && typeof e.text === "string") : [];
  } catch {
    logCache = [];
  }
  return logCache;
}

function saveLog() {
  try {
    sessionStorage.setItem(LOG_KEY, JSON.stringify(loadLog().slice(-LOG_MAX)));
  } catch { /* storage unavailable — the in-memory log still works */ }
}

// Append one timestamped entry. kind: "info" | "ok" | "warn" | "error".
// Live-updates the panel when the Console tab is the active view (the
// console-active class is toggled by tabs.js on every tab switch).
export function consoleLog(kind, text) {
  const log = loadLog();
  log.push({ t: Date.now(), kind: kind || "info", text: String(text) });
  if (log.length > LOG_MAX) logCache = log.slice(-LOG_MAX);
  saveLog();
  if (document.getElementById("app")?.classList.contains("console-active")) renderConsole();
}

export function consoleErrorCount() {
  return ((state.rec && state.rec.parse_errors) || []).length;
}

function timeStamp(t) {
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

function secTitle(text) {
  const d = document.createElement("div");
  d.className = "console-sec";
  d.textContent = text;
  return d;
}

export function renderConsole() {
  const el = document.getElementById("console-view");
  if (!el) return;
  const rec = state.rec;
  const errors = (rec && rec.parse_errors) || [];
  const entries = loadLog();
  el.innerHTML = "";

  // ---- head: title + recording summary + clear-log button ----
  const head = document.createElement("div");
  head.className = "console-head";
  const title = document.createElement("span");
  title.className = "console-title";
  title.textContent = "Console — operation log & bag parse report";
  const sub = document.createElement("span");
  sub.className = "console-sub";
  sub.textContent = rec
    ? `${rec.name} · schema ${rec.schema_version || "?"} · ${errors.length} parse error${errors.length === 1 ? "" : "s"} · ${entries.length} log entr${entries.length === 1 ? "y" : "ies"}`
    : "no recording loaded";
  const clear = document.createElement("button");
  clear.className = "mini console-clear";
  clear.textContent = "clear log";
  clear.title = "empty the operation log (the parse report stays)";
  clear.addEventListener("click", () => {
    logCache = [];
    saveLog();
    renderConsole();
  });
  head.appendChild(title);
  head.appendChild(sub);
  head.appendChild(clear);
  el.appendChild(head);

  // ---- operation log (terminal style, newest at the bottom) ----
  el.appendChild(secTitle("Operation log"));
  const logEl = document.createElement("div");
  logEl.className = "console-log";
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "console-line";
    const msg = document.createElement("span");
    msg.className = "console-msg console-dim";
    msg.textContent = "No operations yet — recording loads, ⟳ reloads, disk-change watches, uploads, view-config loads and failures appear here.";
    empty.appendChild(msg);
    logEl.appendChild(empty);
  } else {
    for (const e of entries) {
      const line = document.createElement("div");
      line.className = "console-line";
      const time = document.createElement("span");
      time.className = "console-time";
      time.textContent = timeStamp(e.t);
      const kind = document.createElement("span");
      kind.className = "console-kind " + (e.kind || "info");
      kind.textContent = (e.kind || "info").toUpperCase();
      const msg = document.createElement("span");
      msg.className = "console-msg";
      msg.textContent = e.text;
      line.appendChild(time);
      line.appendChild(kind);
      line.appendChild(msg);
      logEl.appendChild(line);
    }
  }
  el.appendChild(logEl);
  logEl.scrollTop = logEl.scrollHeight; // terminal: stay at the newest entry

  // ---- bag parse report (unchanged content, own scroll area) ----
  el.appendChild(secTitle(`Bag parse report — ${errors.length} error${errors.length === 1 ? "" : "s"}`));
  const body = document.createElement("pre");
  body.className = "console-body";
  if (!errors.length) {
    body.textContent =
      "No parse errors — all objects, connections and topics were read cleanly.\n\n" +
      "This report lists user errors found in the rosbag while building the object model:\n" +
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
