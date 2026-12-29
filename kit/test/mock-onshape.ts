// Offline Onshape stand-in. Loaded with: node --import ./test/mock-onshape.ts archimedes.ts ...
// State lives in $MOCK_STATE (JSON). Every request is appended to $MOCK_LOG.
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";

const STATE = process.env.MOCK_STATE;
const LOG = process.env.MOCK_LOG;
const load = () => JSON.parse(readFileSync(STATE, "utf8"));
const save = (s) => writeFileSync(STATE, JSON.stringify(s, null, 2));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8A8QAAAABJRU5ErkJgg==";

function hex(n, prefix) {
  return (prefix + n.toString(16)).padStart(24, "0");
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const method = init.method ?? "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  if (LOG) appendFileSync(LOG, JSON.stringify({ method, path: url.pathname, query: url.search }) + "\n");
  if (method === "DELETE") return json({ error: "mock refuses DELETE" }, 500);
  const s = load();
  const p = url.pathname.replace(/^\/api\/v\d+/, "");
  let m;

  if (p === "/globaltreenodes/magic/1") return json({ items: [{ name: "AI-Sandbox", isFolder: true, id: "folder-sandbox", resourceType: "folder" }, { name: "Other", isFolder: true, id: "folder-other", resourceType: "folder" }] });
  if ((m = p.match(/^\/globaltreenodes\/(.+)$/))) return json({ items: [] });
  if (p === "/documents" && method === "GET") return json({ items: [] });
  if (p === "/documents" && method === "POST") {
    s.counter += 1;
    const did = hex(s.counter, "d");
    const wid = hex(s.counter, "e");
    const ps = hex(s.counter, "f");
    s.docs[did] = { name: body.name, parentId: body.parentId, wid, elements: [{ id: ps, elementType: "PARTSTUDIO", name: "Part Studio 1" }], fs: {}, features: [], mvCounter: 0 };
    save(s);
    return json({ id: did, name: body.name, defaultWorkspace: { id: wid } });
  }
  if ((m = p.match(/^\/documents\/([0-9a-z]+)$/))) {
    const d = s.docs[m[1]];
    return d ? json({ id: m[1], name: d.name, parentId: d.parentId, defaultWorkspace: { id: d.wid } }) : json({ message: "not found" }, 404);
  }
  if ((m = p.match(/^\/documents\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/elements$/))) {
    const d = s.docs[m[1]];
    return json(d.elements.map((e) => ({ ...e, microversionId: d.fs[e.id]?.mv ?? "0" })));
  }
  if ((m = p.match(/^\/featurestudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)$/)) && method === "POST") {
    const d = s.docs[m[1]];
    s.counter += 1;
    const eid = hex(s.counter, "a");
    d.mvCounter += 1;
    d.elements.push({ id: eid, elementType: "FEATURESTUDIO", name: body.name });
    d.fs[eid] = { contents: "FeatureScript 2870;\n", mv: hex(d.mvCounter, "b") };
    save(s);
    return json({ id: eid, name: body.name });
  }
  if ((m = p.match(/^\/featurestudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/e\/([0-9a-z]+)$/))) {
    const d = s.docs[m[1]];
    const fs = d.fs[m[3]];
    if (!fs) return json({ message: "no such element" }, 404);
    if (method === "POST") {
      fs.contents = body.contents;
      d.mvCounter += 1;
      fs.mv = hex(d.mvCounter, "b");
      save(s);
    }
    return json({ contents: fs.contents, libraryVersion: 2870 });
  }
  if ((m = p.match(/^\/featurestudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/e\/([0-9a-z]+)\/featurespecs$/))) {
    const fs = s.docs[m[1]].fs[m[3]];
    const name = (fs.contents.match(/export\s+const\s+(\w+)\s*=\s*defineFeature/) || [])[1];
    const params = [...new Set([...fs.contents.matchAll(/definition\.(\w+)/g)].map((x) => x[1]))];
    if (s.specsMode === "empty") return json({ featureSpecs: [] });
    return json({ featureSpecs: name ? [{ featureType: name, parameters: params.map((parameterId) => ({ parameterId })) }] : [] });
  }
  if ((m = p.match(/^\/partstudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/e\/([0-9a-z]+)\/features$/))) {
    const d = s.docs[m[1]];
    if (method === "GET") {
      const featureStates = {};
      for (const f of d.features) featureStates[f.featureId] = f.state;
      return json({ features: d.features.map((f) => f.feature), featureStates });
    }
    s.counter += 1;
    const featureId = "F" + s.counter;
    const feature = { ...body.feature, featureId };
    const state = evaluate(d, feature);
    d.features.push({ featureId, feature, state });
    save(s);
    return json({ feature, featureState: state });
  }
  if ((m = p.match(/^\/partstudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/e\/([0-9a-z]+)\/features\/featureid\/(\w+)$/)) && method === "POST") {
    const d = s.docs[m[1]];
    const row = d.features.find((f) => f.featureId === m[4]);
    if (!row) return json({ message: "no such feature" }, 404);
    row.feature = { ...body.feature, featureId: m[4] };
    row.state = evaluate(d, row.feature);
    save(s);
    return json({ feature: row.feature, featureState: row.state });
  }
  if ((m = p.match(/^\/partstudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/e\/([0-9a-z]+)\/bodydetails$/))) {
    const d = s.docs[m[1]];
    return json({ bodies: d.features.some((f) => f.state.featureStatus === "OK") ? [{ id: "JHD" }] : [] });
  }
  if ((m = p.match(/^\/partstudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/e\/([0-9a-z]+)\/shadedviews$/))) return json({ images: [PNG_1PX] });
  if ((m = p.match(/^\/partstudios\/d\/([0-9a-z]+)\/w\/([0-9a-z]+)\/e\/([0-9a-z]+)\/export\/step$/))) {
    s.exports = s.exports ?? {};
    s.exports["t1"] = m[1];
    save(s);
    return json({ id: "t1", requestState: "ACTIVE" });
  }
  if (p === "/translations/t1") return json({ id: "t1", requestState: "DONE", resultExternalDataIds: ["x1"], resultDocumentId: s.exports.t1 });
  if ((m = p.match(/^\/documents\/d\/([0-9a-z]+)\/externaldata\/x1$/))) {
    return new Response(readFileSync(process.env.MOCK_STEP), { status: 200 });
  }
  return json({ message: `mock has no route for ${method} ${p}` }, 404);
};

function evaluate(d, feature) {
  const [eid, mv] = String(feature.namespace).split("::");
  const fs = d.fs[eid.replace(/^e/, "")];
  if (!fs) return { featureStatus: "ERROR", notices: [{ level: "ERROR", message: "Cannot resolve namespace" }] };
  if (mv && mv.replace(/^m/, "") !== fs.mv) return { featureStatus: "ERROR", notices: [{ level: "ERROR", message: "Stale namespace (mock)" }] };
  if (/SYNTAX_ERROR/.test(fs.contents)) return { featureStatus: "ERROR", notices: [{ level: "ERROR", message: "Extrude failed (mock)" }] };
  return { featureStatus: "OK", notices: [] };
}
