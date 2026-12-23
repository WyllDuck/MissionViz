// View tabs: each tab = { name, color, panes: [...] }. `state.panes` is always the
// ACTIVE tab's panes array (modules keep reading `state.panes`, so switching tabs is
// just re-pointing it). Tabs persist in localStorage (mviz-tabs); the File menu can
// export the view configuration as YAML (each tab = one entry under `tabs:`).
import { state, curTab, nextPaneId, findTopic, PALETTE, showHint } from "./state.js";
import { renderViewports } from "./panes.js";
import { setInspector } from "./settings.js";
import { toYaml } from "./yaml.js"; // pure serializer, node-tested (tests/frontend_units.test.mjs)

const LS_KEY = "mviz-tabs";

// ---------------- pane (de)serialization ----------------
const PANE_FIELDS = ["type", "series", "axes", "xy", "mode", "floating", "fpos", "opts", "camMode", "camAttach", "camLookAt", "camRot", "showPoints", "selMode", "showEvents", "limits", "limits3", "colorBy"];

function paneToConfig(p) {
  const c = {};
  for (const f of PANE_FIELDS) if (p[f] !== undefined && p[f] !== null) c[f] = p[f];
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
  return p;
}

export function saveTabs() {
  const data = state.tabs.map((t) => ({ name: t.name, color: t.color, panes: t.panes.map(paneToConfig) }));
  localStorage.setItem(LS_KEY, JSON.stringify(data));
}

export function loadTabs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (!Array.isArray(raw) || !raw.length) return null;
    return raw.map((t, i) => ({
      name: t.name || `Tab ${i + 1}`,
      color: t.color || PALETTE[i % PALETTE.length],
      panes: (t.panes || []).map(hydratePane),
    }));
  } catch {
    return null;
  }
}

// ---------------- tab bar UI ----------------
export function renderTabbar() {
  const bar = document.getElementById("tabbar");
  if (!bar) return;
  bar.innerHTML = "";
  state.tabs.forEach((t, i) => {
    const b = document.createElement("button");
    b.className = "tab" + (i === state.activeTab ? " active" : "");
    b.title = `view tab — name/color editable in the Settings panel`;
    b.innerHTML = `<span class="tab-dot" style="background:${t.color}"></span><span class="tab-name"></span>` +
      (state.tabs.length > 1 ? `<span class="tab-x" data-x="${i}" title="close tab">✕</span>` : "");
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
}

export function addTab() {
  const n = state.tabs.length + 1;
  state.tabs.push({ name: `Tab ${n}`, color: PALETTE[state.tabs.length % PALETTE.length], panes: [] }); // empty: no 3D view by default
  switchTab(state.tabs.length - 1);
  showHint(`new empty tab "Tab ${n}" — use View ▸ Split to add a 3D view, or drag topics onto the empty area`);
}

export function switchTab(i) {
  if (i < 0 || i >= state.tabs.length) return;
  state.activeTab = i;
  state.panes = state.tabs[i].panes; // re-point; modules read state.panes dynamically
  saveTabs();
  renderTabbar();
  renderViewports();
  setInspector({ kind: "tab" }); // selecting a tab shows the tab settings in the panel
}

export function closeTab(i) {
  if (state.tabs.length <= 1) return;
  state.tabs.splice(i, 1);
  if (state.activeTab >= state.tabs.length) state.activeTab = state.tabs.length - 1;
  state.panes = state.tabs[state.activeTab].panes;
  saveTabs();
  renderTabbar();
  renderViewports();
  setInspector({ kind: "tab" });
}

// settings UI owned by the tabs (rendered into #props when the tab target is selected):
// name + color of the active view tab
export function renderTabProps(el) {
  const t = curTab();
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
  const tabs = all ? state.tabs : [curTab()];
  const doc = {
    app: "missionviz",
    config_version: 1,
    saved: new Date().toISOString(),
    tabs: tabs.map((t) => ({ name: t.name, color: t.color, panes: t.panes.map(paneToConfig) })),
  };
  const yaml = toYaml(doc) + "\n";
  const base = (all ? "missionviz-view" : (curTab().name || "tab").replace(/[^\w-]+/g, "_")) || "tab";
  downloadFile(`${base}.yaml`, new Blob([yaml], { type: "text/yaml" }));
  showHint(`saved view config (${tabs.length} tab${tabs.length > 1 ? "s" : ""}) → ${base}.yaml`);
}

export { toYaml, downloadFile };
