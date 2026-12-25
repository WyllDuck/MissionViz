// View tabs: each tab = { name, color, panes: [...] }. `state.panes` is always the
// ACTIVE tab's panes array (modules keep reading `state.panes`, so switching tabs is
// just re-pointing it). Tabs persist in localStorage (mviz-tabs); the File menu can
// export the view configuration as YAML (each tab = one entry under `tabs:`).
import { state, curTab, nextPaneId, findTopic, PALETTE, showHint } from "./state.js";
import { renderViewports } from "./panes.js";
import { setInspector } from "./settings.js";
import { toYaml, fromYaml } from "./yaml.js"; // pure serializer/parser, node-tested
import { renderConsole, consoleErrorCount, consoleLog } from "./console.js";

const LS_KEY = "mviz-tabs";

// ---------------- permanent Console tab (rightmost) ----------------
// The Console tab is always present, always last, and never closable/renamable.
// It is kept OUT of localStorage/YAML persistence and re-appended on load.
export function consoleTabIndex() {
  return state.tabs.findIndex((t) => t.console);
}
export function ensureConsoleTab() {
  if (consoleTabIndex() < 0) {
    state.tabs.push({ name: "Console", color: "#8a919c", console: true, panes: [], compactPeriods: [] });
  }
  return consoleTabIndex();
}
// Insert a new tab BEFORE the permanent console tab (console stays rightmost).
export function insertTab(tab) {
  const ci = consoleTabIndex();
  if (ci < 0) state.tabs.push(tab);
  else state.tabs.splice(ci, 0, tab);
  return state.tabs.indexOf(tab);
}
function syncConsoleClass() {
  const tab = state.tabs[state.activeTab];
  document.getElementById("app")?.classList.toggle("console-active", !!tab?.console);
}

// ---------------- pane (de)serialization ----------------
const PANE_FIELDS = ["type", "series", "axes", "xy", "mode", "floating", "fpos", "opts", "camMode", "camAttach", "camLookAt", "camRot", "showPoints", "selMode", "limits", "limits3", "colorBy", "rawTopic", "evLabelOff", "evSel", "evBars"];

function paneToConfig(p) {
  const c = {};
  for (const f of PANE_FIELDS) {
    if (p[f] === undefined || p[f] === null) continue;
    c[f] = f === "rawTopic" ? { partId: p[f].partId, topicName: p[f].topicName } : p[f];
  }
  return c;
}
function hydratePane(cfg) {
  const p = { id: nextPaneId(), ...cfg };
  // drop references to topics that no longer exist in the recording
  if (p.series) p.series = p.series.filter((s) => findTopic(s.partId, s.topicName));
  if (p.axes) p.axes = p.axes.filter((a) => findTopic(a.partId, a.topicName));
  if (p.colorBy?.topic) {
    const i = p.colorBy.topic.indexOf("|");
    if (!findTopic(p.colorBy.topic.slice(0, i), p.colorBy.topic.slice(i + 1))) p.colorBy = null;
  }
  if (p.mode === "xy" && p.xy && (!findTopic(p.xy.x.partId, p.xy.x.topicName) || !findTopic(p.xy.y.partId, p.xy.y.topicName))) {
    p.mode = null;
    p.xy = null;
  }
  if (p.type === "raw") {
    const ref = p.rawTopic;
    const exists = ref && findTopic(ref.partId, ref.topicName);
    // Persist only the topic identity, never fetched text/runtime caches.
    p.rawTopic = exists ? { partId: String(ref.partId), topicName: String(ref.topicName) } : null;
    delete p.rawText;
    delete p.rawMeta;
  }
  return p;
}

function hydrateCompactPeriods(raw) {
  if (!Array.isArray(raw)) return [];
  const dur = state.rec?.duration_s ?? Infinity;
  const seen = new Set();
  const out = [];
  raw.forEach((p, i) => {
    if (!p || typeof p !== "object") return;
    let t0 = Number(p.t0), t1 = Number(p.t1);
    if (!Number.isFinite(t0) || !Number.isFinite(t1)) return;
    t0 = Math.max(0, Math.min(dur, t0));
    t1 = Math.max(0, Math.min(dur, t1));
    if (!(t1 > t0)) return;
    let id = String(p.id || `period-${i + 1}`);
    if (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    const width = Number(p.width ?? p.widthPx ?? 40);
    const collapsed = p.collapsed ?? p.compact ?? true;
    out.push({
      id,
      name: String(p.name || ""),
      t0, t1,
      width: Number.isFinite(width) ? Math.max(8, Math.min(200, width)) : 40,
      collapsed: collapsed !== false,
    });
  });
  return out;
}

function tabToConfig(t) {
  return {
    name: t.name,
    color: t.color,
    panes: t.panes.map(paneToConfig),
    compactPeriods: hydrateCompactPeriods(t.compactPeriods),
  };
}
function hydrateTab(t, i) {
  return {
    name: t.name || `Tab ${i + 1}`,
    color: t.color || PALETTE[i % PALETTE.length],
    panes: (t.panes || []).map(hydratePane).filter((p) => p.type !== "raw" || p.rawTopic),
    compactPeriods: hydrateCompactPeriods(t.compactPeriods),
  };
}
function refreshTimeline() {
  // Lazy import avoids the tabs ↔ settings ↔ timebar evaluation cycle.
  return import("./timebar.js").then((m) => {
    // The active tab owns its compact-period map: drop any map cached from
    // another tab's records before re-rendering (stale compact geometry made
    // the playhead and lifetime lines jump or disappear after a tab switch).
    m.invalidateTimelineMap();
    m.renderTimelineRows();
    m.renderTimeSel();
  });
}

export function saveTabs() {
  const data = state.tabs.filter((t) => !t.console).map(tabToConfig);
  localStorage.setItem(LS_KEY, JSON.stringify(data));
}

export function loadTabs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (!Array.isArray(raw) || !raw.length) return null;
    return raw.map(hydrateTab);
  } catch {
    return null;
  }
}

// ---------------- tab bar UI ----------------
export function renderTabbar() {
  const bar = document.getElementById("tabbar");
  if (!bar) return;
  bar.innerHTML = "";
  const closable = state.tabs.filter((t) => !t.console).length;
  state.tabs.forEach((t, i) => {
    if (t.console) return; // rendered after the + button, rightmost
    const b = document.createElement("button");
    b.className = "tab" + (i === state.activeTab ? " active" : "");
    b.title = `view tab — name/color editable in the Settings panel`;
    b.innerHTML = `<span class="tab-dot" style="background:${t.color}"></span><span class="tab-name"></span>` +
      (closable > 1 ? `<span class="tab-x" data-x="${i}" title="close tab">✕</span>` : "");
    b.querySelector(".tab-name").textContent = t.name;
    b.addEventListener("click", (e) => {
      if (e.target.closest(".tab-x")) return;
      switchTab(i);
    });
    const x = b.querySelector(".tab-x");
    if (x) x.addEventListener("click", (e) => { e.stopPropagation(); closeTab(i); });
    bar.appendChild(b);
  });
  const add = document.createElement("button");
  add.id = "tab-add";
  add.title = "New empty view tab (no 3D view by default — add one via View menu)";
  add.textContent = "+";
  add.addEventListener("click", () => addTab());
  bar.appendChild(add);
  // permanent Console tab, rightmost, with a parse-error count badge
  const ci = consoleTabIndex();
  if (ci >= 0) {
    const t = state.tabs[ci];
    const n = consoleErrorCount();
    const b = document.createElement("button");
    b.className = "tab console-tab" + (ci === state.activeTab ? " active" : "") + (n > 0 ? " has-errors" : "");
    b.title = n > 0
      ? `Console — ${n} bag parse error${n === 1 ? "" : "s"} (permanent tab)`
      : "Console — bag parse report, no errors (permanent tab)";
    b.innerHTML = `<span class="tab-dot" style="background:${t.color}"></span><span class="tab-name"></span>` +
      (n > 0 ? `<span class="tab-badge">${n}</span>` : "");
    b.querySelector(".tab-name").textContent = t.name;
    b.addEventListener("click", () => switchTab(ci));
    bar.appendChild(b);
  }
  // Lateral scrolling: the bar hides its scrollbar, so translate the wheel
  // into horizontal scrolling to reach off-screen tabs (wired once — the
  // bar element itself persists across renders).
  if (!bar.dataset.wheelWired) {
    bar.dataset.wheelWired = "1";
    bar.addEventListener("wheel", (e) => {
      if (bar.scrollWidth <= bar.clientWidth) return; // no overflow: leave the wheel alone
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      bar.scrollLeft += d;
      e.preventDefault();
    }, { passive: false });
  }
  // keep the active tab visible when switching to an off-screen tab
  const act = bar.querySelector(".tab.active");
  if (act && bar.clientWidth) {
    const br = bar.getBoundingClientRect(), ar = act.getBoundingClientRect();
    if (ar.left < br.left) bar.scrollLeft -= br.left - ar.left + 4;
    else if (ar.right > br.right) bar.scrollLeft += ar.right - br.right + 4;
  }
}

export function addTab() {
  const n = state.tabs.filter((t) => !t.console).length + 1;
  const tab = { name: `Tab ${n}`, color: PALETTE[state.tabs.length % PALETTE.length], panes: [] }; // empty: no 3D view by default
  const idx = insertTab(tab);
  switchTab(idx);
  showHint(`new empty tab "Tab ${n}" — use View ▸ Split to add a 3D view, or drag topics onto the empty area`);
}

export function switchTab(i) {
  if (i < 0 || i >= state.tabs.length) return;
  state.activeTab = i;
  const tab = state.tabs[i];
  state.panes = tab.panes; // re-point; modules read state.panes dynamically
  syncConsoleClass();
  saveTabs();
  renderTabbar();
  renderViewports();
  if (tab.console) renderConsole();
  refreshTimeline(); // active tab owns its compact-period map
  setInspector({ kind: "tab" }); // selecting a tab shows the tab settings in the panel
}

export function closeTab(i) {
  if (state.tabs[i]?.console) return; // the Console tab is permanent
  if (state.tabs.filter((t) => !t.console).length <= 1) return;
  state.tabs.splice(i, 1);
  if (state.activeTab >= state.tabs.length) state.activeTab = state.tabs.length - 1;
  else if (state.activeTab > i) state.activeTab -= 1;
  state.panes = state.tabs[state.activeTab].panes;
  syncConsoleClass();
  saveTabs();
  renderTabbar();
  renderViewports();
  refreshTimeline();
  setInspector({ kind: "tab" });
}

// settings UI owned by the tabs (rendered into #props when the tab target is selected):
// name + color of the active view tab
export function renderTabProps(el) {
  const t = curTab();
  if (t.console) {
    const n = consoleErrorCount();
    el.innerHTML =
      `<div class="prop-head">Console</div>` +
      `<div class="prop-row"><span class="k">parse errors</span><span class="v">${n}</span></div>` +
      `<div class="prop-row"><span class="k">recording</span><span class="v">${state.rec?.name || "—"}</span></div>` +
      `<div class="hint">Permanent tab (rightmost): plain-text report of user errors found in the rosbag while building the object model. Errors are reported and the offending information is ignored — never corrected. Reload (⟳) after fixing the bag.</div>`;
    return;
  }
  el.innerHTML =
    `<div class="prop-head">View tab — ${t.name}</div>` +
    `<div class="prop-row"><span class="k">name</span><input type="text" id="tab-name" class="prop-input" value="${t.name}" title="name of the active view tab"></div>` +
    `<div class="prop-row"><span class="k">color</span><input type="color" id="tab-color" value="${t.color}" title="color of the active view tab"></div>` +
    `<div class="hint">Tabs hold their own panes; the layout is saved automatically and exported via File ▸ Save view config (.yaml).</div>`;
  el.querySelector("#tab-name").addEventListener("change", (e) => {
    curTab().name = e.target.value.trim() || curTab().name;
    saveTabs();
    renderTabbar();
    setInspector({ kind: "tab" });
  });
  el.querySelector("#tab-color").addEventListener("change", (e) => {
    curTab().color = e.target.value;
    saveTabs();
    renderTabbar();
  });
}

// ---------------- YAML view-config export ----------------
// (the serializer itself lives in pure module yaml.js and is node-tested)

function downloadFile(name, blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// File menu: save the view configuration of the current tab, or of all tabs
// (each tab becomes one entry under `tabs:` in a single YAML file).
export function saveViewConfig(all) {
  const tabs = (all ? state.tabs : [curTab()]).filter((t) => !t.console);
  if (!tabs.length) {
    showHint("the Console tab has no view configuration to save");
    return;
  }
  const doc = {
    app: "missionviz",
    config_version: 2,
    saved: new Date().toISOString(),
    tabs: tabs.map(tabToConfig),
  };
  const yaml = toYaml(doc) + "\n";
  const base = (all ? "missionviz-view" : (curTab().name || "tab").replace(/[^\w-]+/g, "_")) || "tab";
  downloadFile(`${base}.yaml`, new Blob([yaml], { type: "text/yaml" }));
  showHint(`saved view config (${tabs.length} tab${tabs.length > 1 ? "s" : ""}) → ${base}.yaml`);
  consoleLog("ok", `Saved view config → ${base}.yaml (${tabs.length} tab${tabs.length > 1 ? "s" : ""})`);
}

// File > Open view config: JSON or the MissionViz YAML subset emitted by
// saveViewConfig(). Hydrating through the same tabToConfig/hydrateTab path as
// localStorage makes compact periods portable to a fresh browser/profile.
export async function loadViewConfig(text, filename = "view-config.yaml") {
  let doc;
  try {
    doc = /^\s*[\[{]/.test(text) ? JSON.parse(text) : fromYaml(text);
  } catch (err) {
    throw new Error(`${filename}: invalid view config (${err.message})`);
  }
  if (doc?.app !== "missionviz" || !Array.isArray(doc.tabs) || !doc.tabs.length)
    throw new Error(`${filename}: expected a MissionViz document with a non-empty tabs list`);
  if (Number(doc.config_version || 1) > 2)
    throw new Error(`${filename}: unsupported config_version ${doc.config_version}`);
  state.tabs = doc.tabs.map(hydrateTab);
  ensureConsoleTab();
  state.activeTab = 0;
  state.panes = state.tabs[0].panes;
  syncConsoleClass();
  saveTabs();
  renderTabbar();
  renderViewports();
  await refreshTimeline();
  setInspector({ kind: "tab" });
  showHint(`loaded view config “${filename}” (${state.tabs.length} tab${state.tabs.length === 1 ? "" : "s"})`);
  consoleLog("ok", `Loaded view config "${filename}" (${state.tabs.length} tab${state.tabs.length === 1 ? "" : "s"})`);
  return state.tabs;
}

export function wireViewConfigInput() {
  const input = document.getElementById("view-config-input");
  if (!input) return;
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      await loadViewConfig(await file.text(), file.name);
    } catch (err) {
      console.error(err);
      showHint(err.message || "Could not load view config");
      consoleLog("error", `View config "${file.name}" failed: ${err.message || err}`);
    } finally {
      input.value = "";
    }
  });
}

export { toYaml, downloadFile };
