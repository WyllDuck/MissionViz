// yaml.js — minimal YAML serializer/parser for MissionViz view configs (pure,
// no DOM): unit-tested in CI with node (tests/frontend_units.test.mjs and
// tests/yaml_roundtrip.test.mjs). fromYaml supports the subset emitted by
// toYaml plus ordinary nested maps/lists; it is not a full YAML 1.2 parser.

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

// ---------------- parser ----------------

function syntax(message, line) {
  const where = line ? ` at line ${line}` : "";
  return new Error(`invalid YAML${where}: ${message}`);
}

function stripComment(text, line) {
  let quote = null, depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "#" && depth === 0 && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  if (quote) throw syntax("unterminated quoted scalar", line);
  if (depth !== 0) throw syntax("unbalanced flow collection", line);
  return text;
}

function splitTopLevel(text, separator, line) {
  const parts = [];
  let quote = null, depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
    if (depth < 0) throw syntax("unbalanced flow collection", line);
  }
  if (quote || depth !== 0) throw syntax("unterminated scalar or flow collection", line);
  parts.push(text.slice(start));
  return parts;
}

function keyValue(text, line) {
  const parts = splitTopLevel(text, ":", line);
  // A plain scalar may contain colons (times, URLs). Only a colon followed by
  // whitespace/end is a mapping separator; recombine any later colons.
  let quote = null, depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"') {
      if (c === "\\") i++;
      else if (c === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === ":" && depth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      const rawKey = text.slice(0, i).trim();
      if (!rawKey) throw syntax("empty mapping key", line);
      const key = parseScalar(rawKey, line);
      if (key === null || typeof key === "object") throw syntax("mapping key must be a scalar", line);
      return [String(key), text.slice(i + 1).trim()];
    }
  }
  return null;
}

function parseScalar(raw, line) {
  const text = raw.trim();
  if (!text) return null;
  if (text.startsWith('"')) {
    try {
      const value = JSON.parse(text);
      if (typeof value !== "string") throw new Error("not a string");
      return value;
    } catch {
      throw syntax("invalid double-quoted scalar", line);
    }
  }
  if (text.startsWith("'")) {
    if (text.length < 2 || !text.endsWith("'")) throw syntax("invalid single-quoted scalar", line);
    const inner = text.slice(1, -1);
    // YAML escapes a single quote inside a single-quoted scalar by doubling it.
    return inner.replace(/''/g, "'");
  }
  if (text.startsWith("[")) {
    if (!text.endsWith("]")) throw syntax("unterminated flow list", line);
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ",", line).map((part) => {
      if (!part.trim()) throw syntax("empty flow-list item", line);
      return parseScalar(part, line);
    });
  }
  if (text.startsWith("{")) {
    if (!text.endsWith("}")) throw syntax("unterminated flow map", line);
    const inner = text.slice(1, -1).trim();
    if (!inner) return {};
    const out = {};
    for (const part of splitTopLevel(inner, ",", line)) {
      const pair = keyValue(part.trim(), line);
      if (!pair) throw syntax("flow map entry needs a colon", line);
      if (Object.prototype.hasOwnProperty.call(out, pair[0])) throw syntax(`duplicate key “${pair[0]}”`, line);
      out[pair[0]] = parseScalar(pair[1], line);
    }
    return out;
  }
  if (/^(?:null|Null|NULL|~)$/.test(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    const n = Number(text);
    if (Number.isFinite(n)) return n;
  }
  if (/^[\[\]{}&*!|>'"%@`,?]/.test(text)) throw syntax(`unsupported plain scalar “${text}”`, line);
  return text;
}

function tokenize(source) {
  if (typeof source !== "string") throw new TypeError("YAML source must be a string");
  const lines = [];
  const rawLines = source.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  rawLines.forEach((raw, i) => {
    const lineNo = i + 1;
    if (/^\s*\t/.test(raw)) throw syntax("tabs cannot indent YAML", lineNo);
    const withoutComment = stripComment(raw, lineNo);
    if (!withoutComment.trim()) return;
    const indent = withoutComment.match(/^ */)[0].length;
    const text = withoutComment.slice(indent).trimEnd();
    if (text === "---" || text === "...") throw syntax("multi-document YAML is not supported", lineNo);
    lines.push({ indent, text, line: lineNo });
  });
  return lines;
}

function putKey(obj, key, value, line) {
  if (Object.prototype.hasOwnProperty.call(obj, key)) throw syntax(`duplicate key “${key}”`, line);
  obj[key] = value;
}

function parseBlock(lines, state, indent) {
  const first = lines[state.i];
  if (!first || first.indent !== indent) throw syntax("inconsistent indentation", first?.line);
  if (first.text === "-" || first.text.startsWith("- ")) {
    const out = [];
    while (state.i < lines.length) {
      const line = lines[state.i];
      if (line.indent < indent) break;
      if (line.indent > indent) throw syntax("unexpected indentation in list", line.line);
      if (!(line.text === "-" || line.text.startsWith("- "))) break;
      const rest = line.text === "-" ? "" : line.text.slice(2).trim();
      state.i++;
      if (!rest) {
        const next = lines[state.i];
        if (next && next.indent > indent) out.push(parseBlock(lines, state, next.indent)[0]);
        else out.push(null);
        continue;
      }
      const pair = keyValue(rest, line.line);
      if (!pair) {
        out.push(parseScalar(rest, line.line));
        const next = lines[state.i];
        if (next && next.indent > indent) throw syntax("scalar list item cannot have nested keys", next.line);
        continue;
      }
      // A list item may start a mapping on the dash line ("- name: Tab 1").
      // Its sibling keys are indented two spaces past the dash.
      const obj = {};
      const mapIndent = indent + 2;
      const [key, valueText] = pair;
      if (valueText) putKey(obj, key, parseScalar(valueText, line.line), line.line);
      else {
        const next = lines[state.i];
        if (next && next.indent > mapIndent) putKey(obj, key, parseBlock(lines, state, next.indent)[0], line.line);
        else putKey(obj, key, null, line.line);
      }
      while (state.i < lines.length) {
        const next = lines[state.i];
        if (next.indent <= indent) break;
        if (next.indent !== mapIndent) throw syntax("inconsistent indentation in list mapping", next.line);
        if (next.text === "-" || next.text.startsWith("- ")) break;
        const nextPair = keyValue(next.text, next.line);
        if (!nextPair) throw syntax("expected a mapping key", next.line);
        state.i++;
        const [k, v] = nextPair;
        if (v) putKey(obj, k, parseScalar(v, next.line), next.line);
        else {
          const child = lines[state.i];
          if (child && child.indent > mapIndent) putKey(obj, k, parseBlock(lines, state, child.indent)[0], next.line);
          else putKey(obj, k, null, next.line);
        }
      }
      out.push(obj);
    }
    return [out, state.i];
  }

  if (keyValue(first.text, first.line)) {
    const out = {};
    while (state.i < lines.length) {
      const line = lines[state.i];
      if (line.indent < indent) break;
      if (line.indent > indent) throw syntax("unexpected indentation in mapping", line.line);
      if (line.text === "-" || line.text.startsWith("- ")) break;
      const pair = keyValue(line.text, line.line);
      if (!pair) throw syntax("expected a mapping key", line.line);
      state.i++;
      const [key, valueText] = pair;
      if (valueText) putKey(out, key, parseScalar(valueText, line.line), line.line);
      else {
        const next = lines[state.i];
        if (next && next.indent > indent) putKey(out, key, parseBlock(lines, state, next.indent)[0], line.line);
        else putKey(out, key, null, line.line);
      }
    }
    return [out, state.i];
  }

  // Root-level scalar.
  state.i++;
  const value = parseScalar(first.text, first.line);
  if (state.i < lines.length) throw syntax("multiple root values", lines[state.i].line);
  return [value, state.i];
}

export function fromYaml(source) {
  const lines = tokenize(source);
  if (!lines.length) return null;
  if (lines[0].indent !== 0) throw syntax("root content must not be indented", lines[0].line);
  const state = { i: 0 };
  const [value, next] = parseBlock(lines, state, 0);
  if (next !== lines.length || state.i !== lines.length) {
    throw syntax("could not parse the complete document", lines[state.i]?.line);
  }
  return value;
}
