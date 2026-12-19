// general.js — the GENERAL configuration UI (shown when the inspector target is
// "general", i.e. after clicking the MissionViz brand icon). settings.js only
// dispatches here; this module owns the general settings.
import { state, topicKey, topicColor, topicDtype, topicValueAt, typeIcon, globePanes } from './state.js';
import { renderHudTopics } from './clock.js';
import { renderTimelineRows } from './timebar.js';
import { applyTheme } from './theme.js';
import { setBaseMap, setTerrain, setGraticule, setBuildings, frameAllTracks } from './plotting_tools/mapview/view3d.js';

export function buildSidePanel(rec) {
  const nTopics = rec.parts.reduce((a, p) => a + p.topics.length, 0);
  document.getElementById("rec-meta").innerHTML =
    `<div><span class="k">name</span> ${rec.name}</div>` +
    `<div><span class="k">duration</span> T+ ${rec.duration_s} s</div>` +
    `<div><span class="k">parts</span> ${rec.parts.length} · <span class="k">topics</span> ${nTopics} · <span class="k">events</span> ${rec.events.length}</div>`;
}

export function togglePin(key) {
  state.pinned.has(key) ? state.pinned.delete(key) : state.pinned.add(key);
  localStorage.setItem("mviz-pins", JSON.stringify([...state.pinned]));
  renderPinned();
}

export function renderPinned() {
  const ul = document.getElementById("pinned-list");
  ul.innerHTML = "";
  state.pinRows = [];
  for (const key of state.pinned) {
    const i = key.indexOf("|");
    const partId = key.slice(0, i);
    const name = key.slice(i + 1);
    const topic = state.rec.parts.find((p) => p.id === partId)?.topics.find((t) => t.name === name);
    if (!topic) continue;
    const li = document.createElement("li");
    li.className = "pin-row";
    li.innerHTML =
      `<span class="swatch" style="background:${topicColor(partId, name)}"></span>` +
      `<span class="pin-name">${partId}/${topic.name}</span>` +
      `<span class="pin-val"></span>` +
      `<button class="pin-x" title="Unpin">✕</button>`;
    li.querySelector(".pin-x").addEventListener("click", () => togglePin(key));
    ul.appendChild(li);
    state.pinRows.push({ key, valEl: li.querySelector(".pin-val"), partId, topicName: name });
  }
  updatePinnedValues(state.currentT || 0);
}

export function updatePinnedValues(t) {
  for (const r of state.pinRows || []) {
    const topic = state.rec.parts.find((p) => p.id === r.partId)?.topics.find((x) => x.name === r.topicName);
    if (topic) r.valEl.textContent = topicValueAt(topic, t, r.key);
  }
}

export function refreshThemePills() {
  document.querySelectorAll("#pills-theme button").forEach((b) => b.classList.toggle("active", b.dataset.v === state.theme));
}
export function refreshMapPills() {
  document.querySelectorAll("#pills-map button").forEach((b) => b.classList.toggle("active", b.dataset.v === state.baseMap));
}
export function refreshDensityPills() {
  document.querySelectorAll("#pills-density button").forEach((b) => b.classList.toggle("active", +b.dataset.v === state.density));
}

export function toggleSidebar(on) {
  state.showSidebar = on;
  localStorage.setItem("mviz-sidebar", on ? "1" : "0");
  document.getElementById("app").classList.toggle("hide-sidebar", !on);
}

// topic picker for the HUD overlay (top-left box of the 3D view)
export function renderHudTopicList() {
  const el = document.getElementById("hud-topic-list");
  if (!el || !state.rec) return;
  el.innerHTML = "";
  for (const part of state.rec.parts) {
    for (const topic of part.topics) {
      const key = topicKey(part.id, topic.name);
      const lab = document.createElement("label");
      lab.className = "chk hud-topic-pick";
      lab.innerHTML =
        `<input type="checkbox" ${state.hudTopics.includes(key) ? "checked" : ""}>` +
        `<span class="ticon">${typeIcon(topicDtype(topic))}</span>` +
        `<span class="ht-pick-name" title="${key}">${key}</span>`;
      lab.querySelector("input").addEventListener("change", (e) => {
        if (e.target.checked) state.hudTopics.push(key);
        else state.hudTopics = state.hudTopics.filter((k) => k !== key);
        localStorage.setItem("mviz-hud", JSON.stringify(state.hudTopics));
        renderHudTopics();
      });
      el.appendChild(lab);
    }
  }
}

// wiring of the general settings sections (Display / density / HUD / recording)
export function wireGeneral() {
  // keep the panel from auto-scrolling when a control inside gets focus
  document.getElementById("sidebar").addEventListener("mousedown", (e) => {
    if (e.target.closest("button, select, input")) e.preventDefault();
  });
  renderHudTopicList();
  document.querySelectorAll("#pills-theme button").forEach((b) =>
    b.addEventListener("click", () => applyTheme(b.dataset.v))
  );
  document.querySelectorAll("#pills-map button").forEach((b) =>
    b.addEventListener("click", () => setBaseMap(b.dataset.v))
  );
  document.querySelectorAll("#pills-density button").forEach((b) =>
    b.addEventListener("click", () => {
      state.density = parseInt(b.dataset.v, 10) || 1;
      localStorage.setItem("mviz-density", String(state.density));
      refreshDensityPills();
      renderTimelineRows();
    })
  );
  const chkT = document.getElementById("chk-terrain");
  if (chkT) {
    chkT.checked = state.terrainOn;
    chkT.addEventListener("change", () => setTerrain(chkT.checked));
  }
  const chkG = document.getElementById("chk-grat");
  if (chkG) {
    chkG.checked = state.showGraticule;
    chkG.addEventListener("change", () => setGraticule(chkG.checked));
  }
  const chkB = document.getElementById("chk-bld");
  if (chkB) {
    chkB.checked = state.buildingsOn;
    chkB.addEventListener("change", () => setBuildings(chkB.checked));
  }
  document.getElementById("btn-reset-cam").addEventListener("click", () =>
    globePanes().forEach((p) => {
      p.viewer.trackedEntity = undefined;
      frameAllTracks(p.viewer);
    })
  );
  document.getElementById("btn-side-min").addEventListener("click", () => toggleSidebar(false));
  document.getElementById("btn-side-open").addEventListener("click", () => toggleSidebar(true));
  refreshThemePills();
  refreshMapPills();
  refreshDensityPills();
}

// what the inspector area shows while the GENERAL target is selected
// (the general sections themselves are the static blocks in the sidebar)
export function renderGeneralInspector(el) {
  el.innerHTML =
    `<div class="prop-head">General</div>` +
    `<div class="hint">Display, map, density, HUD and recording sections are above.
     Select a view tab, the TIME row, a part/topic row, or a plot pane to edit
     that target here — click the MissionViz logo (top left) to come back.</div>`;
}
