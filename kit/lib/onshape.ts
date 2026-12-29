// Onshape REST over API keys. Ported from archimedes bot/lib/onshape-rest.ts and onshape-sandbox.ts.
// Only GET and POST are allowed: this kit never deletes documents, elements, or features.
import { asText, isRecord } from "./is-record.ts";

export const BASE_URL = "https://cad.onshape.com";
export const SANDBOX_FOLDER = "AI-Sandbox";

export class KitError extends Error {}

export function keysPresent(): { accessKey: boolean; secretKey: boolean } {
  return {
    accessKey: (process.env.ONSHAPE_ACCESS_KEY ?? "").trim() !== "",
    secretKey: (process.env.ONSHAPE_SECRET_KEY ?? "").trim() !== "",
  };
}

function authHeader(): string {
  const strip = (v: string | undefined) => (v ?? "").trim().replace(/^["']|["']$/g, "");
  const access = strip(process.env.ONSHAPE_ACCESS_KEY);
  const secret = strip(process.env.ONSHAPE_SECRET_KEY);
  if (access === "" || secret === "") {
    throw new KitError("Onshape REST credentials are not configured. Set ONSHAPE_ACCESS_KEY and ONSHAPE_SECRET_KEY.");
  }
  return "Basic " + Buffer.from(`${access}:${secret}`, "utf8").toString("base64");
}

function versionedPath(path: string): string {
  if (path.startsWith("/api/") && !path.startsWith("/api/v")) return `/api/v10/${path.slice("/api/".length)}`;
  return path;
}

type Options = { params?: Record<string, string | number | boolean>; jsonBody?: unknown; binary?: boolean };

async function request(method: "GET" | "POST", path: string, options: Options = {}): Promise<Response> {
  const query = options.params
    ? "?" + new URLSearchParams(Object.fromEntries(Object.entries(options.params).map(([k, v]) => [k, String(v)]))).toString()
    : "";
  const url = BASE_URL + versionedPath(path) + query;
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: authHeader(),
      Accept: options.binary ? "*/*" : "application/json;charset=UTF-8; qs=0.09",
      "Content-Type": options.jsonBody === undefined ? "application/json" : "application/json;charset=UTF-8; qs=0.09",
    },
    body: options.jsonBody === undefined ? undefined : JSON.stringify(options.jsonBody),
    redirect: "manual",
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status >= 300 && response.status < 400) {
    // Downloads can redirect to storage. Follow once without the Onshape credentials.
    const location = response.headers.get("location");
    if (!options.binary || !location) throw new KitError(`Onshape REST ${method} ${path} redirected (${response.status}).`);
    const followed = await fetch(new URL(location, url), { redirect: "follow", signal: AbortSignal.timeout(120_000) });
    if (!followed.ok) throw new KitError(`Download redirect for ${path} failed: ${followed.status}`);
    return followed;
  }
  if (response.status >= 400) {
    const body = await response.text();
    if (/<html/i.test(body) || /sign in to onshape/i.test(body)) {
      throw new KitError(`Onshape REST ${method} ${path} failed: ${response.status} (sign-in page; check ONSHAPE_ACCESS_KEY / ONSHAPE_SECRET_KEY).`);
    }
    throw new KitError(`Onshape REST ${method} ${path} failed: ${response.status} ${body.slice(0, 1500)}`);
  }
  return response;
}

export async function api(method: "GET" | "POST", path: string, options: Options = {}): Promise<unknown> {
  const body = await (await request(method, path, options)).text();
  if (body.trim() === "") return null;
  try {
    return JSON.parse(body);
  } catch {
    throw new KitError(`Onshape REST ${method} ${path} returned non-JSON.`);
  }
}

export async function apiBytes(path: string): Promise<Uint8Array> {
  return new Uint8Array(await (await request("GET", path, { binary: true })).arrayBuffer());
}

function iterTreeItems(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) return [];
  for (const key of ["items", "pathToRoot", "children"]) {
    if (Array.isArray(payload[key])) return payload[key].filter(isRecord);
  }
  return [];
}

function isFolder(item: Record<string, unknown>): boolean {
  const resourceType = asText(item.resourceType || item.jsonType).toLowerCase();
  return item.isFolder === true || resourceType.includes("folder");
}

function folderMatch(item: Record<string, unknown>): boolean {
  return asText(item.name) === SANDBOX_FOLDER && isFolder(item) && asText(item.id) !== "";
}

export async function resolveSandboxFolderId(): Promise<string> {
  const tree = await api("GET", "/api/globaltreenodes/magic/1", { params: { offset: 0, limit: 100 } });
  for (const item of iterTreeItems(tree)) if (folderMatch(item)) return asText(item.id);
  for (const item of iterTreeItems(tree)) {
    if (!isFolder(item) || asText(item.id) === "") continue;
    const children = await api("GET", `/api/globaltreenodes/${asText(item.id)}`, { params: { offset: 0, limit: 100 } });
    for (const child of iterTreeItems(children)) if (folderMatch(child)) return asText(child.id);
  }
  for (let offset = 0; ; ) {
    const data = await api("GET", "/api/documents", { params: { q: SANDBOX_FOLDER, offset, limit: 50 } });
    const items = isRecord(data) && Array.isArray(data.items) ? data.items.filter(isRecord) : [];
    for (const item of items) if (folderMatch(item)) return asText(item.id);
    if (items.length < 50) break;
    offset += 50;
  }
  throw new KitError(`Folder '${SANDBOX_FOLDER}' not found. Create it in Onshape first.`);
}

export async function getDocument(documentId: string): Promise<Record<string, unknown>> {
  const data = await api("GET", `/api/documents/${documentId}`);
  if (!isRecord(data)) throw new KitError(`Unexpected document response for ${documentId}`);
  return data;
}

export function documentParentId(document: Record<string, unknown>): string {
  return (
    asText(document.parentId) ||
    asText(isRecord(document.parent) ? document.parent.id : "") ||
    asText(document.folderId)
  );
}

export type SandboxGate = { ok: boolean; folderId: string; parentId: string; documentName: string; error: string };

export async function assertSandboxDocument(documentId: string): Promise<SandboxGate> {
  const folderId = await resolveSandboxFolderId();
  const document = await getDocument(documentId);
  const parentId = documentParentId(document);
  const documentName = asText(document.name);
  if (parentId === "") return { ok: false, folderId, parentId, documentName, error: `Document ${documentId} has no parent folder id.` };
  if (parentId !== folderId) {
    return { ok: false, folderId, parentId, documentName, error: `Refused: document ${documentId} is not in ${SANDBOX_FOLDER}.` };
  }
  return { ok: true, folderId, parentId, documentName, error: "" };
}

export async function requireSandboxDocument(documentId: string): Promise<SandboxGate> {
  const gate = await assertSandboxDocument(documentId);
  if (!gate.ok) throw new KitError(gate.error);
  return gate;
}

export async function createDocument(name: string, parentFolderId: string) {
  const data = await api("POST", "/api/documents", { jsonBody: { name, isPublic: false, parentId: parentFolderId } });
  if (!isRecord(data)) throw new KitError(`Unexpected create document response: ${JSON.stringify(data)}`);
  const documentId = asText(data.id) || asText(data.documentId);
  const workspace = isRecord(data.defaultWorkspace) ? data.defaultWorkspace : {};
  const workspaceId = asText(workspace.id) || asText(data.workspaceId);
  if (documentId === "" || workspaceId === "") throw new KitError(`Unexpected create document response: ${JSON.stringify(data)}`);
  return { documentId, workspaceId, documentUrl: documentUrl(documentId, workspaceId), name };
}

export function documentUrl(documentId: string, workspaceId: string): string {
  return `${BASE_URL}/documents/${documentId}/w/${workspaceId}`;
}

export async function listWorkspaceElements(documentId: string, workspaceId: string): Promise<Record<string, unknown>[]> {
  const data = await api("GET", `/api/documents/d/${documentId}/w/${workspaceId}/elements`);
  if (!Array.isArray(data)) throw new KitError("Unexpected workspace elements response");
  return data.filter(isRecord);
}

export function elementIdOf(element: Record<string, unknown>): string {
  return asText(element.id) || asText(element.elementId);
}

export async function findPartStudio(documentId: string, workspaceId: string, wanted = "") {
  const elements = await listWorkspaceElements(documentId, workspaceId);
  const studios = elements.filter((e) => asText(e.elementType).toUpperCase() === "PARTSTUDIO");
  if (studios.length === 0) throw new KitError(`No Part Studio found in document ${documentId}`);
  const chosen = (wanted && studios.find((e) => elementIdOf(e) === wanted)) || studios.find((e) => asText(e.name) === "Part Studio 1") || studios[0];
  return { elementId: elementIdOf(chosen), name: asText(chosen.name) };
}

export async function getPartStudioFeatures(documentId: string, workspaceId: string, elementId: string): Promise<Record<string, unknown>> {
  const data = await api("GET", `/api/partstudios/d/${documentId}/w/${workspaceId}/e/${elementId}/features`, {
    params: { rollbackBarIndex: -1, includeGeometryIds: true, noSketchGeometry: false },
  });
  if (!isRecord(data)) throw new KitError("Unexpected features response");
  return data;
}

export type FeatureStudio = { contents: string; libraryVersion: number | null };

export async function getFeatureStudio(documentId: string, workspaceId: string, elementId: string): Promise<FeatureStudio> {
  const data = await api("GET", `/api/featurestudios/d/${documentId}/w/${workspaceId}/e/${elementId}`);
  if (typeof data === "string") return { contents: data, libraryVersion: null };
  if (!isRecord(data)) return { contents: "", libraryVersion: null };
  const contents = data.contents ?? data.featureScript ?? data.source;
  const libraryVersion = typeof data.libraryVersion === "number" ? data.libraryVersion : null;
  return { contents: typeof contents === "string" ? contents : "", libraryVersion };
}

export async function createFeatureStudio(documentId: string, workspaceId: string, name: string): Promise<string> {
  const data = await api("POST", `/api/featurestudios/d/${documentId}/w/${workspaceId}`, { jsonBody: { name } });
  const id = isRecord(data) ? elementIdOf(data) : "";
  if (id === "") throw new KitError(`Create Feature Studio did not return an element id: ${JSON.stringify(data).slice(0, 500)}`);
  return id;
}

export async function putFeatureStudio(documentId: string, workspaceId: string, elementId: string, contents: string): Promise<void> {
  await api("POST", `/api/featurestudios/d/${documentId}/w/${workspaceId}/e/${elementId}`, { jsonBody: { contents } });
}

export async function getFeatureStudioSpecs(documentId: string, workspaceId: string, elementId: string): Promise<unknown> {
  return api("GET", `/api/featurestudios/d/${documentId}/w/${workspaceId}/e/${elementId}/featurespecs`);
}

export function featureStudioMicroversion(elements: Record<string, unknown>[], featureStudioElementId: string): string | null {
  const match = elements.find((e) => elementIdOf(e) === featureStudioElementId.trim());
  if (!match) return null;
  const mv = asText(match.microversionId) || asText(match.microversion);
  return mv === "" ? null : mv;
}

export function sameDocFeatureStudioNamespace(featureStudioElementId: string, microversion: string): string {
  // Namespace is e{featureStudioElementId}::m{featureStudioElementMicroversion}.
  let eid = featureStudioElementId.trim();
  if (!eid.startsWith("e")) eid = `e${eid}`;
  let mid = microversion.trim();
  if (!mid.startsWith("m")) mid = `m${mid}`;
  return `${eid}::${mid}`;
}

export type FeatureParameter = { parameterId: string; expression: string; kind?: "quantity" | "boolean" };

export function encodeParameter(p: FeatureParameter): Record<string, unknown> {
  if (p.kind === "boolean" || /^(true|false)$/i.test(p.expression.trim())) {
    return { btType: "BTMParameterBoolean-144", parameterId: p.parameterId, value: p.expression.trim().toLowerCase() === "true" };
  }
  return { btType: "BTMParameterQuantity-147", parameterId: p.parameterId, expression: p.expression };
}

export function insertedFeatureParameters(feature: Record<string, unknown>): FeatureParameter[] {
  const rows = Array.isArray(feature.parameters) ? feature.parameters.filter(isRecord) : [];
  return rows
    .map((row) => ({
      parameterId: asText(row.parameterId),
      expression: asText(row.expression) || (typeof row.value === "boolean" ? String(row.value) : asText(row.value)),
    }))
    .filter((row) => row.parameterId !== "");
}

export function featureStateNotices(state: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ["message", "msg", "errorMessage", "statusMessage"]) {
    if (asText(state[key]) !== "") out.push(asText(state[key]));
  }
  const notices = Array.isArray(state.notices) ? state.notices : Array.isArray(state.featureNotices) ? state.featureNotices : [];
  for (const notice of notices) {
    if (typeof notice === "string") out.push(notice);
    else if (isRecord(notice)) {
      const msg = asText(notice.message) || asText(notice.msg) || asText(notice.description);
      const level = asText(notice.level) || asText(notice.type);
      if (msg !== "") out.push(level ? `${level}: ${msg}` : msg);
    }
  }
  return [...new Set(out)];
}

export function customFeatureBody(input: {
  featureType: string;
  name: string;
  namespace: string;
  parameters: FeatureParameter[];
  featureId?: string;
}): Record<string, unknown> {
  return {
    btType: "BTFeatureDefinitionCall-1406",
    feature: {
      btType: "BTMFeature-134",
      ...(input.featureId ? { featureId: input.featureId } : {}),
      featureType: input.featureType,
      name: input.name,
      namespace: input.namespace,
      parameters: input.parameters.map(encodeParameter),
      suppressed: false,
      returnAfterSubfeatures: false,
      subFeatures: [],
    },
  };
}
