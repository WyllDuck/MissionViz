// general.js — the GENERAL configuration UI (shown when the inspector target is
// "general", selected through Settings → General settings). settings.js only
// dispatches here; this module owns the general settings.
import { state, topicKey, topicColor, topicDtype, topicValueAt, typeIcon, globePanes, topicLabel } from './state.js';
import { renderHudTopics } from './clock.js';
import { renderTimelineRows } from './timebar.js';
import { applyTheme } from './theme.js';
import { setBaseMap, setTerrain, setGraticule, setBuildings, frameAllTracks } from './plotting_tools/mapview/view3d.js';
import { setShowTF } from './selection.js';

export function buildSidePanel(rec) {
  const nTopics = rec.parts.reduce((a, p) => a + p.topics.length, 0);
  const nErrors = (rec.parse_errors || []).length;
  document.getElementById("rec-meta").innerHTML =
    `<div><span class="k">name</span> ${rec.name}</div>` +
    `<div><span class="k">schema</span> ${rec.schema_version || "?"}</div>` +
    `<div><span class="k">duration</span> T+ ${rec.duration_s} s</div>` +
    `<div><span class="k">objects</span> ${rec.parts.length} · <span class="k">topics</span> ${nTopics} · <span class="k">events</span> ${rec.events.length}` +
    (nErrors ? ` · <span class="k">parse errors</span> <span style="color:#d97706;font-weight:700">${nErrors}</span> (Console tab)` : "") +
    `</div>`;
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
      `<span class="pin-name" title="${key}">${partId} · ${topicLabel(topic)}</span>` +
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
  const preference = state.themePref || state.theme;
  document.querySelectorAll("#pills-theme button").forEach((b) => b.classList.toggle("active", b.dataset.v === preference));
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
        `<span class="ht-pick-name" title="${key}">${part.id} · ${topicLabel(topic)}</span>`;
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

// wiring of the general settings sections and the shared bottom-bar density pills
export function wireGeneral() {
  // Native controls must keep their default mouse behavior. In particular,
  // preventDefault() here prevents select dropdowns from opening and inputs
  // from receiving focus in the inspector.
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
  const chkTF = document.getElementById("chk-tf-tree");
  if (chkTF) {
    chkTF.checked = state.showTF;
    chkTF.addEventListener("change", () => setShowTF(chkTF.checked));
  }
  const tfAxis = document.getElementById("tf-axis-length");
  if (tfAxis) {
    tfAxis.value = state.tfAxisLength;
    tfAxis.addEventListener("change", () => {
      state.tfAxisLength = Math.max(0.1, parseFloat(tfAxis.value) || 100);
      tfAxis.value = state.tfAxisLength;
      localStorage.setItem("mviz-tf-axis", String(state.tfAxisLength));
      globePanes().forEach((p) => p.updateTFTree?.());
    });
  }
  const tfLink = document.getElementById("tf-link-width");
  if (tfLink) {
    tfLink.value = state.tfLinkWidth;
    tfLink.addEventListener("change", () => {
      state.tfLinkWidth = Math.max(1, parseFloat(tfLink.value) || 4);
      tfLink.value = state.tfLinkWidth;
      localStorage.setItem("mviz-tf-link-width", String(state.tfLinkWidth));
      globePanes().forEach((p) => p.updateTFTree?.());
    });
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
    `<div class="hint">Display, map, HUD and recording sections are above; timeline density is in the bottom bar.
     Select a view tab, the TIME row, a part/topic row, or a plot pane to edit
     that target here — use Settings → General settings to come back.</div>`;
}
