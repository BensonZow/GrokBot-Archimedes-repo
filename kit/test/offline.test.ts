// Offline tests. Run: node --test test/offline.test.ts
// Onshape commands run against test/mock-onshape.ts, never the live API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { looksBaked, namedParameters, unusedNamedParameters, normalizeFeatureScriptVersion, safeFeatureType } from "../lib/featurescript-meta.ts";
import { summarizeStepBytes } from "../lib/step-summary.ts";
import { parseDocRef, parseParams, emptyParamProblem, sourceProblems, summarizeSpecs, stepFromDownload } from "../archimedes.ts";

const KIT = path.resolve(new URL("..", import.meta.url).pathname);
const REPO_ROOT = path.resolve(KIT, "..");
const RUNS = path.join(REPO_ROOT, "runs");
const FIXTURES = path.join(KIT, "test/fixtures");

const parameterized = `FeatureScript 2856;
import(path : "onshape/std/geometry.fs", version : "2856.0");
annotation { "Feature Type Name" : "Parametric Box" }
export const parametricBox = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
        isLength(definition.length, LENGTH_BOUNDS);
        isLength(definition.width, LENGTH_BOUNDS);
        isLength(definition.height, LENGTH_BOUNDS);
    }
    {
        fCuboid(context, id, { "corner1" : vector(0, 0, 0) * inch, "corner2" : vector(definition.length, definition.width, definition.height) });
    });
`;
const baked = `FeatureScript 2856;
import(path : "onshape/std/geometry.fs", version : "2856.0");
export const parametricBox = defineFeature(function(context is Context, id is Id, definition is map)
    precondition {}
    { fCuboid(context, id, { "corner1" : vector(0, 0, 0) * inch, "corner2" : vector(2, 1, 0.5) * inch }); });
`;

test("pure: named parameters and baked detection", () => {
  assert.deepEqual(namedParameters(parameterized), ["length", "width", "height"]);
  assert.equal(looksBaked(parameterized), false);
  assert.equal(looksBaked(baked), true);
  assert.deepEqual(unusedNamedParameters(parameterized), []);
  assert.equal(safeFeatureType(parameterized), "parametricBox");
  assert.match(normalizeFeatureScriptVersion("FeatureScript 2000;\nimport(path : \"onshape/std/geometry.fs\", version : \"2000.0\");", 2870), /FeatureScript 2870;[\s\S]*version : "2870.0"/);
});

test("pure: source guards", () => {
  assert.deepEqual(sourceProblems(parameterized), []);
  assert.match(sourceProblems(baked).join(" "), /baked/);
  assert.match(sourceProblems("export const x = 1;").join(" "), /defineFeature/);
});

test("pure: parameter parsing and empty insert guard", () => {
  assert.deepEqual(parseParams({ _: [] }, '{"length":"2 in","width":"1 in"}'), [
    { parameterId: "length", expression: "2 in" },
    { parameterId: "width", expression: "1 in" },
  ]);
  assert.deepEqual(parseParams({ _: [], param: ["height=0.5 in"] }, '[{"parameterId":"length","expression":"2 in"}]'), [
    { parameterId: "length", expression: "2 in" },
    { parameterId: "height", expression: "0.5 in" },
  ]);
  assert.match(emptyParamProblem([]), /Empty parameter lists/);
  assert.match(emptyParamProblem([{ parameterId: "length", expression: "" }]), /Empty: length/);
  assert.equal(emptyParamProblem([{ parameterId: "length", expression: "2 in" }]), "");
});

test("pure: document URL parsing", () => {
  assert.deepEqual(parseDocRef("https://cad.onshape.com/documents/0000000000000000000000d2/w/0000000000000000000000e2/e/0000000000000000000000f2"), {
    documentId: "0000000000000000000000d2",
    workspaceId: "0000000000000000000000e2",
    elementId: "0000000000000000000000f2",
  });
  assert.equal(parseDocRef("0000000000000000000000d2").workspaceId, "");
  assert.throws(() => parseDocRef("https://cad.onshape.com/documents/0000000000000000000000d2/v/0000000000000000000000e2"), /workspace/);
  assert.throws(() => parseDocRef("not a doc"), /Not an Onshape/);
});

test("pure: featurespecs summary tolerates missing data", () => {
  assert.deepEqual(summarizeSpecs(null), { available: false, features: [] });
  assert.deepEqual(summarizeSpecs({ featureSpecs: [] }), { available: true, features: [] });
  assert.deepEqual(summarizeSpecs({ featureSpecs: [{ featureType: "parametricBox", parameters: [{ parameterId: "length" }] }] }), {
    available: true,
    features: [{ featureType: "parametricBox", parameters: ["length"] }],
  });
});

test("summarize-step on fixtures", () => {
  const box = summarizeStepBytes(readFileSync(path.join(FIXTURES, "box.step")), "box.step");
  assert.deepEqual(box.bbox_inch?.size, [2, 1, 0.5]);
  const solid = summarizeStepBytes(readFileSync(path.join(FIXTURES, "box-hole.step")), "box-hole.step");
  assert.equal(solid.output_units, "inch");
  assert.ok(solid.bbox_inch && solid.bbox_inch.size.every((v) => v > 0));
});

// ---------- CLI against the mock ----------

const dir = mkdtempSync(path.join(tmpdir(), "archimedes-kit-"));
const state = path.join(dir, "state.json");
const log = path.join(dir, "log.jsonl");
writeFileSync(state, JSON.stringify({ counter: 1, docs: { cccccccccccccccccccccccc: { name: "outside", parentId: "folder-other", wid: "dddddddddddddddddddddddd", elements: [{ id: "eeeeeeeeeeeeeeeeeeeeeeee", elementType: "PARTSTUDIO", name: "Part Studio 1" }], fs: {}, features: [], mvCounter: 0 } } }));
writeFileSync(log, "");
const fsGood = path.join(dir, "good.fs");
const fsBaked = path.join(dir, "baked.fs");
writeFileSync(fsGood, parameterized);
writeFileSync(fsBaked, baked);

function cli(args: string[], mock = true) {
  const r = spawnSync(process.execPath, [...(mock ? ["--import", path.join(KIT, "test/mock-onshape.ts")] : []), path.join(KIT, "archimedes.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ONSHAPE_ACCESS_KEY: "test-access", ONSHAPE_SECRET_KEY: "test-secret", MOCK_STATE: state, MOCK_LOG: log, MOCK_STEP: path.join(KIT, "test/fixtures/box-hole.step") },
  });
  return { code: r.status, json: JSON.parse(r.stdout) };
}

test("cli: help lists commands", () => {
  const r = cli(["help"], false);
  assert.equal(r.code, 0);
  for (const c of ["status", "create", "open", "lint-fs", "write-fs", "insert", "update-feature", "check", "summarize-step", "compare-step", "shaded-view"]) assert.ok(r.json.commands[c], c);
});

test("cli: guards refuse before any network call", () => {
  const before = readFileSync(log, "utf8");
  const bakedWrite = cli(["write-fs", "--doc", "aaaaaaaaaaaaaaaaaaaaaaaa", "--file", fsBaked], false);
  assert.equal(bakedWrite.json.refused, true);
  const emptyInsert = cli(["insert", "--doc", "aaaaaaaaaaaaaaaaaaaaaaaa"], false);
  assert.equal(emptyInsert.json.refused, true);
  assert.equal(readFileSync(log, "utf8"), before);
});

let doc = "";
let fs = "";

test("mock: create, write, insert, duplicate refusal, check", () => {
  const created = cli(["create", "--name", "box test"]);
  assert.equal(created.json.ok, true);
  doc = created.json.documentUrl;
  const written = cli(["write-fs", "--doc", doc, "--file", fsGood]);
  assert.equal(written.json.ok, true, JSON.stringify(written.json));
  assert.equal(written.json.libraryVersion, 2870);
  fs = written.json.elementId;
  const inserted = cli(["insert", "--doc", doc, "--params", '{"length":"2 in","width":"1 in","height":"0.5 in"}']);
  assert.equal(inserted.json.ok, true, JSON.stringify(inserted.json));
  const dup = cli(["insert", "--doc", doc, "--param", "length=2 in"]);
  assert.equal(dup.json.refused, true);
  const second = cli(["write-fs", "--doc", doc, "--file", fsGood]);
  assert.equal(second.json.refused, true);
  const check = cli(["check", "--doc", doc, "--expect", "length", "--expect", "width", "--expect", "height", "--run", "kit-test"]);
  assert.equal(check.json.ok, true, JSON.stringify(check.json.gaps));
  assert.ok(existsSync(check.json.evidence));
});

test("mock: editing updates in place and repoints the inserted feature", () => {
  const edited = parameterized.replace("isLength(definition.height, LENGTH_BOUNDS);", "isLength(definition.height, LENGTH_BOUNDS);\n        isLength(definition.cornerRadius, LENGTH_BOUNDS);").replace("definition.height) });", "definition.height) });\n        if (definition.cornerRadius > 0 * inch) {}");
  const fsEdited = path.join(dir, "edited.fs");
  writeFileSync(fsEdited, edited);
  const written = cli(["write-fs", "--doc", doc, "--fs", fs, "--file", fsEdited]);
  assert.equal(written.json.ok, true, JSON.stringify(written.json));
  const stale = cli(["check", "--doc", doc, "--run", "kit-test"]);
  assert.equal(stale.json.ok, false);
  assert.match(stale.json.gaps.join(" "), /older Feature Studio version/);
  const updated = cli(["update-feature", "--doc", doc, "--param", "cornerRadius=0.1 in"]);
  assert.equal(updated.json.ok, true, JSON.stringify(updated.json));
  assert.notEqual(updated.json.previousNamespace, updated.json.namespace);
  const check = cli(["check", "--doc", doc, "--expect", "cornerRadius", "--run", "kit-test"]);
  assert.equal(check.json.ok, true, JSON.stringify(check.json.gaps));
  assert.equal(check.json.insertedCount, 1);
  assert.equal(check.json.feature.parameters.length, 4);
});

const unusedParam = parameterized.replace("isLength(definition.height, LENGTH_BOUNDS);", "isLength(definition.height, LENGTH_BOUNDS);\n        isLength(definition.spare, LENGTH_BOUNDS);");

test("unused named parameter is a check-time finding, not a write-fs refusal", () => {
  assert.deepEqual(unusedNamedParameters(unusedParam), ["spare"]);
  assert.deepEqual(sourceProblems(unusedParam), []);
  const fsUnused = path.join(dir, "unused.fs");
  writeFileSync(fsUnused, unusedParam);
  const written = cli(["write-fs", "--doc", doc, "--fs", fs, "--file", fsUnused]);
  assert.equal(written.json.ok, true, JSON.stringify(written.json));
  assert.notEqual(written.json.refused, true);
  const repointed = cli(["update-feature", "--doc", doc]);
  assert.equal(repointed.json.ok, true, JSON.stringify(repointed.json));
  const check = cli(["check", "--doc", doc, "--run", "kit-test"]);
  assert.equal(check.json.ok, false);
  assert.match(check.json.gaps.join(" "), /Named parameter spare is declared but not used/);
  // restore the good source so later tests see a clean part
  assert.equal(cli(["write-fs", "--doc", doc, "--fs", fs, "--file", fsGood]).json.ok, true);
  assert.equal(cli(["update-feature", "--doc", doc]).json.ok, true);
  assert.equal(cli(["check", "--doc", doc, "--run", "kit-test"]).json.ok, true);
});

test("mock: documents outside AI-Sandbox are refused", () => {
  const open = cli(["open", "--doc", "cccccccccccccccccccccccc"]);
  assert.equal(open.json.sandbox, false);
  assert.match(cli(["write-fs", "--doc", "cccccccccccccccccccccccc", "--file", fsGood]).json.error, /not in AI-Sandbox/);
  assert.match(cli(["insert", "--doc", "cccccccccccccccccccccccc", "--param", "length=1 in"]).json.error, /not in AI-Sandbox/);
  assert.match(cli(["update-feature", "--doc", "cccccccccccccccccccccccc"]).json.error, /not in AI-Sandbox/);
});

test("mock: evidence commands and no DELETE", () => {
  const views = cli(["shaded-view", "--doc", doc, "--run", "kit-test"]);
  assert.equal(views.json.files.length, 3);
  const cmp = cli(["compare-step", "--reference", path.join(KIT, "test/fixtures/box-hole-rotated.step"), "--doc", doc, "--run", "kit-test"]);
  assert.equal(cmp.json.ok, true, JSON.stringify(cmp.json));
  assert.equal(cmp.json.iou, 1);
  assert.ok(readdirSync(path.join(RUNS, "kit-test")).length >= 3);
  assert.doesNotMatch(readFileSync(log, "utf8"), /"DELETE"/);
});

test("compare-step: different solids fail replicate", () => {
  const cmp = cli(["compare-step", "--reference", path.join(KIT, "test/fixtures/box-hole.step"), "--live", path.join(KIT, "test/fixtures/box-plain.step"), "--run", "kit-test"], false);
  assert.equal(cmp.json.ok, false);
});

test("compare-step: reference STEP with no solid falls back to summarize-step packets", () => {
  const cmp = cli(["compare-step", "--reference", path.join(FIXTURES, "box.step"), "--live", path.join(KIT, "test/fixtures/box-plain.step"), "--run", "kit-test"], false);
  assert.equal(cmp.code, 0, JSON.stringify(cmp.json));
  assert.equal(cmp.json.ok, null);
  assert.equal(cmp.json.comparison, "unavailable");
  assert.equal(cmp.json.fallback, "summarize-step");
  assert.deepEqual(cmp.json.referenceSummary.bbox_inch.size, [2, 1, 0.5]);
  assert.equal(cmp.json.liveSummary.bbox_inch.size.length, 3);
});

test("stepFromDownload: plain STEP passes through, zip yields its STEP entry", () => {
  const plain = readFileSync(path.join(KIT, "test/fixtures/box-plain.step"));
  assert.equal(Buffer.from(stepFromDownload(plain)).toString("utf8"), plain.toString("utf8"));
  const py = "import io,sys,zipfile\nb=io.BytesIO()\nz=zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED)\nz.write(sys.argv[1],'Part Studio 1 - Part 1.step')\nz.close()\nsys.stdout.buffer.write(b.getvalue())\n";
  const zipped = spawnSync("python3", ["-c", py, path.join(KIT, "test/fixtures/box-plain.step")]);
  assert.equal(zipped.status, 0, zipped.stderr.toString());
  assert.equal(Buffer.from(stepFromDownload(new Uint8Array(zipped.stdout))).toString("utf8"), plain.toString("utf8"));
});

test("mock: space-separated --param name value updates the feature", () => {
  const updated = cli(["update-feature", "--doc", doc, "--param", "height", "0.6 in"]);
  assert.equal(updated.json.ok, true, JSON.stringify(updated.json));
  const height = updated.json.parameters.find((p: { parameterId: string }) => p.parameterId === "height");
  assert.equal(height.expression, "0.6 in");
});

const TMP_RUN = "speed-offline-tmp";

function logLines() {
  return readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
function docCount() {
  return Object.keys(JSON.parse(readFileSync(state, "utf8")).docs).length;
}

test("summarize-step: STEP with no solid falls back to the text parser", () => {
  const r = cli(["summarize-step", "--file", path.join(FIXTURES, "box.step")], false);
  assert.equal(r.code, 0);
  assert.equal(r.json.reader, "text");
  assert.match(r.json.fallbackReason, /no solid/);
  assert.deepEqual(r.json.summary.bbox_inch.size, [2, 1, 0.5]);
});

test("check reports what status and open reported, and can compare in the same call", () => {
  const check = cli(["check", "--doc", doc, "--run", TMP_RUN]);
  assert.equal(check.json.ok, true, JSON.stringify(check.json.gaps));
  assert.equal(check.json.sandbox, true);
  assert.equal(typeof check.json.documentName, "string");
  assert.equal(check.json.sandboxFolderId, "folder-sandbox");
  assert.ok(Array.isArray(check.json.featureStudios) && check.json.featureStudios.length === 1);
  assert.ok(Array.isArray(check.json.insertedCustomFeatures) && check.json.insertedCustomFeatures.length === 1);
  const before = logLines().length;
  const both = cli(["check", "--doc", doc, "--compare-reference", path.join(KIT, "test/fixtures/box-hole-rotated.step"), "--run", TMP_RUN]);
  assert.equal(both.json.ok, true, JSON.stringify(both.json));
  assert.equal(both.json.comparison.ok, true);
  assert.equal(both.json.comparison.liveGeometry.reader, "cadquery");
  assert.ok(existsSync(both.json.comparison.liveStep));
  assert.equal(both.json.comparison.live.solids, 1);
  const exports = logLines().slice(before).filter((l: { path: string }) => l.path.endsWith("/export/step"));
  assert.equal(exports.length, 1);
  const lists = logLines().slice(before).filter((l: { path: string }) => /\/elements$/.test(l.path));
  assert.equal(lists.length, 1, JSON.stringify(lists));
});

test("compare-step attaches reader geometry and keeps the live path", () => {
  const cmp = cli(["compare-step", "--reference", path.join(KIT, "test/fixtures/box-hole.step"), "--live", path.join(KIT, "test/fixtures/box-hole-rotated.step"), "--run", TMP_RUN], false);
  assert.equal(cmp.json.ok, true);
  assert.equal(cmp.json.referenceGeometry.reader, "cadquery");
  assert.equal(cmp.json.liveGeometry.reader, "cadquery");
  assert.ok(cmp.json.referenceGeometry.solids[0].holes.length >= 1);
});

test("mock: build validates before creating, then builds and verifies in one call", () => {
  const docsBefore = docCount();
  const logBefore = readFileSync(log, "utf8");
  const bakedBuild = cli(["build", "--name", "bad", "--file", fsBaked, "--params", '{"length":"2 in"}', "--run", TMP_RUN], false);
  assert.equal(bakedBuild.json.ok, false);
  assert.equal(bakedBuild.json.stage, "validate");
  assert.equal(bakedBuild.json.refused, true);
  const emptyBuild = cli(["build", "--name", "bad", "--file", fsGood, "--run", TMP_RUN], false);
  assert.equal(emptyBuild.json.stage, "validate");
  const missingRef = cli(["build", "--name", "bad", "--file", fsGood, "--params", '{"length":"2 in","width":"1 in","height":"0.5 in"}', "--reference", "/nope.step", "--run", TMP_RUN], false);
  assert.equal(missingRef.json.stage, "validate");
  assert.equal(readFileSync(log, "utf8"), logBefore);
  assert.equal(docCount(), docsBefore);

  const paramsFile = path.join(dir, "params.json");
  writeFileSync(paramsFile, JSON.stringify({ length: "2 in", width: "1 in", height: "0.5 in" }));
  const before = logLines().length;
  const built = cli(["build", "--name", "build ok", "--file", fsGood, "--params", paramsFile, "--reference", path.join(KIT, "test/fixtures/box-hole-rotated.step"), "--run", TMP_RUN]);
  assert.equal(built.code, 0, JSON.stringify(built.json).slice(0, 800));
  assert.equal(built.json.stage, "done");
  assert.ok(built.json.documentUrl && built.json.featureStudioElementId && built.json.featureId);
  assert.equal(built.json.check.ok, true);
  assert.equal(built.json.comparison.ok, true);
  assert.equal(docCount(), docsBefore + 1);
  const calls = logLines().slice(before);
  assert.equal(calls.filter((l: { method: string; path: string }) => l.method === "POST" && l.path.endsWith("/documents")).length, 1);
  assert.equal(calls.filter((l: { path: string }) => l.path.endsWith("/globaltreenodes/magic/1")).length, 2, "folder lookup: once for create, once inside the check's sandbox gate");
});

test("mock: build insert failure returns the stage and ids for an in-place fix", () => {
  const fsErr = path.join(dir, "err.fs");
  writeFileSync(fsErr, parameterized + "\n// SYNTAX_ERROR\n");
  const docsBefore = docCount();
  const failed = cli(["build", "--name", "build fail", "--file", fsErr, "--param", "length=2 in", "--param", "width=1 in", "--param", "height=0.5 in", "--run", TMP_RUN]);
  assert.equal(failed.code, 1);
  assert.equal(failed.json.ok, false);
  assert.equal(failed.json.stage, "insert");
  assert.equal(failed.json.needsUser, true);
  assert.ok(failed.json.handoffReason);
  assert.ok(failed.json.documentUrl);
  assert.ok(failed.json.featureStudioElementId);
  assert.equal(docCount(), docsBefore + 1);
  const fixed = cli(["write-fs", "--doc", failed.json.documentUrl, "--fs", failed.json.featureStudioElementId, "--file", fsGood]);
  assert.equal(fixed.json.ok, true, JSON.stringify(fixed.json));
  const updated = cli(["update-feature", "--doc", failed.json.documentUrl]);
  assert.equal(updated.json.ok, true, JSON.stringify(updated.json));
  assert.equal(cli(["check", "--doc", failed.json.documentUrl, "--run", TMP_RUN]).json.ok, true);
  assert.equal(docCount(), docsBefore + 1);
});

// ---------- spur gear regression: defineFeature(...) never closed with ');' ----------

const GEAR_RUN = FIXTURES;

test("regression: the spur gear source is refused for its unclosed defineFeature call", () => {
  const gear = readFileSync(path.join(GEAR_RUN, "feature-gear.fs"), "utf8");
  const problems = sourceProblems(gear);
  assert.equal(problems.length, 1, JSON.stringify(problems));
  assert.match(problems[0], /defineFeature\( call on line 20 is never closed/);
  assert.match(problems[0], /missing TOP_SEMI at 'function'/);
  // Closing the call is the whole fix.
  assert.deepEqual(sourceProblems(gear.replace(/\}\s*$/, "});\n")), []);
  assert.deepEqual(sourceProblems(readFileSync(path.join(KIT, "examples/hubbed-spur-gear.fs"), "utf8")), []);
});

test("regression: build and write-fs refuse the unclosed gear before any Onshape call", () => {
  const gearFile = path.join(GEAR_RUN, "feature-gear.fs");
  const before = readFileSync(log, "utf8");
  const docsBefore = docCount();
  const built = cli(["build", "--name", "gear", "--file", gearFile, "--param", "toothCount=18", "--run", TMP_RUN], false);
  assert.equal(built.code, 1);
  assert.equal(built.json.stage, "validate");
  assert.equal(built.json.refused, true);
  assert.match(built.json.errors.join(" "), /never closed/);
  const written = cli(["write-fs", "--doc", "aaaaaaaaaaaaaaaaaaaaaaaa", "--file", gearFile], false);
  assert.equal(written.json.refused, true);
  assert.match(written.json.errors.join(" "), /never closed/);
  assert.equal(readFileSync(log, "utf8"), before);
  assert.equal(docCount(), docsBefore);
});

test("defineFeature header checks: missing parenthesis, missing export const, missing semicolon", () => {
  const good = parameterized;
  assert.deepEqual(sourceProblems(good), []);
  assert.match(sourceProblems(good.replace("defineFeature(function", "defineFeature function")).join(" "), /must be followed by '\('/);
  assert.match(sourceProblems(good.replace("export const parametricBox = ", "")).join(" "), /export const <name> = defineFeature/);
  assert.match(sourceProblems(good.replace(/\}\);\s*$/, "})\n")).join(" "), /must be followed by ';'/);
  // Brackets inside strings and comments do not count.
  assert.deepEqual(sourceProblems(good.replace("fCuboid", "/* ) */ fCuboid") + "\n// }\n"), []);
});

test("mock: a Feature Studio that compiles no feature is a write-fs failure, not inconclusive", () => {
  const created = cli(["create", "--name", "specs empty"]);
  const url = created.json.documentUrl;
  const s = JSON.parse(readFileSync(state, "utf8"));
  s.specsMode = "empty";
  writeFileSync(state, JSON.stringify(s));
  const w = cli(["write-fs", "--doc", url, "--file", fsGood]);
  s.specsMode = "";
  writeFileSync(state, JSON.stringify(s));
  assert.equal(w.json.ok, false);
  assert.equal(w.json.needsUser, true);
  assert.equal(w.json.stage, "write-fs");
  assert.ok(w.json.handoffReason);
  assert.match(w.json.compileFeedback, /^compile error/);
  assert.match(w.json.errors.join(" "), /compiled no custom feature/);
});

test("regression: the fixed spur gear example closes defineFeature and keeps the gear geometry fixes", () => {
  const fixed = readFileSync(path.join(KIT, "examples/hubbed-spur-gear.fs"), "utf8");
  assert.deepEqual(sourceProblems(fixed), []);
  assert.match(fixed, /\}\);\s*$/);
  assert.match(fixed, /pressureAngle \/ radian/);
  assert.match(fixed, /cos\(angle \* radian\)/);
  assert.doesNotMatch(fixed, /NewBodyOperationType\.REMOVE/);
  assert.match(fixed, /twoFacedEdges/);
  // Dropping the closing ');' reproduces the failure.
  assert.match(sourceProblems(fixed.replace(/\}\);\s*$/, "}\n")).join(" "), /never closed/);
});


// ---------- local FeatureScript checker, pinned version 2960, and hand-off policy ----------

test("lint-fs: known-good files pass with 0 hard errors (warnings do not block)", () => {
  for (const rel of [
    path.join(KIT, "examples/hubbed-spur-gear.fs"),
  ]) {
    const r = cli(["lint-fs", "--file", rel], false);
    assert.equal(r.code, 0, `${rel}: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.checkerAvailable, true);
    assert.equal(r.json.errors.length, 0);
    assert.equal(r.json.pinnedVersion, 2960);
  }
});

test("lint-fs: catches synthetic syntax and semantic errors with line/col", () => {
  const synthSyntax = path.join(dir, "synth-syntax.fs");
  writeFileSync(
    synthSyntax,
    `FeatureScript 2960;
import(path : "onshape/std/geometry.fs", version : "2960.0");
annotation { "Feature Type Name" : "Bad" }
export const bad = defineFeature(function(context is Context, id is Id, definition is map)
    precondition { isLength(definition.w, LENGTH_BOUNDS); }
    {
        var x = ;
        fCuboid(context, id, { "corner1" : vector(0,0,0) * inch, "corner2" : vector(definition.w, 1 * inch, 1 * inch) });
    });
`,
  );
  const r1 = cli(["lint-fs", "--file", synthSyntax], false);
  assert.equal(r1.code, 1);
  assert.equal(r1.json.ok, false);
  assert.ok(r1.json.errors.some((e: { line: number; col: number; message: string }) => e.line === 7 && e.col > 0 && /expected/i.test(e.message)), JSON.stringify(r1.json.errors));

  const synthSem = path.join(dir, "synth-sem.fs");
  writeFileSync(
    synthSem,
    `FeatureScript 2960;
import(path : "onshape/std/geometry.fs", version : "2960.0");
annotation { "Feature Type Name" : "BadSem" }
export const badSem = defineFeature(function(context is Context, id is Id, definition is map)
    precondition { isLength(definition.w, LENGTH_BOUNDS); }
    {
        opDoesNotExist(context, id + "x", { "width" : definition.w });
    });
`,
  );
  const r2 = cli(["lint-fs", "--file", synthSem], false);
  assert.equal(r2.code, 1);
  assert.equal(r2.json.ok, false);
  assert.ok(r2.json.errors.some((e: { line: number; code: string; message: string }) => e.line === 7 && e.code === "undefined" && /opDoesNotExist/.test(e.message)), JSON.stringify(r2.json.errors));

  // write-fs and build refuse semantic errors before touching Onshape
  const before = readFileSync(log, "utf8");
  const w = cli(["write-fs", "--doc", "aaaaaaaaaaaaaaaaaaaaaaaa", "--file", synthSem], false);
  assert.equal(w.json.ok, false);
  assert.equal(w.json.refused, true);
  assert.equal(w.json.needsUser, false);
  assert.match(w.json.errors.join(" "), /Line 7:.*opDoesNotExist/);
  assert.equal(readFileSync(log, "utf8"), before);
});

test("checker missing or crashing fails loudly with a fix hint (never silently passes)", () => {
  const runWithEnv = (extraEnv: Record<string, string>) => {
    const r = spawnSync(process.execPath, [path.join(KIT, "archimedes.ts"), "lint-fs", "--file", fsGood], {
      encoding: "utf8",
      env: { ...process.env, ...extraEnv },
    });
    return { code: r.status, json: JSON.parse(r.stdout) };
  };
  const missingBin = runWithEnv({ ARCHIMEDES_FSCRIPT_BIN: "/nonexistent/fscript" });
  assert.equal(missingBin.code, 1);
  assert.equal(missingBin.json.ok, false);
  assert.equal(missingBin.json.checkerAvailable, false);
  assert.match(missingBin.json.checkerError, /Fix:/);

  const missingFrc = runWithEnv({ ARCHIMEDES_FRC_CHECK_SCRIPT: "/nonexistent/check-frc.ts" });
  assert.equal(missingFrc.code, 1);
  assert.equal(missingFrc.json.ok, false);
  assert.equal(missingFrc.json.checkerAvailable, false);
  assert.match(missingFrc.json.checkerError, /Fix:/);
});

test("mock: write-fs pins FeatureScript version 2960 consistently", () => {
  const written = cli(["write-fs", "--doc", doc, "--fs", fs, "--file", fsGood]);
  assert.equal(written.json.ok, true, JSON.stringify(written.json));
  assert.equal(written.json.pinnedVersion, 2960);
  const st = JSON.parse(readFileSync(state, "utf8"));
  const docId = written.json.documentId;
  const savedContents: string = st.docs[docId].fs[fs].contents;
  assert.match(savedContents, /^FeatureScript 2960;/m);
  assert.match(savedContents, /version\s*:\s*"2960\.0"/);
  // repoint so mock stays clean
  assert.equal(cli(["update-feature", "--doc", doc]).json.ok, true);
});
