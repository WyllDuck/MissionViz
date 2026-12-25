import { state, partColor, sampleIndexAt, positionTopic } from "../../state.js";

const TAU = Math.PI * 2;

function project(lat, lon, view, cx, cy, radius) {
  const la = (lat * Math.PI) / 180;
  const lo = (lon * Math.PI) / 180;
  const x = Math.cos(la) * Math.cos(lo);
  const y = Math.cos(la) * Math.sin(lo);
  const z = Math.sin(la);
  const cyaw = Math.cos(view.yaw);
  const syaw = Math.sin(view.yaw);
  const x1 = cyaw * x - syaw * y;
  const y1 = syaw * x + cyaw * y;
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const depth = cp * x1 + sp * z;
  if (depth < 0) return null; // back side of the globe
  const vertical = -sp * x1 + cp * z;
  return { x: cx + y1 * radius, y: cy - vertical * radius, depth };
}

function strokeTrack(ctx, points, view, cx, cy, radius, color, width, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  let drawing = false;
  for (const [lat, lon] of points) {
    const p = project(lat, lon, view, cx, cy, radius);
    if (!p) {
      drawing = false;
      continue;
    }
    if (!drawing) {
      ctx.moveTo(p.x, p.y);
      drawing = true;
    } else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawGraticule(ctx, view, cx, cy, radius, color) {
  for (const lat of [-60, -30, 0, 30, 60]) {
    const points = [];
    for (let lon = -180; lon <= 180; lon += 5) points.push([lat, lon]);
    strokeTrack(ctx, points, view, cx, cy, radius, color, 1, 0.65);
  }
  for (let lon = -150; lon <= 150; lon += 30) {
    const points = [];
    for (let lat = -90; lat <= 90; lat += 5) points.push([lat, lon]);
    strokeTrack(ctx, points, view, cx, cy, radius, color, 1, 0.65);
  }
}

export function destroyCanvasGlobe(pane) {
  if (pane._canvasGlobeRaf) cancelAnimationFrame(pane._canvasGlobeRaf);
  pane._canvasGlobeRaf = null;
  pane._canvasGlobe = null;
  pane._canvasGlobeCanvas = null;
  pane._canvasGlobeDraw = null;
  pane.canvasGlobe = false;
}

export function renderCanvasGlobe(container, pane) {
  destroyCanvasGlobe(pane);
  if (!state.rec) throw new Error("No recording loaded");
  container.replaceChildren();
  const wrapper = document.createElement("div");
  wrapper.className = "canvas-globe";
  const canvas = document.createElement("canvas");
  canvas.className = "canvas-globe-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "Interactive 2D globe showing recording tracks and current part positions");
  const hint = document.createElement("div");
  hint.className = "canvas-globe-hint";
  hint.textContent = "2D globe · drag to rotate · wheel to zoom · double-click to reset";
  wrapper.append(canvas, hint);
  container.appendChild(wrapper);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas is unavailable");
  const view = pane._globeView || { yaw: 0.35, pitch: 0.2, zoom: 1 };
  pane._globeView = view;
  pane.canvasGlobe = true;
  pane._canvasGlobeCanvas = canvas;
  pane._canvasGlobe = { canvas, ctx, view };

  const draw = () => {
    if (pane._canvasGlobe?.canvas !== canvas) return;
    const W = Math.max(1, container.clientWidth || 600);
    const H = Math.max(1, container.clientHeight || 400);
    const dpr = Math.min(2, window.devicePixelRatio || 1) * (pane._exportScale || 1); // _exportScale: transient export supersampling
    const pixelW = Math.round(W * dpr);
    const pixelH = Math.round(H * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const night = state.theme === "night";
    ctx.fillStyle = night ? "#10151d" : "#eef0f3";
    ctx.fillRect(0, 0, W, H);
    const cx = W / 2;
    const cy = H / 2;
    const radius = Math.max(20, Math.min(W, H) * 0.36 * view.zoom);
    const sphere = ctx.createRadialGradient(cx - radius * 0.35, cy - radius * 0.35, radius * 0.1, cx, cy, radius);
    sphere.addColorStop(0, night ? "#315b7d" : "#d9efff");
    sphere.addColorStop(1, night ? "#101c2c" : "#8ab6d9");
    ctx.fillStyle = sphere;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.clip();
    if (state.showGraticule) drawGraticule(ctx, view, cx, cy, radius, night ? "#9fc5df" : "#397099");

    const markers = [];
    for (const part of state.rec.parts) {
      if (part.id === "earth" || state.partVis[part.id] === false) continue;
      if ((state.trace[part.id] ?? true) === false) continue;
      const pos = positionTopic(part);
      const series = pos?.series;
      if (!series?.t?.length) continue;
      const color = partColor(part.id);
      const selected = state.selection.has(part.id);
      const points = [];
      const stride = Math.max(1, Math.ceil(series.t.length / 350));
      for (let i = 0; i < series.t.length; i += stride) {
        const t = series.t[i];
        if (state.timeSel && (t < state.timeSel.t0 || t > state.timeSel.t1)) continue;
        points.push([series.lat[i], series.lon[i]]);
      }
      strokeTrack(ctx, points, view, cx, cy, radius, color, selected ? 4 : 2, selected ? 1 : 0.85);

      const duration = state.rec.duration_s;
      const t = Math.max(pos.t_start ?? 0, Math.min(pos.t_end ?? duration, state.currentT || 0));
      const index = sampleIndexAt(pos, t);
      if (index < 0) continue;
      const marker = project(series.lat[index], series.lon[index], view, cx, cy, radius);
      if (!marker) continue;
      markers.push({ part, marker, color, selected });
    }
    const labelRects = [];
    markers.sort((a, b) => Number(b.selected) - Number(a.selected));
    for (const { part, marker, color, selected } of markers) {
      ctx.save();
      ctx.fillStyle = color;
      ctx.strokeStyle = night ? "#ffffff" : "#1f2328";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(marker.x, marker.y, selected ? 7 : 5, 0, TAU);
      ctx.fill();
      ctx.stroke();
      ctx.font = "bold 11px sans-serif";
      const text = part.id;
      const x = marker.x + 8;
      const y = marker.y - 8;
      const width = ctx.measureText(text).width;
      const rect = { x: x - 2, y: y - 12, width: width + 4, height: 16 };
      const overlaps = labelRects.some((r) =>
        rect.x < r.x + r.width && rect.x + rect.width > r.x &&
        rect.y < r.y + r.height && rect.y + rect.height > r.y
      );
      if (selected || !overlaps) {
        ctx.fillStyle = color;
        ctx.fillText(text, x, y);
        labelRects.push(rect);
      }
      ctx.restore();
    }
    ctx.restore();

    ctx.strokeStyle = night ? "#9fc5df" : "#397099";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = night ? "#b8c7d9" : "#52616f";
    ctx.font = "11px sans-serif";
    ctx.fillText("Drag to rotate · wheel to zoom", 12, H - 12);
  };
  pane._canvasGlobeDraw = draw;

  let drag = null;
  canvas.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY, yaw: view.yaw, pitch: view.pitch };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    view.yaw = drag.yaw + (e.clientX - drag.x) * 0.008;
    view.pitch = Math.max(-1.2, Math.min(1.2, drag.pitch + (e.clientY - drag.y) * 0.008));
  });
  const endDrag = (e) => {
    if (drag && canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    drag = null;
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    view.zoom = Math.max(0.55, Math.min(4, view.zoom * Math.exp(-e.deltaY * 0.001)));
  }, { passive: false });
  canvas.addEventListener("dblclick", () => {
    view.yaw = 0.35;
    view.pitch = 0.2;
    view.zoom = 1;
  });

  const frame = () => {
    if (pane._canvasGlobe?.canvas !== canvas) return;
    draw();
    pane._canvasGlobeRaf = requestAnimationFrame(frame);
  };
  draw();
  pane._canvasGlobeRaf = requestAnimationFrame(frame);
  return canvas;
}
