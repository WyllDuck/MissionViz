import { state, partColor, sampleIndexAt } from "../../state.js";

function positionTopic(part) {
  return part.topics.find((topic) => topic.type === "position_lla" && topic.series?.t?.length);
}

export function destroyLeafletMap(pane) {
  if (pane._leafletTimer) clearInterval(pane._leafletTimer);
  pane._leafletTimer = null;
  if (pane._leafletMap) {
    try { pane._leafletMap.remove(); } catch (_) {}
  }
  pane._leafletMap = null;
  pane._leafletLayer = null;
  pane._leafletBase = null;
  pane._leafletBaseMode = null;
  pane._leafletDraw = null;
  pane.leafletMap = false;
}

export function renderLeafletMap(container, pane) {
  destroyLeafletMap(pane);
  const L = window.L;
  if (!L) throw new Error("Leaflet is unavailable");
  if (!state.rec) throw new Error("No recording loaded");
  container.replaceChildren();
  const element = document.createElement("div");
  element.className = "leaflet-map";
  container.appendChild(element);
  const map = L.map(element, {
    zoomControl: true,
    attributionControl: true,
    preferCanvas: true,
    worldCopyJump: true,
  });
  pane._leafletMap = map;
  pane.leafletMap = true;
  pane._leafletLayer = L.layerGroup().addTo(map);

  const ensureBase = () => {
    if (pane._leafletBaseMode === state.baseMap) return;
    if (pane._leafletBase) map.removeLayer(pane._leafletBase);
    pane._leafletBase = null;
    pane._leafletBaseMode = state.baseMap;
    if (state.baseMap === "osm") {
      pane._leafletBase = L.tileLayer("https://a.tile.opentopomap.org/{z}/{x}/{y}.png", {
        maxZoom: 17,
        attribution: "© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)",
      }).addTo(map);
    } else if (state.baseMap === "sat") {
      pane._leafletBase = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19,
        attribution: "Esri World Imagery",
      }).addTo(map);
    }
  };

  const draw = () => {
    if (pane._leafletMap !== map) return;
    ensureBase();
    const layer = pane._leafletLayer;
    layer.clearLayers();
    for (const part of state.rec.parts) {
      if (part.id === "earth" || state.partVis[part.id] === false) continue;
      if ((state.trace[part.id] ?? true) === false) continue;
      const pos = positionTopic(part);
      if (!pos) continue;
      const series = pos.series;
      const selected = state.selection.has(part.id);
      const color = partColor(part.id);
      const points = [];
      const stride = Math.max(1, Math.ceil(series.t.length / 350));
      for (let i = 0; i < series.t.length; i += stride) {
        const t = series.t[i];
        if (state.timeSel && (t < state.timeSel.t0 || t > state.timeSel.t1)) continue;
        points.push([series.lat[i], series.lon[i]]);
      }
      if (points.length > 1) {
        L.polyline(points, {
          color,
          weight: selected ? 4 : 2,
          opacity: selected ? 1 : 0.8,
        }).addTo(layer);
      }
      const duration = state.rec.duration_s;
      const t = Math.max(pos.t_start ?? 0, Math.min(pos.t_end ?? duration, state.currentT || 0));
      const index = sampleIndexAt(pos, t);
      if (index < 0) continue;
      const marker = L.circleMarker([series.lat[index], series.lon[index]], {
        radius: selected ? 7 : 5,
        color: selected ? "#ffffff" : color,
        weight: 2,
        fillColor: color,
        fillOpacity: 1,
      }).addTo(layer);
      marker.bindTooltip(part.id, { direction: "top" });
      if (selected) marker.openTooltip();
    }
  };
  pane._leafletDraw = draw;

  const bounds = L.latLngBounds([]);
  for (const part of state.rec.parts) {
    const pos = positionTopic(part);
    if (!pos) continue;
    const stride = Math.max(1, Math.ceil(pos.series.t.length / 100));
    for (let i = 0; i < pos.series.t.length; i += stride) {
      bounds.extend([pos.series.lat[i], pos.series.lon[i]]);
    }
  }
  ensureBase();
  draw();
  // Panes are appended to the grid immediately after this renderer returns.
  // Fit only after that layout pass, otherwise Leaflet measures a detached,
  // zero-sized element and can choose a misleading zoom level.
  requestAnimationFrame(() => {
    if (pane._leafletMap !== map) return;
    map.invalidateSize();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 12 });
    else map.setView([0, 0], 2);
    draw();
  });
  pane._leafletTimer = setInterval(draw, 120);
  return map;
}
