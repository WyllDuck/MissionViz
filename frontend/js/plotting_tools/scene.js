// Tiny scene-primitive renderer shared by canvas views and vector SVG export.
// Primitives are plain data: line, polyline, polygon, circle, rect, and text.
// Keeping projection separate from rendering lets a 3D canvas and its SVG use
// exactly the same geometry rather than exporting a flattened raster/transform.

const num = (v) => Number((+v || 0).toFixed(2)).toString();
export function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function drawPrimitives(ctx, primitives) {
  for (const p of primitives || []) {
    ctx.save();
    ctx.globalAlpha = p.opacity ?? 1;
    ctx.lineWidth = p.strokeWidth ?? p.width ?? 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.setLineDash(p.dash || []);
    if (p.type === "line") {
      ctx.strokeStyle = p.stroke || "#000";
      ctx.beginPath();
      ctx.moveTo(p.x1, p.y1);
      ctx.lineTo(p.x2, p.y2);
      ctx.stroke();
    } else if (p.type === "polyline" || p.type === "polygon") {
      const pts = p.points || [];
      if (pts.length) {
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        if (p.type === "polygon") ctx.closePath();
        if (p.fill && p.fill !== "none") {
          ctx.fillStyle = p.fill;
          ctx.fill();
        }
        if (p.stroke) {
          ctx.strokeStyle = p.stroke;
          ctx.stroke();
        }
      }
    } else if (p.type === "circle") {
      ctx.beginPath();
      ctx.arc(p.cx, p.cy, Math.max(0, p.r || 0), 0, Math.PI * 2);
      if (p.fill && p.fill !== "none") {
        ctx.fillStyle = p.fill;
        ctx.fill();
      }
      if (p.stroke) {
        ctx.strokeStyle = p.stroke;
        ctx.stroke();
      }
    } else if (p.type === "rect") {
      if (p.fill && p.fill !== "none") {
        ctx.fillStyle = p.fill;
        ctx.fillRect(p.x, p.y, p.width, p.height);
      }
      if (p.stroke) {
        ctx.strokeStyle = p.stroke;
        ctx.lineWidth = p.strokeWidth ?? 1; // rect.width is geometry, not stroke width
        ctx.strokeRect(p.x, p.y, p.width, p.height);
      }
    } else if (p.type === "text") {
      ctx.font = `${p.style ? p.style + " " : ""}${p.weight || 400} ${p.size || 11}px ${p.family || "sans-serif"}`;
      ctx.textAlign = p.anchor || "start";
      ctx.textBaseline = p.baseline || "alphabetic";
      ctx.fillStyle = p.fill || "#000";
      ctx.fillText(String(p.text ?? ""), p.x, p.y);
    }
    ctx.restore();
  }
}

function pointsAttr(points) {
  return (points || []).map((p) => `${num(p[0])},${num(p[1])}`).join(" ");
}

function primitiveSvg(p) {
  const opacity = p.opacity === undefined ? "" : ` opacity="${num(p.opacity)}"`;
  const dash = p.dash?.length ? ` stroke-dasharray="${p.dash.map(num).join(" ")}"` : "";
  if (p.type === "line") {
    return `<line x1="${num(p.x1)}" y1="${num(p.y1)}" x2="${num(p.x2)}" y2="${num(p.y2)}" stroke="${escapeXml(p.stroke || "#000")}" stroke-width="${num(p.strokeWidth ?? p.width ?? 1)}" stroke-linecap="round"${dash}${opacity}/>`;
  }
  if (p.type === "polyline" || p.type === "polygon") {
    const tag = p.type;
    const fill = p.fill || "none";
    const stroke = p.stroke ? ` stroke="${escapeXml(p.stroke)}" stroke-width="${num(p.strokeWidth ?? p.width ?? 1)}" stroke-linejoin="round"` : "";
    return `<${tag} points="${pointsAttr(p.points)}" fill="${escapeXml(fill)}"${stroke}${dash}${opacity}/>`;
  }
  if (p.type === "circle") {
    const fill = p.fill || "none";
    const stroke = p.stroke ? ` stroke="${escapeXml(p.stroke)}" stroke-width="${num(p.strokeWidth ?? p.width ?? 1)}"` : "";
    return `<circle cx="${num(p.cx)}" cy="${num(p.cy)}" r="${num(p.r)}" fill="${escapeXml(fill)}"${stroke}${opacity}/>`;
  }
  if (p.type === "rect") {
    const fill = p.fill || "none";
    const stroke = p.stroke ? ` stroke="${escapeXml(p.stroke)}" stroke-width="${num(p.strokeWidth ?? 1)}"` : "";
    return `<rect x="${num(p.x)}" y="${num(p.y)}" width="${num(p.width)}" height="${num(p.height)}" fill="${escapeXml(fill)}"${stroke}${opacity}/>`;
  }
  if (p.type === "text") {
    const anchor = p.anchor ? ` text-anchor="${escapeXml(p.anchor)}"` : "";
    const baseline = p.baseline === "middle" ? ' dominant-baseline="central"' : p.baseline === "hanging" ? ' dominant-baseline="hanging"' : "";
    const style = p.style ? ` font-style="${escapeXml(p.style)}"` : "";
    return `<text x="${num(p.x)}" y="${num(p.y)}" fill="${escapeXml(p.fill || "#000")}" font-family="${escapeXml(p.family || "sans-serif")}" font-size="${num(p.size || 11)}" font-weight="${num(p.weight || 400)}"${style}${anchor}${baseline}${opacity}>${escapeXml(p.text)}</text>`;
  }
  return "";
}

export function sceneToSvg(scene) {
  const W = num(scene.width), H = num(scene.height);
  let out = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" data-missionviz-vector="true">`;
  if (scene.title) out += `<title>${escapeXml(scene.title)}</title>`;
  if (scene.background) out += `<rect x="0" y="0" width="${W}" height="${H}" fill="${escapeXml(scene.background)}"/>`;
  for (const p of scene.primitives || []) out += primitiveSvg(p);
  return out + "</svg>";
}
