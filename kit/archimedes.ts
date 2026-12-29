#!/usr/bin/env node
// Archimedes kit CLI. Every Onshape call the bot makes goes through here.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inflateRawSync } from "node:zlib";
import { asText, isRecord } from "./lib/is-record.ts";
import { PINNED_FS_VERSION, checkFeatureScriptSource, formatFsDiagnostic } from "./lib/fs-checker.ts";
import {
  featureStudioName,
  hasDefineFeature,
  looksBaked,
  namedParameters,
  normalizeFeatureScriptVersion,
  safeFeatureType,
  sanitizeFeatureScriptExport,
  unusedNamedParameters,
  defineFeatureProblems,
} from "./lib/featurescript-meta.ts";
import { MAX_STEP_BYTES, looksLikeStep, summarizeStepBytes, summaryToPromptJson } from "./lib/step-summary.ts";
import * as os from "./lib/onshape.ts";
import { KitError } from "./lib/onshape.ts";

const KIT_DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO_ROOT = path.resolve(KIT_DIR, "..");
const RUNS_DIR = path.join(REPO_ROOT, "runs");
// CadQuery environment owned by the kit: <repo>/venv
const CADQUERY_PYTHON = path.join(REPO_ROOT, "venv", "bin", "python");
const MEASURE_STEP = path.join(KIT_DIR, "lib", "measure_step.py");

type Args = { _: string[]; [key: string]: string | boolean | string[] };

function parseArgs(argv: string[]): Args {
  const args: Args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const key = eq > 0 ? token.slice(2, eq) : token.slice(2);
    let value: string | boolean = eq > 0 ? token.slice(eq + 1) : true;
    // --param name "expr" (README form) is stored as name=expr, same as --param name=expr.
    if (key === "param" && value === true && i + 2 < argv.length && !argv[i + 1].startsWith("--") && !argv[i + 1].includes("=") && !argv[i + 2].startsWith("--")) {
      value = argv[i + 1] + "=" + argv[i + 2];
      i += 2;
    } else if (value === true && i + 1 < argv.length && !argv[i + 1].startsWith("--")) value = argv[++i];
    const prev = args[key];
    if (typeof prev === "string" && typeof value === "string") args[key] = [prev, value];
    else if (Array.isArray(prev) && typeof value === "string") prev.push(value);
    else args[key] = value;
  }
  return args;
}

function str(args: Args, key: string, required = false): string {
  const v = args[key];
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  if (required) throw new KitError(`Missing --${key}`);
  return "";
}

function list(args: Args, key: string): string[] {
  const v = args[key];
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return [v];
  return [];
}

function out(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

// ---------- pure helpers (exported for tests) ----------

// Onshape returns a Part Studio STEP export as a zip holding one .step per part.
export function stepFromDownload(bytes: Uint8Array): Uint8Array {
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) return bytes;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new KitError("STEP export zip has no central directory.");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const steps: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new KitError("STEP export zip central directory is corrupt.");
    const method = buf.readUInt16LE(at + 10);
    const compressedSize = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    at += 46 + nameLen + extraLen + commentLen;
    if (!/\.(step|stp)$/i.test(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + compressedSize);
    if (method === 0) steps.push(new Uint8Array(data));
    else if (method === 8) steps.push(new Uint8Array(inflateRawSync(data)));
    else throw new KitError(`STEP export zip uses unsupported compression method ${method}.`);
  }
  if (steps.length !== 1) throw new KitError(`STEP export zip holds ${steps.length} STEP files; expected one part.`);
  return steps[0];
}

export function parseDocRef(ref: string): { documentId: string; workspaceId: string; elementId: string } {
  const text = ref.trim();
  const url = text.match(/documents\/([0-9a-f]{24})(?:\/(w|v|m)\/([0-9a-f]{24}))?(?:\/e\/([0-9a-f]{24}))?/i);
  if (url) {
    if (url[2] && url[2].toLowerCase() !== "w") throw new KitError("Only workspace (/w/) links can be edited. Open the document's workspace link.");
    return { documentId: url[1], workspaceId: url[3] ?? "", elementId: url[4] ?? "" };
  }
  if (/^[0-9a-f]{24}$/i.test(text)) return { documentId: text, workspaceId: "", elementId: "" };
  throw new KitError(`Not an Onshape document URL or id: ${ref}`);
}

export type ParamInput = os.FeatureParameter;

export function parseParams(args: Args, paramsJson: string): ParamInput[] {
  const result: ParamInput[] = [];
  if (paramsJson.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(paramsJson);
    } catch {
      throw new KitError("--params must be JSON.");
    }
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        if (!isRecord(row) || asText(row.parameterId) === "") throw new KitError("Each --params entry needs parameterId and expression.");
        result.push({ parameterId: asText(row.parameterId), expression: asText(row.expression) || (typeof row.value === "boolean" ? String(row.value) : "") });
      }
    } else if (isRecord(parsed)) {
      for (const [k, v] of Object.entries(parsed)) result.push({ parameterId: k, expression: typeof v === "number" ? String(v) : asText(v) });
    } else throw new KitError("--params must be a JSON object or array.");
  }
  for (const item of list(args, "param")) {
    const eq = item.indexOf("=");
    if (eq <= 0) throw new KitError(`--param must look like name=expression, got: ${item}`);
    result.push({ parameterId: item.slice(0, eq).trim(), expression: item.slice(eq + 1).trim() });
  }
  return result;
}

export function emptyParamProblem(params: ParamInput[]): string {
  if (params.length === 0) return "Insert requires named parameter values. Empty parameter lists are refused.";
  const blank = params.filter((p) => p.expression.trim() === "").map((p) => p.parameterId);
  if (blank.length > 0) return `Insert requires a value for every parameter. Empty: ${blank.join(", ")}`;
  return "";
}

// featurespecs lists every custom feature a Feature Studio compiled. An empty list means it did not compile.
export function noCompiledFeatureError(featureType: string): string {
  return `The Feature Studio compiled no custom feature (featurespecs lists nothing), so ${featureType} has a FeatureScript compile error. Inserting it fails with 409 "The change would result in the feature list becoming invalid". Check the defineFeature declaration: it must read 'export const <name> = defineFeature(function(context is Context, id is Id, definition is map) precondition { ... } { ... });' and end with '});'. Fix feature.fs, then write-fs --fs.`;
}

function explainInsertError(error: unknown): string {
  const text = errText(error);
  if (/feature list becoming invalid/i.test(text)) {
    return text + " -- Onshape rejects the insert when the Feature Studio did not compile, so the custom feature type does not exist. Check the write-fs compileFeedback and the defineFeature declaration (it must end with '});').";
  }
  return text;
}

export function sourceProblems(source: string): string[] {
  const problems: string[] = [];
  if (!hasDefineFeature(source)) problems.push("FeatureScript must define a custom feature with defineFeature.");
  if (looksBaked(source)) problems.push("FeatureScript must use named defineFeature precondition parameters, not baked dimensions.");
  for (const problem of defineFeatureProblems(source)) problems.push(problem.message);
  return problems;
}

type CustomFeature = {
  featureId: string;
  featureType: string;
  name: string;
  namespace: string;
  featureStudioElementId: string;
  parameters: os.FeatureParameter[];
  status: string;
  notices: string[];
  raw: Record<string, unknown>;
};

export function customFeatures(featuresResponse: Record<string, unknown>): CustomFeature[] {
  const rows = Array.isArray(featuresResponse.features) ? featuresResponse.features.filter(isRecord) : [];
  const states = isRecord(featuresResponse.featureStates) ? featuresResponse.featureStates : {};
  return rows
    .filter((row) => asText(row.namespace) !== "")
    .map((row) => {
      const featureId = asText(row.featureId);
      const namespace = asText(row.namespace);
      const state = isRecord(states[featureId]) ? (states[featureId] as Record<string, unknown>) : {};
      const nsEid = namespace.split("::")[0] ?? "";
      return {
        featureId,
        featureType: asText(row.featureType),
        name: asText(row.name),
        namespace,
        featureStudioElementId: nsEid.startsWith("e") ? nsEid.slice(1) : nsEid,
        parameters: os.insertedFeatureParameters(row),
        status: asText(state.featureStatus).toUpperCase(),
        notices: os.featureStateNotices(state),
        raw: row,
      };
    });
}

export function summarizeSpecs(specs: unknown): { available: boolean; features: { featureType: string; parameters: string[] }[] } {
  if (!isRecord(specs) || !Array.isArray(specs.featureSpecs)) return { available: false, features: [] };
  const features = specs.featureSpecs.filter(isRecord).map((spec) => {
    const params = Array.isArray(spec.parameters) ? spec.parameters : Array.isArray(spec.allParameters) ? spec.allParameters : [];
    return {
      featureType: asText(spec.featureType),
      parameters: params.filter(isRecord).map((p) => asText(p.parameterId)).filter((p) => p !== ""),
    };
  });
  return { available: true, features };
}

// ---------- shared resolution ----------

type Target = { documentId: string; workspaceId: string };

async function target(args: Args): Promise<Target> {
  const doc = str(args, "doc", true);
  const ref = parseDocRef(doc);
  let workspaceId = str(args, "workspace") || ref.workspaceId;
  if (workspaceId === "") {
    const document = await os.getDocument(ref.documentId);
    workspaceId = asText(isRecord(document.defaultWorkspace) ? document.defaultWorkspace.id : "");
    if (workspaceId === "") throw new KitError(`Could not resolve the default workspace of ${ref.documentId}. Pass --workspace.`);
  }
  return { documentId: ref.documentId, workspaceId };
}

async function runDir(args: Args): Promise<string> {
  const run = str(args, "run") || new Date().toISOString().replace(/[:.]/g, "-");
  if (!/^[A-Za-z0-9._-]+$/.test(run)) throw new KitError("--run may only contain letters, digits, dot, dash, underscore.");
  const dir = path.join(RUNS_DIR, run);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function saveEvidence(args: Args, name: string, value: unknown): Promise<string> {
  const dir = await runDir(args);
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${name}.json`);
  await writeFile(file, JSON.stringify(value, null, 2) + "\n");
  return file;
}

function pickPartStudio(elements: Record<string, unknown>[], documentId: string, wanted = "") {
  const studios = elements.filter((e) => asText(e.elementType).toUpperCase() === "PARTSTUDIO");
  if (studios.length === 0) throw new KitError("No Part Studio found in document " + documentId);
  const chosen = (wanted && studios.find((e) => os.elementIdOf(e) === wanted)) || studios.find((e) => asText(e.name) === "Part Studio 1") || studios[0];
  return { elementId: os.elementIdOf(chosen), name: asText(chosen.name) };
}

async function describeDocument(t: Target) {
  const elements = await os.listWorkspaceElements(t.documentId, t.workspaceId);
  const partStudio = pickPartStudio(elements, t.documentId, str(ARGS, "part-studio"));
  const featureStudios = elements
    .filter((e) => asText(e.elementType).toUpperCase() === "FEATURESTUDIO")
    .map((e) => ({ elementId: os.elementIdOf(e), name: asText(e.name) }));
  const features = customFeatures(await os.getPartStudioFeatures(t.documentId, t.workspaceId, partStudio.elementId));
  return {
    elements,
    partStudioElementId: partStudio.elementId,
    featureStudios,
    insertedCustomFeatures: features.map(({ raw, ...rest }) => rest),
  };
}

let ARGS: Args = { _: [] };

// ---------- commands ----------

async function cmdStatus() {
  const keys = os.keysPresent();
  const result: Record<string, unknown> = {
    ok: false,
    accessKeyPresent: keys.accessKey,
    secretKeyPresent: keys.secretKey,
    baseUrl: os.BASE_URL,
    sandboxFolder: os.SANDBOX_FOLDER,
    sandboxFolderId: "",
    error: "",
  };
  if (!keys.accessKey || !keys.secretKey) {
    result.error = "Onshape REST credentials are not configured.";
    return result;
  }
  try {
    result.sandboxFolderId = await os.resolveSandboxFolderId();
    result.ok = true;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

async function cmdCreate(args: Args) {
  const name = str(args, "name", true);
  const folderId = await os.resolveSandboxFolderId();
  const created = await os.createDocument(name, folderId);
  const studio = await os.findPartStudio(created.documentId, created.workspaceId);
  return { ok: true, ...created, partStudioElementId: studio.elementId, folder: os.SANDBOX_FOLDER };
}

async function cmdOpen(args: Args) {
  const t = await target(args);
  const gate = await os.assertSandboxDocument(t.documentId);
  const described = await describeDocument(t);
  return {
    ok: gate.ok,
    documentId: t.documentId,
    workspaceId: t.workspaceId,
    documentUrl: os.documentUrl(t.documentId, t.workspaceId),
    documentName: gate.documentName,
    sandbox: gate.ok,
    sandboxError: gate.error,
    partStudioElementId: described.partStudioElementId,
    featureStudios: described.featureStudios,
    insertedCustomFeatures: described.insertedCustomFeatures,
  };
}

async function cmdLintFs(args: Args) {
  const file = str(args, "file", true);
  const raw = await readFile(file, "utf8");
  const source = sanitizeFeatureScriptExport(raw);
  const localCheck = checkFeatureScriptSource(source);
  const guardErrors = sourceProblems(source);
  const ok = localCheck.ok && guardErrors.length === 0;
  return {
    ok,
    file,
    featureType: safeFeatureType(source),
    parameters: namedParameters(source),
    pinnedVersion: PINNED_FS_VERSION,
    checkerAvailable: localCheck.checkerAvailable,
    ...(localCheck.checkerError ? { checkerError: localCheck.checkerError } : {}),
    errors: localCheck.errors,
    guardErrors,
    warnings: localCheck.warnings,
    durationMs: localCheck.durationMs,
  };
}

async function cmdWriteFs(args: Args) {
  const file = str(args, "file", true);
  const raw = await readFile(file, "utf8");
  const source = sanitizeFeatureScriptExport(raw);
  const localCheck = checkFeatureScriptSource(source);
  const problems = sourceProblems(source);
  const featureType = safeFeatureType(source);
  if (!localCheck.ok || problems.length > 0) {
    return {
      ok: false,
      refused: true,
      needsUser: false,
      stage: "validate",
      elementId: str(args, "fs"),
      featureType,
      parameters: namedParameters(source),
      pinnedVersion: PINNED_FS_VERSION,
      localCheck,
      errors: [...localCheck.errors.map(formatFsDiagnostic), ...problems],
    };
  }
  const t = await target(args);
  await os.requireSandboxDocument(t.documentId);
  const documentUrl = os.documentUrl(t.documentId, t.workspaceId);

  let elementId = str(args, "fs");
  let created = false;
  if (elementId === "") {
    const elements = await os.listWorkspaceElements(t.documentId, t.workspaceId);
    const existing = elements.filter((e) => asText(e.elementType).toUpperCase() === "FEATURESTUDIO");
    if (existing.length > 0 && args["new-fs"] !== true) {
      return {
        ok: false,
        refused: true,
        needsUser: false,
        elementId: "",
        featureType,
        existingFeatureStudios: existing.map((e) => ({ elementId: os.elementIdOf(e), name: asText(e.name) })),
        errors: ["This document already has a Feature Studio. Pass --fs <elementId> to update it, or --new-fs to add another."],
      };
    }
    elementId = await os.createFeatureStudio(t.documentId, t.workspaceId, featureStudioName(featureType));
    created = true;
  }

  const before = await os.getFeatureStudio(t.documentId, t.workspaceId, elementId);
  const written = normalizeFeatureScriptVersion(source, PINNED_FS_VERSION);
  await os.putFeatureStudio(t.documentId, t.workspaceId, elementId, written);
  const after = await os.getFeatureStudio(t.documentId, t.workspaceId, elementId);
  const errors: string[] = [];
  if (after.contents.trim() === "") errors.push("Feature Studio source could not be re-read after the write.");
  else if (after.contents.trim() !== written.trim()) errors.push("Feature Studio source read back differs from what was written.");

  let specs = { available: false, features: [] as { featureType: string; parameters: string[] }[] };
  let specsError = "";
  try {
    specs = summarizeSpecs(await os.getFeatureStudioSpecs(t.documentId, t.workspaceId, elementId));
  } catch (error) {
    specsError = error instanceof Error ? error.message : String(error);
  }
  const compiledFeature = specs.features.find((f) => f.featureType === featureType) ?? null;
  let compileFailed = false;
  if (specs.available && specs.features.length === 0) {
    compileFailed = true;
    errors.push(noCompiledFeatureError(featureType));
  } else if (specs.available && !compiledFeature) {
    compileFailed = true;
    errors.push(`featurespecs does not list ${featureType}; listed: ${specs.features.map((f) => f.featureType).join(", ")}`);
  }
  const compileFeedback = !specs.available
    ? "unavailable: featurespecs did not answer; rely on insert/update-feature status and notices"
    : specs.features.length === 0
      ? "compile error: featurespecs lists no features, so the Feature Studio did not compile"
      : compiledFeature
        ? "featurespecs lists the feature"
        : "featurespecs does not list the feature";

  return {
    ok: errors.length === 0,
    ...(compileFailed
      ? {
          needsUser: true,
          stage: "write-fs",
          handoffReason: "Local syntax and semantic checks passed, but Onshape did not compile the Feature Studio. Stop and ask Benson to inspect the Feature Studio in Onshape.",
        }
      : { needsUser: false }),
    documentId: t.documentId,
    workspaceId: t.workspaceId,
    documentUrl,
    elementId,
    created,
    featureType,
    pinnedVersion: PINNED_FS_VERSION,
    libraryVersion: after.libraryVersion ?? before.libraryVersion,
    parameters: namedParameters(after.contents || written),
    compiledParameters: compiledFeature?.parameters ?? [],
    compileFeedback,
    specsError,
    localCheck,
    errors,
    next: created ? "insert" : "update-feature (the inserted feature must point at the new Feature Studio microversion)",
  };
}
async function resolveFeatureStudio(t: Target, args: Args, described: Awaited<ReturnType<typeof describeDocument>>): Promise<string> {
  const given = str(args, "fs");
  if (given !== "") return given;
  if (described.featureStudios.length === 1) return described.featureStudios[0].elementId;
  throw new KitError(`Pass --fs <featureStudioElementId>. Feature Studios in this document: ${JSON.stringify(described.featureStudios)}`);
}

async function currentNamespace(t: Target, fsId: string): Promise<string> {
  const mv = os.featureStudioMicroversion(await os.listWorkspaceElements(t.documentId, t.workspaceId), fsId);
  if (!mv) throw new KitError("Could not resolve the Feature Studio element microversion for the custom feature namespace.");
  return os.sameDocFeatureStudioNamespace(fsId, mv);
}

function featureResult(result: unknown, fallbackNamespace: string) {
  const feature = isRecord(result) && isRecord(result.feature) ? result.feature : {};
  const state = isRecord(result) && isRecord(result.featureState) ? result.featureState : {};
  return {
    featureId: asText(feature.featureId),
    namespace: asText(feature.namespace) || fallbackNamespace,
    featureStatus: asText(state.featureStatus).toUpperCase() || null,
    notices: os.featureStateNotices(state),
  };
}

async function refreshStatus(t: Target, partStudio: string, featureId: string) {
  const found = customFeatures(await os.getPartStudioFeatures(t.documentId, t.workspaceId, partStudio)).find((f) => f.featureId === featureId);
  return found ? { status: found.status, notices: found.notices, parameters: found.parameters } : null;
}

async function cmdInsert(args: Args) {
  const params = parseParams(args, str(args, "params"));
  const empty = emptyParamProblem(params);
  if (empty) return { ok: false, refused: true, needsUser: false, errors: [empty] };
  const t = await target(args);
  await os.requireSandboxDocument(t.documentId);
  const documentUrl = os.documentUrl(t.documentId, t.workspaceId);
  const described = await describeDocument(t);
  const fsId = await resolveFeatureStudio(t, args, described);
  const already = described.insertedCustomFeatures.filter((f) => f.featureStudioElementId === fsId);
  if (already.length > 0) {
    return {
      ok: false,
      refused: true,
      needsUser: false,
      featureId: already[0].featureId,
      errors: [`Feature Studio ${fsId} is already inserted as ${already[0].featureId}. Use update-feature instead of stacking a duplicate.`],
    };
  }
  const source = (await os.getFeatureStudio(t.documentId, t.workspaceId, fsId)).contents;
  const featureType = str(args, "feature-type") || safeFeatureType(source);
  const namespace = await currentNamespace(t, fsId);
  const partStudio = described.partStudioElementId;
  const body = os.customFeatureBody({ featureType, name: str(args, "name") || `${featureType} 1`, namespace, parameters: params });
  let response: unknown;
  try {
    response = await os.api("POST", `/api/partstudios/d/${t.documentId}/w/${t.workspaceId}/e/${partStudio}/features`, { jsonBody: body });
  } catch (error) {
    return {
      ok: false,
      needsUser: true,
      stage: "insert",
      documentId: t.documentId,
      workspaceId: t.workspaceId,
      documentUrl,
      partStudioElementId: partStudio,
      featureStudioElementId: fsId,
      featureType,
      featureStatus: null,
      handoffReason: "FeatureScript passed local checks and was committed, but Onshape rejected inserting the feature. Stop and ask Benson to inspect the document in Onshape.",
      errors: [explainInsertError(error)],
    };
  }
  const immediate = featureResult(response, namespace);
  const live = immediate.featureId ? await refreshStatus(t, partStudio, immediate.featureId) : null;
  const status = live?.status || immediate.featureStatus || "";
  const ok = immediate.featureId !== "" && status === "OK";
  return {
    ok,
    needsUser: !ok,
    ...(!ok
      ? {
          stage: "insert",
          handoffReason: "FeatureScript passed local checks and was committed, but the inserted feature did not regenerate OK in Onshape. Stop and ask Benson to inspect the Part Studio in Onshape.",
        }
      : {}),
    documentId: t.documentId,
    workspaceId: t.workspaceId,
    documentUrl,
    partStudioElementId: partStudio,
    featureStudioElementId: fsId,
    featureType,
    featureId: immediate.featureId,
    featureStatus: status || null,
    notices: [...new Set([...immediate.notices, ...(live?.notices ?? [])])],
    parameters: live?.parameters ?? params,
  };
}
async function cmdUpdateFeature(args: Args) {
  const t = await target(args);
  await os.requireSandboxDocument(t.documentId);
  const documentUrl = os.documentUrl(t.documentId, t.workspaceId);
  const described = await describeDocument(t);
  const wantedId = str(args, "feature-id");
  const candidates = wantedId
    ? described.insertedCustomFeatures.filter((f) => f.featureId === wantedId)
    : described.insertedCustomFeatures;
  if (candidates.length !== 1) {
    throw new KitError(`Pass --feature-id. Inserted custom features: ${JSON.stringify(described.insertedCustomFeatures.map((f) => ({ featureId: f.featureId, name: f.name, featureStudioElementId: f.featureStudioElementId })))}`);
  }
  const current = candidates[0];
  const fsId = str(args, "fs") || current.featureStudioElementId;
  const given = parseParams(args, str(args, "params"));
  const merged = new Map<string, os.FeatureParameter>();
  for (const p of current.parameters) merged.set(p.parameterId, p);
  for (const p of given) merged.set(p.parameterId, p);
  const params = [...merged.values()];
  const empty = emptyParamProblem(params);
  if (empty) return { ok: false, refused: true, needsUser: false, errors: [empty] };
  const source = (await os.getFeatureStudio(t.documentId, t.workspaceId, fsId)).contents;
  const featureType = str(args, "feature-type") || safeFeatureType(source) || current.featureType;
  const namespace = await currentNamespace(t, fsId);
  const partStudio = described.partStudioElementId;
  const body = os.customFeatureBody({ featureType, name: str(args, "name") || current.name || `${featureType} 1`, namespace, parameters: params, featureId: current.featureId });
  let response: unknown;
  try {
    response = await os.api(
      "POST",
      `/api/partstudios/d/${t.documentId}/w/${t.workspaceId}/e/${partStudio}/features/featureid/${current.featureId}`,
      { jsonBody: body },
    );
  } catch (error) {
    return {
      ok: false,
      needsUser: true,
      stage: "update-feature",
      documentId: t.documentId,
      workspaceId: t.workspaceId,
      documentUrl,
      partStudioElementId: partStudio,
      featureStudioElementId: fsId,
      featureId: current.featureId,
      featureStatus: null,
      handoffReason: "FeatureScript passed local checks and was committed, but Onshape rejected updating the feature. Stop and ask Benson to inspect the Part Studio in Onshape.",
      errors: [explainInsertError(error)],
    };
  }
  const immediate = featureResult(response, namespace);
  const live = await refreshStatus(t, partStudio, current.featureId);
  const status = live?.status || immediate.featureStatus || "";
  const ok = status === "OK";
  return {
    ok,
    needsUser: !ok,
    ...(!ok
      ? {
          stage: "update-feature",
          handoffReason: "FeatureScript passed local checks and was committed, but the updated feature did not regenerate OK in Onshape. Stop and ask Benson to inspect the Part Studio in Onshape.",
        }
      : {}),
    documentId: t.documentId,
    workspaceId: t.workspaceId,
    documentUrl,
    partStudioElementId: partStudio,
    featureStudioElementId: fsId,
    featureId: current.featureId,
    previousNamespace: current.namespace,
    namespace,
    featureStatus: status || null,
    notices: [...new Set([...immediate.notices, ...(live?.notices ?? [])])],
    parameters: live?.parameters ?? params,
  };
}
async function liveCheck(args: Args) {
  const t = await target(args);
  const gate = await os.assertSandboxDocument(t.documentId);
  const described = await describeDocument(t);
  const fsId = await resolveFeatureStudio(t, args, described);
  const gaps: string[] = [];
  const renderGaps: string[] = [];
  const addRenderGap = (msg: string) => {
    renderGaps.push(msg);
    gaps.push(msg);
  };
  if (!gate.ok) gaps.push(gate.error);
  const source = (await os.getFeatureStudio(t.documentId, t.workspaceId, fsId)).contents;
  if (source.trim() === "") gaps.push("Feature Studio source could not be re-read.");
  if (source.trim() !== "" && !hasDefineFeature(source)) gaps.push("Feature Studio source has no defineFeature.");
  if (source.trim() !== "" && looksBaked(source)) gaps.push("Feature Studio source bakes dimensions instead of named parameters.");
  const params = namedParameters(source);
  for (const unused of unusedNamedParameters(source)) gaps.push(`Named parameter ${unused} is declared but not used in the feature body.`);
  const expected = [...list(args, "expect"), ...str(args, "expected").split(",")].map((s) => s.trim()).filter((s) => s !== "");
  for (const name of expected) if (!params.includes(name)) gaps.push(`Named parameter ${name} is missing from Feature Studio source.`);

  const inserted = described.insertedCustomFeatures.filter((f) => f.featureStudioElementId === fsId);
  const currentMv = os.featureStudioMicroversion(described.elements, fsId);
  let feature: (typeof inserted)[number] | null = inserted[0] ?? null;
  if (!feature) addRenderGap("Feature Studio was created but the custom feature is not inserted in the Part Studio.");
  if (inserted.length > 1) gaps.push(`The custom feature is inserted ${inserted.length} times; duplicates are stacked.`);
  if (feature) {
    if (feature.status !== "" && feature.status !== "OK") addRenderGap(`Feature status is ${feature.status}.`);
    if (feature.status === "") addRenderGap("Feature status could not be read.");
    if (feature.parameters.length === 0) gaps.push("Inserted feature has no parameter values.");
    for (const p of params) if (!feature.parameters.some((row) => row.parameterId === p)) gaps.push(`Inserted feature is missing parameter ${p}.`);
    const insertedMv = feature.namespace.split("::")[1] ?? "";
    if (currentMv && insertedMv && insertedMv.replace(/^m/, "") !== currentMv.replace(/^m/, "")) {
      gaps.push("Inserted feature points at an older Feature Studio version. Run update-feature.");
    }
  }
  let specs = { available: false, features: [] as { featureType: string; parameters: string[] }[] };
  try {
    specs = summarizeSpecs(await os.getFeatureStudioSpecs(t.documentId, t.workspaceId, fsId));
  } catch {
    // optional feedback
  }
  const studios = await os.api("GET", `/api/partstudios/d/${t.documentId}/w/${t.workspaceId}/e/${described.partStudioElementId}/bodydetails`).catch(() => null);
  const bodyCount = isRecord(studios) && Array.isArray(studios.bodies) ? studios.bodies.length : null;
  if (bodyCount === 0) addRenderGap("The Part Studio has no bodies.");
  if (bodyCount !== null && bodyCount > 1 && args["allow-multiple-bodies"] !== true) {
    addRenderGap(`The Part Studio has ${bodyCount} bodies instead of 1 (pass --allow-multiple-bodies if intentional).`);
  }

  const needsUser = renderGaps.length > 0;
  return {
    ok: gaps.length === 0,
    needsUser,
    ...(needsUser
      ? {
          stage: "check",
          handoffReason: "FeatureScript passed local checks and was committed, but Onshape failed to regenerate a valid solid body. Stop and ask Benson to inspect the Part Studio in Onshape.",
        }
      : {}),
    documentId: t.documentId,
    workspaceId: t.workspaceId,
    documentUrl: os.documentUrl(t.documentId, t.workspaceId),
    documentName: gate.documentName,
    sandboxFolderId: gate.folderId,
    partStudioElementId: described.partStudioElementId,
    featureStudioElementId: fsId,
    featureStudios: described.featureStudios,
    insertedCustomFeatures: described.insertedCustomFeatures,
    sandbox: gate.ok,
    sandboxError: gate.error,
    sourceParameters: params,
    feature: feature ? { featureId: feature.featureId, featureType: feature.featureType, status: feature.status, notices: feature.notices, parameters: feature.parameters, namespace: feature.namespace } : null,
    featureStatus: feature?.status || null,
    insertedCount: inserted.length,
    bodyCount,
    compiledFeatures: specs.available ? specs.features : null,
    source,
    renderGaps,
    gaps,
  };
}
async function cmdCheck(args: Args) {
  const reference = str(args, "compare-reference") || str(args, "reference");
  const result = await liveCheck(args);
  let comparison: Record<string, unknown> | undefined;
  if (reference !== "") {
    const t = { documentId: asText(result.documentId), workspaceId: asText(result.workspaceId) };
    comparison = await compareLive(args, t, asText(result.partStudioElementId), reference);
  }
  const ok = result.ok === true && (comparison === undefined || comparison.ok !== false);
  const merged = { ...result, ok, ...(comparison ? { comparison } : {}) };
  const evidence = await saveEvidence(args, "check", merged);
  return { ...merged, evidence };
}

// ---------- STEP measurement ----------

function measureStep(file: string): { packet: Record<string, unknown> | null; reason: string } {
  const py = spawnSync(CADQUERY_PYTHON, [MEASURE_STEP, file], { encoding: "utf8", timeout: 300_000 });
  if (py.error || py.status === null) return { packet: null, reason: "CadQuery is unavailable" };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(py.stdout);
  } catch {
    parsed = null;
  }
  if (py.status === 0 && isRecord(parsed) && parsed.ok === true) return { packet: parsed, reason: "" };
  const reason = isRecord(parsed) ? asText(parsed.reason) : "";
  if (reason === "no-solid") return { packet: null, reason: "the STEP file has no solid" };
  return { packet: null, reason: "CadQuery could not measure the file" + (reason ? " (" + reason + ")" : "") };
}

async function textSummary(file: string): Promise<Record<string, unknown>> {
  const summary = summarizeStepBytes(await readFile(file), path.basename(file));
  return JSON.parse(summaryToPromptJson(summary)) as Record<string, unknown>;
}

async function cmdSummarizeStep(args: Args) {
  const file = str(args, "file") || args._[1] || "";
  if (file === "") throw new KitError("Missing --file <path.step>");
  const info = await stat(file).catch(() => null);
  if (!info || !info.isFile()) return { ok: false, error: `STEP file not found: ${file}` };
  if (info.size > MAX_STEP_BYTES) return { ok: false, error: `STEP file exceeds ${MAX_STEP_BYTES} bytes.` };
  const bytes = await readFile(file);
  if (!looksLikeStep(bytes) && !/\.(step|stp)$/i.test(file)) return { ok: false, error: "File does not look like STEP." };
  const measured = measureStep(file);
  if (measured.packet) return { ok: true, filename: path.basename(file), ...measured.packet };
  const summary = summarizeStepBytes(bytes, path.basename(file));
  return {
    ok: true,
    filename: summary.filename,
    reader: "text",
    fallbackReason: measured.reason,
    outputUnits: summary.output_units,
    summary: JSON.parse(summaryToPromptJson(summary)),
    note: "Text summary only: bounding boxes can include STEP reference points, and holes have no centers. Treat sizes as hints.",
  };
}

async function cmdShadedView(args: Args) {
  const t = await target(args);
  await os.requireSandboxDocument(t.documentId);
  const studio = await os.findPartStudio(t.documentId, t.workspaceId, str(args, "part-studio"));
  const views = (str(args, "views") || "isometric,front,top").split(",").map((v) => v.trim()).filter(Boolean);
  const dir = await runDir(args);
  const files: string[] = [];
  for (const view of views) {
    const data = await os.api("GET", `/api/partstudios/d/${t.documentId}/w/${t.workspaceId}/e/${studio.elementId}/shadedviews`, {
      params: { viewMatrix: view, outputWidth: 800, outputHeight: 600, pixelSize: 0 },
    });
    const images = isRecord(data) && Array.isArray(data.images) ? data.images.flat() : [];
    const first = images.find((x) => typeof x === "string") as string | undefined;
    if (!first) throw new KitError(`No shaded view image returned for ${view}.`);
    const file = path.join(dir, `shaded-${view}.png`);
    await writeFile(file, Buffer.from(first, "base64"));
    files.push(file);
  }
  return { ok: true, partStudioElementId: studio.elementId, files, note: "Private verification evidence. Do not attach these images to the chat reply." };
}

async function exportStep(t: Target, partStudio: string, destination: string): Promise<void> {
  const started = await os.api("POST", `/api/partstudios/d/${t.documentId}/w/${t.workspaceId}/e/${partStudio}/export/step`, {
    jsonBody: { stepUnit: "MILLIMETER", storeInDocument: false },
  });
  const tid = isRecord(started) ? asText(started.id) : "";
  if (tid === "") throw new KitError("STEP export did not return a translation id.");
  for (let i = 0; i < 60; i++) {
    const info = await os.api("GET", `/api/translations/${tid}`);
    const state = isRecord(info) ? asText(info.requestState).toUpperCase() : "";
    if (state === "DONE") {
      const ids = isRecord(info) && Array.isArray(info.resultExternalDataIds) ? info.resultExternalDataIds.map(asText) : [];
      const resultDoc = (isRecord(info) && asText(info.resultDocumentId)) || t.documentId;
      if (ids.length === 0) throw new KitError("STEP export finished without an external data id.");
      await writeFile(destination, stepFromDownload(await os.apiBytes(`/api/documents/d/${resultDoc}/externaldata/${ids[0]}`)));
      return;
    }
    if (state === "FAILED") throw new KitError(`STEP export failed: ${isRecord(info) ? asText(info.failureReason) : ""}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new KitError("STEP export timed out after 120 s.");
}

async function cmdExportStep(args: Args) {
  const t = await target(args);
  await os.requireSandboxDocument(t.documentId);
  const studio = await os.findPartStudio(t.documentId, t.workspaceId, str(args, "part-studio"));
  const dir = await runDir(args);
  const file = str(args, "out") || path.join(dir, "live-part.step");
  await exportStep(t, studio.elementId, file);
  return { ok: true, file };
}

async function compareFiles(reference: string, live: string, mode: string): Promise<Record<string, unknown>> {
  const py = spawnSync(CADQUERY_PYTHON, [path.join(KIT_DIR, "lib", "compare_step.py"), reference, live, mode], { encoding: "utf8", timeout: 300_000 });
  let result: Record<string, unknown>;
  if (py.status !== 0) {
    const detail = (py.stderr || "") + (py.stdout || "") + (py.error ? String(py.error) : "");
    if (!detail.includes("no solids in " + reference)) throw new KitError("compare_step.py failed: " + detail.slice(-1500));
    // A reference STEP with no solid (some tiny fixtures, such as fixtures/box.step) cannot be compared geometrically.
    // Fall back to the summarize-step measurements; this is not a pass by itself.
    result = {
      ok: null,
      mode,
      comparison: "unavailable",
      reason: "Reference STEP has no solid: " + reference,
      fallback: "summarize-step",
      referenceSummary: await textSummary(reference),
      liveSummary: await textSummary(live),
      note: "Geometry overlap is unavailable. Compare the live envelope and hole sizes in liveSummary against referenceSummary and the request. Not a pass by itself.",
    };
  } else result = JSON.parse(py.stdout);
  const ref = measureStep(reference);
  const liv = measureStep(live);
  if (ref.packet) result.referenceGeometry = ref.packet;
  if (liv.packet) result.liveGeometry = liv.packet;
  return result;
}

function compareMode(args: Args): string {
  const mode = str(args, "mode") || "replicate";
  if (!["replicate", "fit"].includes(mode)) throw new KitError("--mode must be replicate or fit.");
  return mode;
}

async function compareLive(args: Args, t: Target, partStudio: string, reference: string): Promise<Record<string, unknown>> {
  const mode = compareMode(args);
  const live = path.join(await runDir(args), "live-part.step");
  await exportStep(t, partStudio, live);
  const result = await compareFiles(reference, live, mode);
  return { reference, live: live, liveStep: live, exportedFromOnshape: true, ...result };
}

async function cmdCompareStep(args: Args) {
  const reference = str(args, "reference", true);
  let live = str(args, "live");
  let result: Record<string, unknown>;
  let exported = false;
  if (live === "") {
    const t = await target(args);
    await os.requireSandboxDocument(t.documentId);
    const studio = await os.findPartStudio(t.documentId, t.workspaceId, str(args, "part-studio"));
    result = await compareLive(args, t, studio.elementId, reference);
    exported = true;
  } else {
    result = { reference, live, liveStep: live, ...(await compareFiles(reference, live, compareMode(args))) };
  }
  const evidence = await saveEvidence(args, "compare-step", { exportedFromOnshape: exported, ...result });
  return { ...result, evidence };
}

// ---------- build ----------

async function readParamsArg(args: Args): Promise<ParamInput[]> {
  let paramsJson = str(args, "params");
  const paramsFile = str(args, "params-file");
  if (paramsFile !== "") paramsJson = await readFile(paramsFile, "utf8");
  else if (paramsJson !== "" && !/^[[{]/.test(paramsJson)) paramsJson = await readFile(paramsJson, "utf8");
  return parseParams(args, paramsJson);
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function cmdBuild(args: Args) {
  const name = str(args, "name", true);
  const file = str(args, "file", true);
  const reference = str(args, "reference");
  const ids: Record<string, unknown> = {};
  const fail = (stage: string, detail: Record<string, unknown>) => ({ ok: false, stage, ...ids, ...detail });

  // Guards first: nothing is created in Onshape if local FeatureScript checks, parameters, or reference are bad.
  const raw = await readFile(file, "utf8").catch(() => null);
  if (raw === null) return fail("validate", { refused: true, needsUser: false, errors: ["FeatureScript file not found: " + file] });
  const source = sanitizeFeatureScriptExport(raw);
  const localCheck = checkFeatureScriptSource(source);
  const problems: string[] = [...localCheck.errors.map(formatFsDiagnostic), ...sourceProblems(source)];
  let params: ParamInput[] = [];
  try {
    params = await readParamsArg(args);
  } catch (error) {
    problems.push(errText(error));
  }
  const empty = emptyParamProblem(params);
  if (empty) problems.push(empty);
  if (reference !== "") {
    const info = await stat(reference).catch(() => null);
    if (!info || !info.isFile()) problems.push("Reference STEP not found: " + reference);
    compareMode(args);
  }
  const run = str(args, "run");
  if (run !== "" && !/^[A-Za-z0-9._-]+$/.test(run)) problems.push("--run may only contain letters, digits, dot, dash, underscore.");
  if (!localCheck.ok || problems.length > 0) {
    return fail("validate", { refused: true, needsUser: false, localCheck, errors: problems });
  }

  const keys = os.keysPresent();
  if (!keys.accessKey || !keys.secretKey) return fail("status", { needsUser: false, error: "Onshape REST credentials are not configured." });
  let folderId = "";
  try {
    folderId = await os.resolveSandboxFolderId();
  } catch (error) {
    return fail("status", { needsUser: false, error: errText(error) });
  }

  let created;
  try {
    created = await os.createDocument(name, folderId);
  } catch (error) {
    return fail("create", { needsUser: false, error: errText(error) });
  }
  const t = { documentId: created.documentId, workspaceId: created.workspaceId };
  Object.assign(ids, { documentId: t.documentId, workspaceId: t.workspaceId, documentUrl: os.documentUrl(t.documentId, t.workspaceId) });

  let partStudio = "";
  try {
    partStudio = pickPartStudio(await os.listWorkspaceElements(t.documentId, t.workspaceId), t.documentId, str(args, "part-studio")).elementId;
  } catch (error) {
    return fail("create", { needsUser: false, error: errText(error) });
  }
  ids.partStudioElementId = partStudio;

  const featureType = safeFeatureType(source);
  let fsId = "";
  try {
    fsId = await os.createFeatureStudio(t.documentId, t.workspaceId, featureStudioName(featureType));
    ids.featureStudioElementId = fsId;
    await os.getFeatureStudio(t.documentId, t.workspaceId, fsId);
    const written = normalizeFeatureScriptVersion(source, PINNED_FS_VERSION);
    await os.putFeatureStudio(t.documentId, t.workspaceId, fsId, written);
    const after = await os.getFeatureStudio(t.documentId, t.workspaceId, fsId);
    if (after.contents.trim() === "") return fail("write-fs", { needsUser: true, handoffReason: "Feature Studio source could not be re-read after writing.", errors: ["Feature Studio source could not be re-read after the write."] });
    if (after.contents.trim() !== written.trim()) return fail("write-fs", { needsUser: true, handoffReason: "Feature Studio source read back differs from what was written.", errors: ["Feature Studio source read back differs from what was written."] });
    let specs = { available: false, features: [] as { featureType: string; parameters: string[] }[] };
    try {
      specs = summarizeSpecs(await os.getFeatureStudioSpecs(t.documentId, t.workspaceId, fsId));
    } catch {
      // optional feedback
    }
    if (specs.available && specs.features.length === 0) {
      return fail("write-fs", {
        needsUser: true,
        pinnedVersion: PINNED_FS_VERSION,
        handoffReason: "Local syntax and semantic checks passed, but Onshape did not compile the Feature Studio. Stop and ask Benson to inspect the Feature Studio in Onshape.",
        errors: [noCompiledFeatureError(featureType)],
      });
    }
    if (specs.available && !specs.features.some((f) => f.featureType === featureType)) {
      return fail("write-fs", {
        needsUser: true,
        pinnedVersion: PINNED_FS_VERSION,
        handoffReason: "Local syntax and semantic checks passed, but Onshape did not expose the expected custom feature. Stop and ask Benson to inspect the Feature Studio in Onshape.",
        errors: ["featurespecs does not list " + featureType],
      });
    }
  } catch (error) {
    return fail("write-fs", { needsUser: true, handoffReason: "Onshape rejected writing the Feature Studio after local checks passed.", error: errText(error) });
  }

  try {
    const elements = await os.listWorkspaceElements(t.documentId, t.workspaceId);
    const mv = os.featureStudioMicroversion(elements, fsId);
    if (!mv) return fail("insert", { needsUser: true, handoffReason: "Could not resolve the Feature Studio microversion.", errors: ["Could not resolve the Feature Studio element microversion."] });
    const namespace = os.sameDocFeatureStudioNamespace(fsId, mv);
    const body = os.customFeatureBody({ featureType, name: featureType + " 1", namespace, parameters: params });
    const response = await os.api("POST", "/api/partstudios/d/" + t.documentId + "/w/" + t.workspaceId + "/e/" + partStudio + "/features", { jsonBody: body });
    const immediate = featureResult(response, namespace);
    if (immediate.featureId !== "") ids.featureId = immediate.featureId;
    const live = immediate.featureId ? await refreshStatus(t, partStudio, immediate.featureId) : null;
    const status = live?.status || immediate.featureStatus || "";
    const notices = [...new Set([...immediate.notices, ...(live?.notices ?? [])])];
    if (immediate.featureId === "" || status !== "OK") {
      return fail("insert", {
        needsUser: true,
        pinnedVersion: PINNED_FS_VERSION,
        featureStatus: status || null,
        notices,
        handoffReason: "FeatureScript passed local checks and was committed, but Onshape failed to regenerate the inserted feature. Stop and ask Benson to inspect the Part Studio in Onshape.",
        errors: ["Inserted feature did not regenerate OK in Onshape."],
      });
    }
  } catch (error) {
    return fail("insert", {
      needsUser: true,
      pinnedVersion: PINNED_FS_VERSION,
      featureStatus: null,
      handoffReason: "FeatureScript passed local checks and was committed, but Onshape rejected inserting the feature. Stop and ask Benson to inspect the document in Onshape.",
      error: explainInsertError(error),
    });
  }

  let check: Record<string, unknown>;
  try {
    check = await liveCheck({ ...args, doc: ids.documentUrl as string });
  } catch (error) {
    return fail("check", { needsUser: false, error: errText(error) });
  }
  const checkEvidence = await saveEvidence(args, "check", check);
  if (check.ok !== true) {
    return fail("check", {
      needsUser: check.needsUser === true,
      ...(check.needsUser === true
        ? {
            featureStatus: check.featureStatus ?? null,
            bodyCount: check.bodyCount ?? null,
            handoffReason: check.handoffReason ?? "Onshape failed to regenerate a valid solid body. Stop and ask Benson to inspect the Part Studio in Onshape.",
          }
        : {}),
      pinnedVersion: PINNED_FS_VERSION,
      check: { ...check, evidence: checkEvidence },
    });
  }

  if (reference !== "") {
    let comparison: Record<string, unknown>;
    try {
      comparison = await compareLive(args, t, partStudio, reference);
    } catch (error) {
      return fail("compare-step", { needsUser: false, check, error: errText(error) });
    }
    const evidence = await saveEvidence(args, "compare-step", comparison);
    if (comparison.ok === false) return fail("compare-step", { needsUser: false, pinnedVersion: PINNED_FS_VERSION, check, comparison: { ...comparison, evidence } });
    return { ok: true, stage: "done", pinnedVersion: PINNED_FS_VERSION, localCheck, ...ids, check: { ...check, evidence: checkEvidence }, comparison: { ...comparison, evidence } };
  }
  return { ok: true, stage: "done", pinnedVersion: PINNED_FS_VERSION, localCheck, ...ids, check: { ...check, evidence: checkEvidence } };
}
const HELP = {
  usage: "node kit/archimedes.ts <command> [options]",
  commands: {
    status: "Read-only: keys present, AI-Sandbox folder resolves.",
    create: "--name <doc name>. Creates a new document in AI-Sandbox.",
    open: "--doc <url|documentId> [--workspace <wid>]. Loads an existing document and reports whether it is in AI-Sandbox, its Feature Studios, and inserted custom features.",
    "lint-fs": "--file <path.fs>. Runs the local FeatureScript syntax + semantic checker against std (no Onshape calls). Hard errors fail; warnings do not.",
    "write-fs": "--doc <url|id> --file <feature.fs> [--fs <featureStudioElementId>] [--new-fs]. Creates or updates a Feature Studio over REST. Refuses baked dimensions and missing defineFeature. An unused named parameter is not refused here; check reports it.",
    insert: "--doc <url|id> [--fs <id>] (--params '<json>' | --param name=expr ...). Inserts the custom feature once. Refuses empty values and duplicates.",
    "update-feature": "--doc <url|id> [--feature-id <fid>] [--fs <id>] [--params '<json>' | --param name=expr ...]. Replaces the inserted feature in place, re-pointing it at the current Feature Studio version. Omitted params keep their current values.",
    build: "--name <doc name> --file <feature.fs> (--params '<json>' | --params <file.json> | --params-file <file.json> | --param name=expr ...) [--reference <original.step>] [--mode replicate|fit] [--run <id>]. New part in one call: validates first, creates the AI-Sandbox document, writes FeatureScript, inserts, then runs check (and compare-step when --reference is given). On failure returns the stage and the ids so the part can be fixed in place.",
    check: "--doc <url|id> [--fs <id>] [--expect name ...] [--compare-reference <original.step> [--mode replicate|fit]] [--run <id>]. The verification pass: sandbox parent, document name, Feature Studios, inserted features, source parameters, insert, status, stale namespace, bodies, and optionally the STEP comparison. Saves evidence.",
    "summarize-step": "--file <path.step>. Compact inch geometry packet measured from the solid with CadQuery; falls back to the text parser.",
    "shaded-view": "--doc <url|id> [--views isometric,front,top] [--run <id>]. Saves shaded views to the run folder for private verification.",
    "export-step": "--doc <url|id> [--run <id>] [--out <file>]. Exports the live Part Studio to STEP.",
    "compare-step": "--reference <file.step> (--doc <url|id> | --live <file.step>) [--mode replicate|fit] [--run <id>]. CadQuery geometry comparison. Also returns referenceGeometry and liveGeometry from the STEP reader, liveStep is the exported STEP path; live stays the live shape's solids, volume, and bounding box.",
  },
  params: "--params accepts {\"length\": \"2 in\"} or [{\"parameterId\": \"length\", \"expression\": \"2 in\"}]. --param name=expr may repeat.",
  output: "JSON on stdout. Exit 0 when ok is true, 1 otherwise.",
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  ARGS = args;
  const command = args._[0] ?? "help";
  if (command === "help" || args.help === true) {
    out(HELP);
    return 0;
  }
  const table: Record<string, (a: Args) => Promise<Record<string, unknown>>> = {
    status: cmdStatus,
    create: cmdCreate,
    open: cmdOpen,
    "lint-fs": cmdLintFs,
    "write-fs": cmdWriteFs,
    insert: cmdInsert,
    "update-feature": cmdUpdateFeature,
    check: cmdCheck,
    build: cmdBuild,
    "summarize-step": cmdSummarizeStep,
    "shaded-view": cmdShadedView,
    "export-step": cmdExportStep,
    "compare-step": cmdCompareStep,
  };
  const fn = table[command];
  if (!fn) {
    out({ ok: false, error: `Unknown command: ${command}`, commands: Object.keys(HELP.commands) });
    return 1;
  }
  try {
    const result = await fn(args);
    out(result);
    return result.ok === false ? 1 : 0;
  } catch (error) {
    out({ ok: false, command, error: explainInsertError(error) });
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  process.exitCode = await main();
}
