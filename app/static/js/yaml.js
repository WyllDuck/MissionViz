// yaml.js — minimal YAML serializer for the view-config export (pure, no DOM):
// unit-tested in CI with node (tests/frontend_units.test.mjs).

export function yamlScalar(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const s = String(v);
  if (s === "" || /[:#\[\]{}&*!|>'"%@`,?]/.test(s) || /^\s|\s$/.test(s) || /^(yes|no|true|false|null|on|off)$/i.test(s))
    return JSON.stringify(s);
  return s;
}
function isObj(v) {
  return v && typeof v === "object" && !Array.isArray(v);
}
export function toYaml(v, ind = 0) {
  const pad = "  ".repeat(ind);
  if (Array.isArray(v)) {
    if (!v.length) return pad + "[]";
    return v
      .map((item) => {
        if (isObj(item)) {
          const inner = toYaml(item, ind + 1).split("\n");
          return pad + "- " + inner[0].slice((ind + 1) * 2) + (inner.length > 1 ? "\n" + inner.slice(1).join("\n") : "");
        }
        if (Array.isArray(item)) return pad + "-\n" + toYaml(item, ind + 1);
        return pad + "- " + yamlScalar(item);
      })
      .join("\n");
  }
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (!keys.length) return pad + "{}";
    return keys
      .map((k) => {
        const val = v[k];
        if (isObj(val) || Array.isArray(val)) {
          const inner = toYaml(val, ind + 1);
          const first = inner.split("\n")[0];
          if (first.trim() === "[]" || first.trim() === "{}") return pad + k + ": " + first.trim();
          return pad + k + ":\n" + inner;
        }
        return pad + k + ": " + yamlScalar(val);
      })
      .join("\n");
  }
  return pad + yamlScalar(v);
}
