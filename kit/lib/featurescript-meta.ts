const EXPORT_FEATURE = /export\s+const\s+(\w+)\s*=\s*defineFeature\b/m;
const ANNOTATION_NAME = /annotation\s*\{[^}]*?"([^"]+)"[^}]*?\bFeature\b/is;

const RESERVED_FEATURE_IDS = new Set([
  "box",
  "cube",
  "plane",
  "sketch",
  "extrude",
  "revolve",
  "sweep",
  "loft",
  "fillet",
  "chamfer",
  "shell",
  "draft",
  "mirror",
  "pattern",
  "boolean",
  "import",
  "export",
  "const",
  "function",
  "feature",
  "map",
  "string",
  "number",
  "boolean",
  "array",
  "id",
  "context",
  "annotation",
  "precondition",
  "type",
  "enum",
  "operator",
  "predicate",
]);

const DEFAULT_FEATURE_ID = "rectangularBox";

export function parseFeatureType(featurescript: string): string | null {
  if (!featurescript) return null;
  const match = EXPORT_FEATURE.exec(featurescript);
  if (match) {
    const name = match[1];
    if (!RESERVED_FEATURE_IDS.has(name.toLowerCase())) return name;
  }
  const annotation = ANNOTATION_NAME.exec(featurescript);
  if (annotation) {
    const label = annotation[1].trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(label) && !RESERVED_FEATURE_IDS.has(label.toLowerCase())) {
      return label;
    }
  }
  return null;
}

export function sanitizeFeatureScriptExport(source: string): string {
  if (!source) return source;
  const match = EXPORT_FEATURE.exec(source);
  if (!match) return source;
  const name = match[1];
  if (!RESERVED_FEATURE_IDS.has(name.toLowerCase())) return source;
  let replacement = DEFAULT_FEATURE_ID;
  if (new RegExp(`\\b${replacement}\\b`).test(source)) replacement = `${replacement}Feature`;
  return `${source.slice(0, match.index + match[0].indexOf(name))}${replacement}${source.slice(match.index + match[0].indexOf(name) + name.length)}`;
}

export function safeFeatureType(featurescript: string): string {
  return parseFeatureType(sanitizeFeatureScriptExport(featurescript)) ?? DEFAULT_FEATURE_ID;
}

export function featureStudioName(featureType: string): string {
  const name = (featureType || "CustomFeature").trim();
  return (name === "" ? "CustomFeature" : name).slice(0, 64);
}

export function namedParameters(featurescript: string): string[] {
  const ids = new Set<string>();
  for (const match of featurescript.matchAll(/\bdefinition\.([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
    ids.add(match[1]);
  }
  for (const match of featurescript.matchAll(/\bisLength\(\s*definition\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
    ids.add(match[1]);
  }
  return [...ids];
}

export function hasDefineFeature(featurescript: string): boolean {
  return /defineFeature\s*\(/.test(featurescript);
}

export function looksBaked(featurescript: string): boolean {
  const params = namedParameters(featurescript);
  if (params.length === 0) return true;
  if (!/precondition/.test(featurescript)) return true;
  return false;
}

export function unusedNamedParameters(featurescript: string): string[] {
  const params = namedParameters(featurescript);
  if (params.length === 0) return [];
  const body = featurescript.replace(/precondition\s*\{[\s\S]*?\n[ \t]*\}/, "");
  return params.filter((name) => !new RegExp(`\\bdefinition\\.${name}\\b`).test(body));
}

export function normalizeFeatureScriptVersion(source: string, libraryVersion: number | null): string {
  if (!libraryVersion) return source;
  const ver = String(libraryVersion);
  let next = source.replace(/^FeatureScript\s+\d+\s*;/m, `FeatureScript ${ver};`);
  next = next.replace(
    /(import\(path\s*:\s*"[^"]+"\s*,\s*version\s*:\s*")\d+(?:\.\d+)?("\))/g,
    `$1${ver}.0$2`,
  );
  return next;
}

// ---------- defineFeature structure ----------
// The spur gear run (2026-12-28) wrote a feature whose defineFeature(...) call was never closed
// with ');'. Onshape then reports "Error in initializer function arguments" and
// "missing TOP_SEMI at 'function'" on the defineFeature line, featurespecs lists nothing,
// and insert fails with 409 "The change would result in the feature list becoming invalid".

type Token = { text: string; line: number; col: number };

// Tokens of FeatureScript with comments removed. Strings stay whole so brackets inside them do not count.
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  let col = 1;
  let i = 0;
  const advance = (n: number) => {
    for (let k = 0; k < n; k++, i++) {
      if (source[i] === "\n") {
        line++;
        col = 1;
      } else col++;
    }
  };
  while (i < source.length) {
    const c = source[i];
    if (/\s/.test(c)) {
      advance(1);
      continue;
    }
    if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      advance((end < 0 ? source.length : end) - i);
      continue;
    }
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      advance((end < 0 ? source.length : end + 2) - i);
      continue;
    }
    const start = { line, col };
    if (c === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== '"') j += source[j] === "\\" ? 2 : 1;
      advance(Math.min(j + 1, source.length) - i);
      tokens.push({ text: '"', ...start });
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
    if (word) {
      advance(word[0].length);
      tokens.push({ text: word[0], ...start });
      continue;
    }
    advance(1);
    tokens.push({ text: c, ...start });
  }
  return tokens;
}

export type DefineFeatureProblem = { message: string; line: number; col: number };

// Structural checks on the custom feature declaration. Empty list means the shape is valid.
export function defineFeatureProblems(source: string): DefineFeatureProblem[] {
  const t = tokenize(source);
  const problems: DefineFeatureProblem[] = [];
  const at = t.findIndex((tok) => tok.text === "defineFeature");
  if (at < 0) return problems; // hasDefineFeature reports the missing declaration.
  const head = t[at];

  // export const <name> = defineFeature
  const before = t.slice(Math.max(0, at - 4), at).map((tok) => tok.text);
  if (!(before.length === 4 && before[0] === "export" && before[1] === "const" && /^[A-Za-z_]\w*$/.test(before[2]) && before[3] === "=")) {
    problems.push({ message: `Line ${head.line}: the custom feature must be declared as 'export const <name> = defineFeature(function(...)'.`, line: head.line, col: head.col });
  }
  if (t[at + 1]?.text !== "(") {
    problems.push({ message: `Line ${head.line}: 'defineFeature' must be followed by '(' and a function, as in defineFeature(function(context is Context, id is Id, definition is map) ... ).`, line: head.line, col: head.col });
    return problems;
  }
  if (t[at + 2]?.text !== "function") {
    const tok = t[at + 2];
    problems.push({ message: `Line ${tok?.line ?? head.line}: defineFeature( must be followed by 'function(context is Context, id is Id, definition is map)'.`, line: tok?.line ?? head.line, col: tok?.col ?? head.col });
  }

  // Walk to the ')' that closes defineFeature(.
  let depth = 0;
  let close = -1;
  for (let k = at + 1; k < t.length; k++) {
    const s = t[k].text;
    if (s === "(" || s === "{" || s === "[") {
      depth++;
    } else if (s === ")" || s === "}" || s === "]") {
      depth--;
      if (depth === 0) {
        close = k;
        break;
      }
      if (depth < 0) break;
    }
  }
  if (close < 0) {
    const last = t[t.length - 1];
    problems.push({
      message: `The defineFeature( call on line ${head.line} is never closed: the file ends without the ');' that closes it. End the feature with '});' after the body. Onshape reports this as "Error in initializer function arguments" and "missing TOP_SEMI at 'function'" on the defineFeature line, and inserting the feature then fails with 409.`,
      line: last?.line ?? head.line,
      col: last?.col ?? head.col,
    });
    return problems;
  }
  if (t[close].text !== ")") {
    problems.push({ message: `Line ${t[close].line}: unexpected '${t[close].text}' while the defineFeature( call is still open.`, line: t[close].line, col: t[close].col });
    return problems;
  }
  if (t[close - 1]?.text !== "}") {
    problems.push({ message: `Line ${t[close].line}: defineFeature(...) must end with '});' right after the feature body.`, line: t[close].line, col: t[close].col });
  }
  if (t[close + 1]?.text !== ";") {
    problems.push({ message: `Line ${t[close].line}: the defineFeature(...) call must be followed by ';', so the feature ends with '});'.`, line: t[close].line, col: t[close].col });
  }
  if (!t.some((tok) => tok.text === "precondition")) {
    problems.push({ message: `Line ${head.line}: the feature has no 'precondition' block, so it declares no named parameters.`, line: head.line, col: head.col });
  }
  return problems;
}
