// lib/v2/compile.ts
//
// Compiles API v2 operations (the backend's api_v2/openapi.json, also served
// at GET /v2/openapi.json) into MCP tool contracts, for the operations
// lib/v2/overlay.ts lists. Pure: scripts/emit-v2-tools.ts writes the result to
// lib/generated/v2-tools.json, and tests compile it again to check the file.
// Schema handling follows the in-product agent's loader for the same spec:
// local $refs resolved, single-branch allOf flattened, read-only body fields
// dropped, server-owned headers (project, idempotency) never exposed.

import type { V2ToolSpec } from './overlay.js';

type Json = any;

export interface V2ToolContract {
  /** The operationId, unchanged. */
  name: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, Json>; required: string[] };
  pathParams: string[];
  queryParams: string[];
  bodyParams: string[];
  /** The If-Match header, sent from the `if_match` argument. */
  ifMatch: 'none' | 'optional' | 'required';
  /** Listed only for sign-in (OAuth) callers: the spec allows no API key. */
  isJwtOnly: boolean;
  isReadOnly: boolean;
  isDestructive: boolean;
  isLargeResult: boolean;
}

export interface V2Catalog {
  /** sha256 of the spec document the catalog was compiled from. */
  specSha256: string;
  tools: V2ToolContract[];
}

const HTTP_METHODS = ['get', 'post', 'patch', 'put', 'delete'];
const OPENAPI_ONLY_KEYS = new Set(['readOnly', 'writeOnly', 'xml', 'example', 'externalDocs', 'discriminator', 'deprecated']);
const SERVER_OWNED_HEADERS = new Set(['x-respan-project-id', 'idempotency-key']);
const IF_MATCH_HEADER = 'if-match';
export const IF_MATCH_ARG = 'if_match';
const BEARER_AUTH = 'BearerAuth';
const DASHBOARD_TOKEN_AUTH = 'DashboardTokenAuth';
/** Internal references in spec prose that must not reach this public repository. */
const INTERNAL_REFERENCE = /\s*\((?:(?:DEV|BE|ENG)-\d+|decision \d+)\)|\b(?:DEV|BE|ENG)-\d+\b/g;

/** `text` without internal tracker references, e.g. "(DEV-123)" or "(decision 2)". */
export function publicText(text: string): string {
  return text.replace(INTERNAL_REFERENCE, '').replace(/[ \t]+\n/g, '\n').trim();
}

function pointer(root: Json, ref: string): Json {
  if (!ref.startsWith('#/')) throw new Error(`Only local $refs are supported: ${ref}`);
  let node = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!node || typeof node !== 'object' || !(key in node)) throw new Error(`Unresolvable $ref: ${ref}`);
    node = node[key];
  }
  return node;
}

function isReadOnlyProperty(schema: Json, root: Json): boolean {
  if (!schema || typeof schema !== 'object') return false;
  if (schema.readOnly === true) return true;
  return typeof schema.$ref === 'string' && pointer(root, schema.$ref)?.readOnly === true;
}

/** `schema` with local $refs resolved and OpenAPI-only keys dropped. */
export function resolveSchema(schema: Json, root: Json, isBody = false, seen: ReadonlySet<string> = new Set()): Json {
  if (Array.isArray(schema)) return schema.map((item) => resolveSchema(item, root, isBody, seen));
  if (!schema || typeof schema !== 'object') return schema;
  if (typeof schema.$ref === 'string') {
    if (seen.has(schema.$ref)) return { type: 'object' };
    const target = resolveSchema(pointer(root, schema.$ref), root, isBody, new Set([...seen, schema.$ref]));
    const siblings = Object.entries(schema).filter(([key]) => key !== '$ref' && !OPENAPI_ONLY_KEYS.has(key));
    return siblings.length && target && typeof target === 'object' ? { ...target, ...Object.fromEntries(siblings) } : target;
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length === 1) {
    const { allOf, ...rest } = schema;
    const sole = resolveSchema(allOf[0], root, isBody, seen);
    if (sole && typeof sole === 'object') return { ...sole, ...resolveSchema(rest, root, isBody, seen) };
  }
  const out: Json = {};
  const omitted = new Set<string>();
  for (const [key, value] of Object.entries(schema)) {
    if (OPENAPI_ONLY_KEYS.has(key)) continue;
    if (key === 'properties' && value && typeof value === 'object') {
      out.properties = {};
      for (const [name, prop] of Object.entries(value as Json)) {
        if (isBody && isReadOnlyProperty(prop, root)) { omitted.add(name); continue; }
        out.properties[name] = resolveSchema(prop, root, isBody, seen);
      }
    } else if (key === 'description' && typeof value === 'string') {
      out.description = publicText(value);
    } else {
      out[key] = value && typeof value === 'object' ? resolveSchema(value, root, isBody, seen) : value;
    }
  }
  if (Array.isArray(out.required) && omitted.size) {
    out.required = out.required.filter((name: string) => !omitted.has(name));
    if (!out.required.length) delete out.required;
  }
  if (out.type === 'array' && !('items' in out)) out.items = { type: 'object' };
  return out;
}

function isJwtOnly(operation: Json): boolean {
  const schemes = new Set((operation.security ?? []).flatMap((entry: Json) => Object.keys(entry ?? {})));
  return schemes.has(DASHBOARD_TOKEN_AUTH) && !schemes.has(BEARER_AUTH);
}

function compileOperation(spec: V2ToolSpec, method: string, path: string, operation: Json, root: Json): V2ToolContract {
  const upper = method.toUpperCase() as V2ToolContract['method'];
  if (spec.isReadOnly && upper !== 'GET') throw new Error(`${spec.operationId}: only a GET may be read-only (it is ${upper})`);
  const properties: Record<string, Json> = {};
  const required: string[] = [];
  const pathParams: string[] = [];
  const queryParams: string[] = [];
  const bodyParams: string[] = [];
  let ifMatch: V2ToolContract['ifMatch'] = 'none';
  const add = (name: string, schema: Json, isRequired: boolean) => {
    if (name in properties) throw new Error(`${spec.operationId}: argument name collision on ${name}`);
    properties[name] = schema;
    if (isRequired) required.push(name);
  };
  for (const raw of operation.parameters ?? []) {
    const param = raw.$ref ? pointer(root, raw.$ref) : raw;
    const schema = resolveSchema(param.schema ?? { type: 'string' }, root);
    const described = param.description ? { ...schema, description: publicText(param.description) } : schema;
    if (param.in === 'header') {
      const header = String(param.name).toLowerCase();
      if (SERVER_OWNED_HEADERS.has(header)) continue;
      if (header !== IF_MATCH_HEADER) throw new Error(`${spec.operationId}: unsupported header ${param.name}`);
      ifMatch = param.required ? 'required' : 'optional';
      add(IF_MATCH_ARG, described, Boolean(param.required));
      continue;
    }
    add(param.name, described, Boolean(param.required));
    if (param.in === 'path') pathParams.push(param.name);
    else if (param.in === 'query') queryParams.push(param.name);
  }
  const bodySchema = operation.requestBody?.content?.['application/json']?.schema;
  if (bodySchema) {
    const body = resolveSchema(bodySchema, root, true);
    const bodyRequired = new Set(body.required ?? []);
    for (const [name, schema] of Object.entries(body.properties ?? {})) {
      add(name, schema, bodyRequired.has(name));
      bodyParams.push(name);
    }
  }
  return {
    name: spec.operationId,
    method: upper,
    path,
    description: publicText(String(operation.summary || operation.description || `${upper} ${path}`)),
    inputSchema: { type: 'object', properties, required },
    pathParams,
    queryParams,
    bodyParams,
    ifMatch,
    isJwtOnly: isJwtOnly(operation),
    isReadOnly: Boolean(spec.isReadOnly),
    isDestructive: !spec.isReadOnly && (['DELETE', 'PATCH', 'PUT'].includes(upper) || Boolean(spec.isDestructive)),
    isLargeResult: Boolean(spec.isLargeResult),
  };
}

/** Every operation in `spec`, by operationId. */
export function indexOperations(spec: Json): Map<string, { method: string; path: string; operation: Json }> {
  const index = new Map<string, { method: string; path: string; operation: Json }>();
  for (const [path, item] of Object.entries(spec.paths ?? {}) as [string, Json][]) {
    for (const method of HTTP_METHODS) {
      const operation = item?.[method];
      if (operation?.operationId) index.set(operation.operationId, { method, path, operation });
    }
  }
  return index;
}

/** The overlay's operations compiled against `spec`; throws on any overlay entry the spec lacks. */
export function compileV2Tools(spec: Json, overlay: readonly V2ToolSpec[]): V2ToolContract[] {
  const index = indexOperations(spec);
  const seen = new Set<string>();
  return overlay.map((entry) => {
    if (seen.has(entry.operationId)) throw new Error(`Duplicate overlay entry ${entry.operationId}`);
    seen.add(entry.operationId);
    const found = index.get(entry.operationId);
    if (!found) throw new Error(`Overlay operationId ${entry.operationId} is not in the v2 spec`);
    return compileOperation(entry, found.method, found.path, found.operation, spec);
  });
}
