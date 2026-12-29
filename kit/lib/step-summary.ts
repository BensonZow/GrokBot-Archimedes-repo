const MM_PER_INCH = 25.4;

export const MAX_STEP_BYTES = 1 * 1024 * 1024;

const ENTITY_RE = /#(?<id>\d+)\s*=\s*(?<body>.+?)\s*;/gis;
const TYPE_RE = /^\s*([A-Z][A-Z0-9_]*)\s*\(/i;
const NUMBER_RE = /[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[Ee][-+]?\d+)?/g;
const STRING_RE = /'((?:[^']|'')*)'/g;

export type RadiusCluster = { value: number; count: number };

export type StepFeature = {
  type: string;
  role_hint?: string;
  radius_inch?: number;
  diameter_inch?: number;
  occurrences?: number;
  size_inch?: number[];
  dominant_axis_hint?: string;
  normals?: number[][];
};

export type StepSummary = {
  filename: string;
  format: "step_summary_v1";
  source_units: string;
  output_units: "inch";
  raw_chars: number;
  entity_count: number;
  solid_like_entities: number;
  bbox_inch: {
    min: number[];
    max: number[];
    size: number[];
  } | null;
  distinct_radii_inch: RadiusCluster[];
  cylinder_radii_inch: RadiusCluster[];
  circle_radii_inch: RadiusCluster[];
  likely_round_radii_inch: RadiusCluster[];
  plane_normal_hints: number[][];
  product_names: string[];
  features: StepFeature[];
  notes: string[];
  summary_chars: number;
  compression_ratio?: number;
};

type Entity = { id: number; type: string; body: string };

function roundDim(value: number): number {
  if (Math.abs(value) >= 10) return Math.round(value * 1e4) / 1e4;
  if (Math.abs(value) >= 1) return Math.round(value * 1e5) / 1e5;
  return Math.round(value * 1e7) / 1e7;
}

function numbersIn(body: string): number[] {
  return [...body.matchAll(NUMBER_RE)].map((match) => Number(match[0])).filter((value) => Number.isFinite(value));
}

function iterEntities(text: string): Entity[] {
  const upper = text.toUpperCase();
  const dataIdx = upper.indexOf("DATA;");
  const endIdx = upper.lastIndexOf("ENDSEC;");
  let data = text;
  if (dataIdx >= 0) {
    const start = dataIdx + "DATA;".length;
    data = endIdx > start ? text.slice(start, endIdx) : text.slice(start);
  }
  const out: Entity[] = [];
  for (const match of data.matchAll(ENTITY_RE)) {
    const id = Number(match.groups?.id);
    const body = (match.groups?.body ?? "").trim();
    const typeMatch = TYPE_RE.exec(body);
    if (!typeMatch) continue;
    out.push({ id, type: typeMatch[1].toUpperCase(), body });
  }
  return out;
}

function detectUnitScale(raw: string, entities: Entity[]): { unitName: string; toInch: number } {
  const blob = raw.toUpperCase();
  if (/\bINCH\b|\.INCH\.|LENGTH_UNIT\(\.INCH/.test(blob)) return { unitName: "inch", toInch: 1 };
  if (/\bFOOT\b|\.FOOT\./.test(blob)) return { unitName: "foot", toInch: 12 };
  if (/MILLI\s*METRE|MILLIMETER|\.MILLI/.test(blob)) return { unitName: "millimetre", toInch: 1 / MM_PER_INCH };

  for (const entity of entities) {
    if (!["CONVERSION_BASED_UNIT", "LENGTH_MEASURE_WITH_UNIT", "SI_UNIT"].includes(entity.type)) continue;
    const nums = numbersIn(entity.body);
    const upperBody = entity.body.toUpperCase();
    if (upperBody.includes("INCH")) return { unitName: "inch", toInch: 1 };
    if (upperBody.includes("MILLI")) return { unitName: "millimetre", toInch: 1 / MM_PER_INCH };
    for (const value of nums) {
      if (Math.abs(value - 0.0254) < 1e-6 || Math.abs(value - 25.4) < 1e-4) {
        return { unitName: "inch", toInch: 1 };
      }
    }
  }
  return { unitName: "millimetre", toInch: 1 / MM_PER_INCH };
}

function collectPoints(entities: Entity[]): Array<[number, number, number]> {
  const points: Array<[number, number, number]> = [];
  for (const entity of entities) {
    if (entity.type !== "CARTESIAN_POINT") continue;
    const coords = numbersIn(entity.body);
    if (coords.length < 3) continue;
    const x = coords[coords.length - 3];
    const y = coords[coords.length - 2];
    const z = coords[coords.length - 1];
    if (![x, y, z].every((value) => Number.isFinite(value))) continue;
    points.push([x, y, z]);
  }
  return points;
}

function collectRadii(entities: Entity[], types: string[]): number[] {
  const wanted = new Set(types);
  const radii: number[] = [];
  for (const entity of entities) {
    if (!wanted.has(entity.type)) continue;
    const nums = numbersIn(entity.body);
    if (nums.length === 0) continue;
    const radius = Math.abs(nums[nums.length - 1]);
    if (radius > 1e-12) radii.push(radius);
  }
  return radii;
}

function collectTorusRadii(entities: Entity[]): number[] {
  const radii: number[] = [];
  for (const entity of entities) {
    if (entity.type !== "TOROIDAL_SURFACE") continue;
    const nums = numbersIn(entity.body);
    if (nums.length < 2) continue;
    const minor = Math.abs(nums[nums.length - 1]);
    if (minor > 1e-12) radii.push(minor);
  }
  return radii;
}

function collectPlaneNormals(entities: Entity[]): number[][] {
  const normals: number[][] = [];
  const seen = new Set<string>();
  for (const entity of entities) {
    if (entity.type !== "DIRECTION") continue;
    const nums = numbersIn(entity.body);
    if (nums.length < 3) continue;
    const x = nums[nums.length - 3];
    const y = nums[nums.length - 2];
    const z = nums[nums.length - 1];
    const mag = Math.sqrt(x * x + y * y + z * z);
    if (mag < 1e-12) continue;
    const nx = x / mag;
    const ny = y / mag;
    const nz = z / mag;
    if (Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz)) < 0.95) continue;
    const key = `${nx.toFixed(3)},${ny.toFixed(3)},${nz.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normals.push([Math.round(nx * 1e4) / 1e4, Math.round(ny * 1e4) / 1e4, Math.round(nz * 1e4) / 1e4]);
  }
  return normals;
}

function collectNames(entities: Entity[], maxNames: number): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const entity of entities) {
    if (!["PRODUCT", "PRODUCT_DEFINITION", "NEXT_ASSEMBLY_USAGE_OCCURRENCE"].includes(entity.type)) continue;
    for (const match of entity.body.matchAll(STRING_RE)) {
      let name = match[1].replaceAll("''", "'").trim();
      if (name === "" || ["none", "design"].includes(name.toLowerCase())) continue;
      if (name.length > 80) name = `${name.slice(0, 77)}...`;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(name);
      if (names.length >= maxNames) return names;
    }
  }
  return names;
}

function bboxFromPoints(points: Array<[number, number, number]>, toInch: number): StepSummary["bbox_inch"] {
  if (points.length === 0) return null;
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const zs = points.map((point) => point[2]);
  const minV = [Math.min(...xs) * toInch, Math.min(...ys) * toInch, Math.min(...zs) * toInch];
  const maxV = [Math.max(...xs) * toInch, Math.max(...ys) * toInch, Math.max(...zs) * toInch];
  const size = [maxV[0] - minV[0], maxV[1] - minV[1], maxV[2] - minV[2]];
  return {
    min: minV.map(roundDim),
    max: maxV.map(roundDim),
    size: size.map(roundDim),
  };
}

function clusterValues(values: number[], maxItems: number, tol = 1e-4): RadiusCluster[] {
  if (values.length === 0) return [];
  const sorted = [...values].sort((left, right) => left - right);
  const clusters: number[][] = [[sorted[0]]];
  for (const value of sorted.slice(1)) {
    const last = clusters[clusters.length - 1];
    if (Math.abs(value - last[last.length - 1]) <= tol * Math.max(1, Math.abs(value))) last.push(value);
    else clusters.push([value]);
  }
  return clusters
    .sort((left, right) => right.length - left.length || left[0] - right[0])
    .slice(0, maxItems)
    .map((cluster) => ({
      value: roundDim(cluster.reduce((sum, value) => sum + value, 0) / cluster.length),
      count: cluster.length,
    }));
}

function inferFeatures(input: {
  cylinderRadiiIn: RadiusCluster[];
  circleRadiiIn: RadiusCluster[];
  roundRadiiIn: RadiusCluster[];
  bbox: StepSummary["bbox_inch"];
  planeNormals: number[][];
}): StepFeature[] {
  const features: StepFeature[] = [];
  const size = input.bbox?.size ?? [];
  if (input.cylinderRadiiIn.length > 0) {
    const smallest = input.cylinderRadiiIn.reduce((best, row) => (row.value < best.value ? row : best));
    const largest = input.cylinderRadiiIn.reduce((best, row) => (row.value > best.value ? row : best));
    features.push({
      type: "cylinder",
      role_hint: smallest.value < largest.value ? "possible_bore" : "body",
      radius_inch: smallest.value,
      diameter_inch: roundDim(smallest.value * 2),
      occurrences: smallest.count,
    });
    if (largest.value > smallest.value * 1.05) {
      features.push({
        type: "cylinder",
        role_hint: "possible_hub_or_od",
        radius_inch: largest.value,
        diameter_inch: roundDim(largest.value * 2),
        occurrences: largest.count,
      });
    }
  }
  if (input.circleRadiiIn.length > 0) {
    const outer = input.circleRadiiIn.reduce((best, row) => (row.value > best.value ? row : best));
    features.push({
      type: "outer_circle",
      role_hint: "possible_outside_radius",
      radius_inch: outer.value,
      diameter_inch: roundDim(outer.value * 2),
      occurrences: outer.count,
    });
  }
  if (input.roundRadiiIn.length > 0) {
    features.push({
      type: "round_or_fillet",
      radius_inch: input.roundRadiiIn[0].value,
      occurrences: input.roundRadiiIn[0].count,
    });
  }
  if (size.length === 3) {
    const dominant = ["x", "y", "z"][size.indexOf(Math.max(...size))] ?? "x";
    features.push({
      type: "overall_size",
      size_inch: size,
      dominant_axis_hint: dominant,
    });
  }
  if (input.planeNormals.length > 0) {
    features.push({ type: "axis_aligned_planes", normals: input.planeNormals.slice(0, 4) });
  }
  return features;
}

export function decodeStepBytes(data: Uint8Array): string {
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(data);
  if (utf8.trim() !== "") return utf8;
  const latin1 = new TextDecoder("latin1").decode(data);
  if (latin1.trim() !== "") return latin1;
  throw new Error("STEP file could not be decoded as text");
}

export function summarizeStepText(
  stepText: string,
  options: { filename?: string; maxRadii?: number; maxNames?: number } = {},
): StepSummary {
  const filename = options.filename ?? "part.step";
  const maxRadii = options.maxRadii ?? 24;
  const maxNames = options.maxNames ?? 12;
  const raw = stepText ?? "";
  const entities = iterEntities(raw);
  const { unitName, toInch } = detectUnitScale(raw, entities);
  const points = collectPoints(entities);
  const circleRadii = collectRadii(entities, ["CIRCLE"]);
  const cylinderRadii = collectRadii(entities, ["CYLINDRICAL_SURFACE"]);
  const torusRadii = collectTorusRadii(entities);
  const planeNormals = collectPlaneNormals(entities);
  const names = collectNames(entities, maxNames);
  const distinctRadiiIn = clusterValues([...circleRadii, ...cylinderRadii].map((value) => value * toInch), maxRadii);
  const cylinderRadiiIn = clusterValues(cylinderRadii.map((value) => value * toInch), maxRadii);
  const circleRadiiIn = clusterValues(circleRadii.map((value) => value * toInch), maxRadii);
  const roundRadiiIn = clusterValues(torusRadii.map((value) => value * toInch), 12);
  const bbox = bboxFromPoints(points, toInch);
  const solidCount = entities.filter((entity) =>
    ["MANIFOLD_SOLID_BREP", "CLOSED_SHELL", "ADVANCED_BREP_SHAPE_REPRESENTATION"].includes(entity.type),
  ).length;
  const summary: StepSummary = {
    filename,
    format: "step_summary_v1",
    source_units: unitName,
    output_units: "inch",
    raw_chars: raw.length,
    entity_count: entities.length,
    solid_like_entities: solidCount,
    bbox_inch: bbox,
    distinct_radii_inch: distinctRadiiIn,
    cylinder_radii_inch: cylinderRadiiIn,
    circle_radii_inch: circleRadiiIn,
    likely_round_radii_inch: roundRadiiIn,
    plane_normal_hints: planeNormals.slice(0, 8),
    product_names: names,
    features: inferFeatures({
      cylinderRadiiIn,
      circleRadiiIn,
      roundRadiiIn,
      bbox,
      planeNormals,
    }),
    notes: [
      "Compact STEP summary for FeatureScript generation; raw STEP omitted to save tokens.",
      "Radii/bbox converted to inches. Prefer these dimensions over inventing new sizes.",
    ],
    summary_chars: 0,
  };
  summary.summary_chars = JSON.stringify(summary).length;
  if (raw.length > 0) {
    summary.compression_ratio = Math.round((raw.length / Math.max(summary.summary_chars, 1)) * 100) / 100;
  }
  return summary;
}

export function summarizeStepBytes(data: Uint8Array, filename = "part.step"): StepSummary {
  return summarizeStepText(decodeStepBytes(data), { filename });
}

export function summaryToPromptJson(summary: StepSummary): string {
  const slim: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(summary)) {
    if (["raw_chars", "summary_chars", "compression_ratio", "entity_count"].includes(key)) continue;
    slim[key] = value;
  }
  const ratio = summary.compression_ratio;
  if (ratio && ratio >= 10) {
    const notes = Array.isArray(slim.notes) ? [...(slim.notes as string[])] : [];
    notes.push(`Compressed ~${ratio}x vs raw STEP text.`);
    slim.notes = notes;
  }
  return JSON.stringify(slim, null, 2);
}

export function looksLikeStep(raw: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(raw.slice(0, 8192)).trim().toUpperCase();
  if (head.startsWith("ISO-10303")) return true;
  return head.includes("HEADER;") && (head.includes("FILE_SCHEMA") || head.includes("FILE_DESCRIPTION"));
}
