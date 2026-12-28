// Labeled HTML table for std_msgs/Float64MultiArray topic values.
import { matrixSampleAt, topicUnitsStr, topicLabel } from "./state.js";

function esc(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function fmt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? String(Number(n.toFixed(6))) : esc(value);
}

export function matrixTableHtml(topic, t, key) {
  const sample = matrixSampleAt(topic, t);
  if (!sample || !sample.value.length) return '<div class="hint">No matrix sample at this time.</div>';
  const rows = sample.value;
  const cols = Math.max(...rows.map((row) => row?.length || 0));
  const units = topicUnitsStr(topic, key) || "";
  let html = `<div class="matrix-table-wrap"><table class="matrix-table" aria-label="${esc(topicLabel(topic))} matrix">`;
  html += `<thead><tr><th class="matrix-corner">${esc(units)}</th>`;
  for (let c = 0; c < cols; c++) html += `<th>${esc(sample.columnLabels[c] || `col ${c + 1}`)}</th>`;
  html += "</tr></thead><tbody>";
  rows.forEach((row, r) => {
    html += `<tr><th>${esc(sample.rowLabels[r] || `row ${r + 1}`)}</th>`;
    for (let c = 0; c < cols; c++) html += `<td>${fmt(row?.[c])}</td>`;
    html += "</tr>";
  });
  return html + `</tbody></table><div class="hint">${rows.length} × ${cols} · row-major Float64MultiArray</div></div>`;
}
