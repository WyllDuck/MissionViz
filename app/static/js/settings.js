import { state, findPart, findTopic, topicKey, partColor, topicColor, topicUnitsStr, topicValueAt, globePanes, topicDtype, typeIcon } from './state.js';
import { renderHudTopics } from './clock.js';
import { renderTimelineRows } from './timebar.js';
import { rebuildPlotData } from './plot2d.js';
import { plotTitle, renderViewports } from './panes.js';
import { AXIS3 } from './plot3d.js';
import { setPartVisible, setTrace } from './selection.js';
import { applyTheme } from './theme.js';
import { setBaseMap, setTerrain, setGraticule, setBuildings, frameAllTracks } from './view3d.js';
function buildSidePanel(rec) {
  const nTopics = rec.parts.reduce((a, p) => a + p.topics.length, 0);
  document.getElementById("rec-meta").innerHTML =
    `<div><span class="k">name</span> ${rec.name}</div>` +
    `<div><span class="k">duration</span> T+ ${rec.duration_s} s</div>` +
    `<div><span class="k">parts</span> ${rec.parts.length} · <span class="k">topics</span> ${nTopics} · <span class="k">events</span> ${rec.events.length}</div>`;
}

function togglePin(key) {
  state.pinned.has(key) ? state.pinned.delete(key) : state.pinned.add(key);
  localStorage.setItem("mviz-pins", JSON.stringify([...state.pinned]));
  renderPinned();
}

function renderPinned() {
  const ul = document.getElementById("pinned-list");
  ul.innerHTML = "";
  state.pinRows = [];
  for (const key of state.pinned) {
    const [partId, name] = key.split("|");
    const topic = findTopic(partId, name);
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

function updatePinnedValues(t) {
  for (const r of state.pinRows || []) {
    const topic = findTopic(r.partId, r.topicName);
    if (topic) r.valEl.textContent = topicValueAt(topic, t, r.key);
  }
}

// ---------------- properties panel (editable) ----------------
function propRow(k, v) {
  return `<div class="prop-row"><span class="k">${k}</span><span class="v" title="${v}">${v}</span></div>`;
}

function renderProperties() {
  const el = document.getElementById("props");
  // a selected plot/3D pane shows its own settings in the inspector
  if (state.selPane && (state.selPane.type === "plot" || state.selPane.type === "plot3d")) {
    renderPaneProps(el, state.selPane);
    return;
  }
  const sel = state.selected;
  if (!sel) {
    el.innerHTML = '<div class="hint">Select a part or topic row in the timeline — or click a plot pane\'s header — to view and edit its properties.</div>';
    return;
  }
  if (sel.kind === "part") {
    const part = findPart(sel.partId);
    el.innerHTML =
      `<div class="prop-head">${part.id}</div>` +
      propRow("label", part.label) +
      propRow("parent", part.parent ?? "—") +
      propRow("born / died", `T+${part.born}s / ${part.died == null ? "—" : "T+" + part.died + "s"}`) +
      propRow("topics", part.topics.length) +
      propRow("model", part.model ? `cyl L=${part.model.body_length}m r=${part.model.body_radius}m + cone ${part.model.nose_length}m` : "—") +
      `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${partColor(sel.partId)}"></div>` +
      `<div class="prop-row"><span class="k">visible</span><input type="checkbox" id="prop-vis" ${(state.partVis[sel.partId] ?? true) ? "checked" : ""}></div>` +
      `<div class="prop-row"><span class="k">trace</span><input type="checkbox" id="prop-trace" ${(state.trace[sel.partId] ?? true) ? "checked" : ""} title="show this part's trajectory on the globe"></div>`;
    el.querySelector("#prop-color").addEventListener("change", (e) => saveOverride(sel.partId, { color: e.target.value }));
    el.querySelector("#prop-vis").addEventListener("change", (e) => setPartVisible(sel.partId, e.target.checked));
    el.querySelector("#prop-trace").addEventListener("change", (e) => setTrace(sel.partId, e.target.checked));
  } else {
    const key = topicKey(sel.partId, sel.topicName);
    const topic = findTopic(sel.partId, sel.topicName);
    const s = topic.series;
    const vals = s.v || s.alt;
    const dtype =
      topic.type === "position_lla"
        ? "float ×3 (lat,lon,alt)"
        : topic.type === "quaternion"
        ? "float ×4 (w,x,y,z)"
        : vals.every((v) => Number.isInteger(v))
        ? "int"
        : "float";
    el.innerHTML =
      `<div class="prop-head">${key}</div>` +
      propRow("type", topic.type) +
      propRow("dtype", dtype) +
      propRow("points", s.t.length) +
      propRow("first / last", `T+${s.t[0]}s / T+${s.t[s.t.length - 1]}s`) +
      propRow("lifetime", `[T+${topic.t_start}s, T+${topic.t_end}s]`) +
      propRow("value @ cursor", topicValueAt(topic, state.currentT, key)) +
      `<div class="prop-row"><span class="k">color</span><input type="color" id="prop-color" value="${topicColor(sel.partId, sel.topicName)}"></div>` +
      `<div class="prop-row"><span class="k">units</span><input type="text" id="prop-units" class="prop-input" value="${topicUnitsStr(topic, key)}"></div>` +
      `<div class="prop-row"><span class="k">pinned</span><input type="checkbox" id="prop-pin" ${state.pinned.has(key) ? "checked" : ""}></div>`;
    el.querySelector("#prop-color").addEventListener("change", (e) => saveOverride(key, { color: e.target.value }));
    el.querySelector("#prop-units").addEventListener("change", (e) => saveOverride(key, { units: e.target.value }));
    el.querySelector("#prop-pin").addEventListener("change", (e) => {
      e.target.checked ? state.pinned.add(key) : state.pinned.delete(key);
      localStorage.setItem("mviz-pins", JSON.stringify([...state.pinned]));
      renderPinned();
    });
  }
}

// inspector for a selected plot / 3D-plot pane: edit curves, axes, points
function renderPaneProps(el, p) {
  if (p.type === "plot3d") {
    el.innerHTML =
      `<div class="prop-head">3D plot — axes in drop order</div>` +
      (p.axes || [])
        .map(
          (a, i) =>
            `<div class="prop-row"><span class="k" style="color:${AXIS3[i]};width:auto;flex:0 0 auto">axis ${i + 1}</span>` +
            `<span class="v" title="${a.partId}/${a.topicName}">${a.partId}/${a.topicName}</span>` +
            `<button class="mini" data-rm="${i}" title="remove this axis">✕</button></div>`
        )
        .join("") +
      `<div class="hint">Drop numeric topics onto the 3D pane to add axes (max 3, order = green/blue/red). Dropping a 3rd numeric topic on a 2D plot converts it to a 3D plot by default. Drag to rotate, wheel zooms, right-click the view to remove an axis.</div>`;
    el.querySelectorAll("[data-rm]").forEach((b) =>
      b.addEventListener("click", () => {
        p.axes.splice(+b.dataset.rm, 1);
        renderViewports();
      })
    );
    return;
  }
  const rows = (p.series || [])
    .map((s, i) => {
      const key = topicKey(s.partId, s.topicName);
      return (
        `<div class="prop-row"><span class="k">curve ${i + 1}</span>` +
        `<input type="color" data-c="${i}" value="${topicColor(s.partId, s.topicName)}" title="curve color">` +
        `<select data-a="${i}" title="y-axis"><option value="y" ${!s.axis || s.axis === "y" ? "selected" : ""}>left y</option><option value="y1" ${s.axis === "y1" ? "selected" : ""}>right y2</option></select>` +
        `<button class="mini" data-rm="${i}" title="remove this curve">✕</button></div>` +
        `<div class="prop-row"><span class="k"></span><span class="v" title="${key}">${s.partId}/${s.topicName}${s.comp ? ":" + s.comp : ""}</span></div>`
      );
    })
    .join("");
  el.innerHTML =
    `<div class="prop-head">${plotTitle(p) || "plot pane"}</div>` +
    rows +
    `<div class="prop-row"><span class="k">points</span><input type="checkbox" id="pp-points" ${p.showPoints === false ? "" : "checked"} title="show data points on the curves"></div>` +
    `<div class="hint">Right-click a curve in the plot to remove it or move it to the other axis. Click a part/topic row in the timeline to inspect it instead.</div>`;
  el.querySelectorAll('input[type="color"]').forEach((inp) =>
    inp.addEventListener("change", () => {
      const s = p.series[+inp.dataset.c];
      if (s) saveOverride(topicKey(s.partId, s.topicName), { color: inp.target.value });
    })
  );
  el.querySelectorAll("select[data-a]").forEach((sel) =>
    sel.addEventListener("change", () => {
      const s = p.series[+sel.dataset.a];
      if (s) {
        s.axis = sel.value;
        renderViewports();
      }
    })
  );
  el.querySelectorAll("[data-rm]").forEach((b) =>
    b.addEventListener("click", () => {
      p.series.splice(+b.dataset.rm, 1);
      renderViewports();
    })
  );
  const pp = el.querySelector("#pp-points");
  if (pp)
    pp.addEventListener("change", () => {
      p.showPoints = pp.checked;
      renderViewports();
    });
}

function saveOverride(key, patch) {
  state.overrides[key] = { ...(state.overrides[key] || {}), ...patch };
  localStorage.setItem("mviz-props", JSON.stringify(state.overrides));
  applyOverrides();
}

function applyOverrides() {
  renderTimelineRows();
  renderPinned();
  renderProperties();
  for (const p of state.panes) {
    if (p.type === "plot" && p.chart) rebuildPlotData(p);
    if (p.type === "plot3d" && p._draw3d) p._draw3d();
    for (const id in p.byPart || {}) {
      const c = Cesium.Color.fromCssColorString(partColor(id));
      for (const en of p.byPart[id]) {
        if (en.cylinder) en.cylinder.material = new Cesium.ColorMaterialProperty(c);
        if (en.cone) en.cone.material = new Cesium.ColorMaterialProperty(c);
        if (en.box && (findPart(id)?.model?.kind === "boat" || findPart(id)?.model?.kind === "building")) en.box.material = new Cesium.ColorMaterialProperty(c);
        if (en.point) en.point.color = c;
        if (en.polyline && !en._isTF && !en._isHit) en.polyline.material = c;
      }
    }
  }
}

function refreshThemePills() {
  document.querySelectorAll("#pills-theme button").forEach((b) => b.classList.toggle("active", b.dataset.v === state.theme));
}
function refreshMapPills() {
  document.querySelectorAll("#pills-map button").forEach((b) => b.classList.toggle("active", b.dataset.v === state.baseMap));
}
function refreshDensityPills() {
  document.querySelectorAll("#pills-density button").forEach((b) => b.classList.toggle("active", +b.dataset.v === state.density));
}
function toggleSidebar(on) {
  state.showSidebar = on;
  localStorage.setItem("mviz-sidebar", on ? "1" : "0");
  document.getElementById("app").classList.toggle("hide-sidebar", !on);
}
// topic picker for the HUD overlay (top-left box of the 3D view)
function renderHudTopicList() {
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

function wireSidebar() {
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

export { buildSidePanel, togglePin, renderPinned, updatePinnedValues, propRow, renderProperties, renderPaneProps, saveOverride, applyOverrides, refreshThemePills, refreshMapPills, refreshDensityPills, toggleSidebar, wireSidebar, renderHudTopicList };
