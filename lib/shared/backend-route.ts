// lib/shared/backend-route.ts
//
// A backend-catalog tool as data: the HTTP request its backend executor sends
// (utils/mcp/tools/*_tools.py in respan-backend). One generic executor turns
// the arguments into that request and returns the response, so every routed
// tool is a thin wrapper: the server validates, defaults and shapes.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { AuthenticatedClient } from './client.js';
import { NEXT_STEP_PREFIX, rawFetch, rawFetchWithHeaders } from './client.js';
import { BACKEND_TOOLS, DESCRIPTION_MAX_CHARS, registerBackendTool, type BackendToolContract } from './backend-tool.js';
import { ADDITIVE_WRITE_TOOL, DESTRUCTIVE_TOOL } from './tool-policy.js';
import { TOOL_ALIASES, resolveToolName } from './tool-aliases.js';
import { READ_ONLY_WORKSPACE_TOOL, omitKeys, truncateStrings } from './tool-result.js';

export interface BackendRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** `{arg}` placeholders are filled from the arguments. */
  path: string;
  /** Argument keys sent as query params; `const:key=value` sends a fixed one. */
  query?: readonly string[];
  /** Argument keys sent in the JSON body; `const:key=value` sends a fixed (JSON) value. */
  body?: readonly string[];
  /** Pick this request only when the argument is present; the first match wins. */
  when?: string;
}

export interface BackendRoute {
  requests: readonly BackendRequest[];
  /** Deletes, overwrites, deploys, undeploys or revokes. */
  destructive?: boolean;
  /** The requests' `when` arguments are alternatives: exactly one per call. */
  oneWhen?: boolean;
  /** Arguments the backend reads under another key: `{arg: wire_key}`. */
  renames?: Readonly<Record<string, string>>;
  /** Arguments the backend reads as a one-element list. */
  lists?: readonly string[];
  /** Arguments the backend reads as a JSON string. */
  json?: readonly string[];
  /** Query arguments the API reads repeated (`?tag=a&tag=b`), not comma-joined; a comma-separated string is split. */
  repeated?: readonly string[];
  /** An argument whose object is the whole body. */
  spread?: string;
  /** Path arguments that may contain `/`: each segment is encoded, the slashes kept. */
  slashed?: readonly string[];
  /** `filters` fields the endpoint cannot compile: it 500s or matches nothing, so they are refused. */
  unsupportedFilters?: readonly string[];
  /** Response keys dropped at every depth: columns the backend serves only to the dashboard. */
  omit?: readonly string[];
  /** An argument, never sent, that cuts every string of the response to that many characters. */
  preview?: string;
  /** A boolean argument, never sent: when true, ask for one row and drop `results`, keeping the totals. */
  summaryOnly?: string;
  /** A path argument retried in its other form, with or without UUID dashes, when the backend answers 404. */
  dashedId?: string;
  /** The tool's own contract, for a tool the backend catalog does not define. */
  contract?: BackendToolContract;
  /**
   * What `user_confirmation` must equal before the request is sent: an
   * argument (the selected id), or `record:<field>` of the record the request
   * path reads with GET first (its name). Never sent. Alternatives
   * (`cache_id|cache_key`) confirm the first one the call passes; a false
   * boolean (`all: false`) is not passing it.
   */
  confirm?: string;
  /** A fixed phrase the user types in place of the selected argument's value (`all` → `clear_all`). */
  confirmPhrases?: Readonly<Record<string, string>>;
  /**
   * `confirm` names an optional argument, checked only when the call passes
   * it: a null value is confirmed by typing "null".
   */
  isConfirmingOnlyWhenGiven?: boolean;
  /** Refuse when the record at the request path is the API key this connection uses. */
  isRefusingOwnKey?: boolean;
  /**
   * The backend requires If-Match on this write: the record at the request
   * path is read first and its ETag sent, so the caller never handles one.
   */
  isMatchingEtag?: boolean;
  /**
   * Who may call the tool ("a workspace admin ..."): added after the
   * description's first sentence, and to a 401 or 403 refusal.
   */
  requires?: string;
  /** A next step for an HTTP status, in place of the generic one rawFetch adds. */
  nextSteps?: Readonly<Record<number, string>>;
}

const SUMMARY_ONLY_PAGE_SIZE = 1;
const RESULTS_KEY = 'results';
export const CONFIRMATION_ARG = 'user_confirmation';
const RECORD_PREFIX = 'record:';
const NULL_CONFIRMATION = 'null';
const CONFIRM_ALTERNATIVE = '|';
const KEY_PREFIX_FIELD = 'prefix';
const BEARER_PREFIX = 'Bearer ';
const ETAG_HEADER = 'etag';
const IF_MATCH_HEADER = 'If-Match';

const PLACEHOLDER = /\{([a-z0-9_]+)\}/g;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

function isDotSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (trimmed === '.' || trimmed === '..') return true;
  try {
    const decoded = decodeURIComponent(segment).trim();
    return decoded === '.' || decoded === '..';
  } catch {
    return false;
  }
}

function encodePathParam(key: string, raw: unknown, isSlashed: boolean): string {
  if (!isPresent(raw)) throw new Error(`${key} is required.`);
  const text = String(raw);
  if (text.trim() === '' || CONTROL_CHAR_PATTERN.test(text) || text.includes('\\')) {
    throw new Error(`Invalid ${key}: path parameter contains forbidden characters or is empty.`);
  }
  const segments = text.split('/');
  if (isSlashed) {
    if (segments.some((segment) => segment === '' || isDotSegment(segment))) {
      throw new Error(`Invalid ${key}: path parameter must not contain empty, '.' or '..' segments.`);
    }
    return segments.map(encodeURIComponent).join('/');
  }
  if (segments.some(isDotSegment)) {
    throw new Error(`Invalid ${key}: path parameter must not contain '.' or '..' segments.`);
  }
  return encodeURIComponent(text);
}
/** rawFetch's error text for a refused credential. */
const REFUSED_STATUS = /^40[13]\b/;
const UNDASHED_ID = /^[0-9a-f]{32}$/i;
const DASHED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** rawFetch's error text for a 404. */
const NOT_FOUND_PREFIX = '404 ';

/**
 * The same 128-bit id written the other way: OpenTelemetry writes a trace id
 * as 32 hex characters, a UUID adds four dashes. Undefined for any other id.
 */
export function otherIdForm(id: unknown): string | undefined {
  if (typeof id !== 'string') return undefined;
  if (UNDASHED_ID.test(id)) return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
  if (DASHED_ID.test(id)) return id.replaceAll('-', '');
  return undefined;
}

/**
 * Backend tools shown under the product's names: an organization is a project,
 * a thread is a session, and a log is a span.
 */
export const PUBLIC_TOOL_NAMES: Readonly<Record<string, string>> = {
  org_get: 'project_get',
  org_member_list: 'project_member_list',
  thread_list: 'session_list',
  thread_get: 'session_get',
  thread_summary: 'session_summary',
  log_list: 'span_list',
  log_get: 'span_get',
  log_summary: 'span_summary',
  log_count: 'span_count',
  log_score_list: 'span_score_list',
};
const CONST_PREFIX = 'const:';
const LIST_SEPARATOR = ',';

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function constEntry(entry: string): [string, string] {
  const [key, ...rest] = entry.slice(CONST_PREFIX.length).split('=');
  return [key, rest.join('=')];
}

function jsonValue(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

/** The argument keys a route reads; the rest never reach the server. */
export function forwardedArgs(route: BackendRoute): Set<string> {
  const keys = new Set<string>();
  for (const request of route.requests) {
    for (const [, key] of request.path.matchAll(PLACEHOLDER)) keys.add(key);
    for (const entry of [...request.query ?? [], ...request.body ?? []]) {
      if (!entry.startsWith(CONST_PREFIX)) keys.add(entry);
    }
    if (request.when) keys.add(request.when);
  }
  if (route.spread) keys.add(route.spread);
  if (route.preview) keys.add(route.preview);
  if (route.summaryOnly) keys.add(route.summaryOnly);
  if (route.confirm) keys.add(CONFIRMATION_ARG);
  return keys;
}

/** What the user types to confirm, for a route's `confirm`: "Its exact name", "The exact policy_id" or "The exact cache_id or cache_key". */
function confirmationTarget(confirm: string): string {
  return confirm.startsWith(RECORD_PREFIX)
    ? `Its exact ${confirm.slice(RECORD_PREFIX.length)}`
    : `The exact ${confirm.split(CONFIRM_ALTERNATIVE).join(' or ')}`;
}

/**
 * Checks `user_confirmation` against what the route's `confirm` names, and
 * refuses to revoke the caller's own key, before a destructive request is sent.
 */
async function assertConfirmed(client: AuthenticatedClient, route: BackendRoute, args: Record<string, unknown>, path: string): Promise<void> {
  const needsRecord = route.confirm?.startsWith(RECORD_PREFIX) || route.isRefusingOwnKey;
  const record = needsRecord
    ? (await rawFetch(client, path, { method: 'GET' }) ?? {}) as Record<string, unknown>
    : {};
  if (route.isRefusingOwnKey) {
    const keyPrefix = record[KEY_PREFIX_FIELD];
    const token = client.auth.startsWith(BEARER_PREFIX) ? client.auth.slice(BEARER_PREFIX.length) : '';
    if (typeof keyPrefix === 'string' && keyPrefix && token.startsWith(keyPrefix)) {
      throw new Error('This is the API key this connection uses: revoking it would cut this session off. Nothing was revoked. '
        + 'Connect with another key first, or revoke it in Settings > API keys.');
    }
  }
  if (!route.confirm) return;
  if (route.isConfirmingOnlyWhenGiven && args[route.confirm] === undefined) return;
  const alternatives = route.confirm.split(CONFIRM_ALTERNATIVE);
  const key = alternatives.find((candidate) => isPresent(args[candidate]) && args[candidate] !== false);
  if (alternatives.length > 1 && key === undefined) {
    throw new Error(`Nothing was changed. Provide one of: ${alternatives.join(', ')}.`);
  }
  const phrase = key === undefined ? undefined : route.confirmPhrases?.[key];
  const selected = route.confirm.startsWith(RECORD_PREFIX)
    ? record[route.confirm.slice(RECORD_PREFIX.length)]
    : phrase ?? args[key ?? route.confirm];
  const expected = route.isConfirmingOnlyWhenGiven && selected === null ? NULL_CONFIRMATION : selected;
  const given = args[CONFIRMATION_ARG];
  if (!isPresent(expected) || String(expected) === '' || String(given ?? '') !== String(expected)) {
    const what = phrase ? `'${phrase}'` : confirmationTarget(key ?? route.confirm).toLowerCase();
    throw new Error(`Nothing was changed. Ask the user to confirm by typing ${what}, then pass it as ${CONFIRMATION_ARG}.`);
  }
}

/** `If-Match` with the ETag the record at `path` carries now; none when the backend sends no ETag. */
async function ifMatchHeader(client: AuthenticatedClient, path: string): Promise<Record<string, string> | undefined> {
  const { headers } = await rawFetchWithHeaders(client, path, { method: 'GET' });
  const etag = headers.get(ETAG_HEADER);
  return etag ? { [IF_MATCH_HEADER]: etag } : undefined;
}

/** The request `args` select, as the backend executor would send it. */
export function buildRequest(route: BackendRoute, args: Record<string, unknown>) {
  const filters = args.filters;
  const refused = route.unsupportedFilters && filters && typeof filters === 'object'
    ? Object.keys(filters).filter((field) => route.unsupportedFilters!.includes(field)).sort()
    : [];
  if (refused.length) {
    throw new Error(`Cannot filter by ${refused.join(', ')} here. Use span_list for behaviors, topics, fault_domain or messages_smart; the project comes from your credential.`);
  }
  if (route.oneWhen) {
    const given = route.requests.filter((candidate) => candidate.when && isPresent(args[candidate.when]));
    if (given.length > 1) throw new Error(`Provide only one of: ${given.map((candidate) => candidate.when).join(', ')}.`);
  }
  const request = route.requests.find((candidate) => !candidate.when || isPresent(args[candidate.when]));
  if (!request) throw new Error(`Provide one of: ${route.requests.map((candidate) => candidate.when).join(', ')}.`);
  const wire = (key: string) => route.renames?.[key] ?? key;
  const value = (key: string) => {
    if (!isPresent(args[key])) return args[key];
    if (route.lists?.includes(key)) return [args[key]];
    if (route.json?.includes(key)) return JSON.stringify(args[key]);
    return args[key];
  };
  const path = request.path.replace(PLACEHOLDER, (_, key: string) =>
    encodePathParam(key, args[key], route.slashed?.includes(key) ?? false),
  );
  const query: Record<string, string | number | boolean | readonly string[] | undefined> = {};
  for (const entry of request.query ?? []) {
    if (entry.startsWith(CONST_PREFIX)) {
      const [key, value] = constEntry(entry);
      query[key] = value;
      continue;
    }
    const value = args[entry];
    if (!isPresent(value)) continue;
    if (route.repeated?.includes(entry)) {
      query[wire(entry)] = (Array.isArray(value) ? value : String(value).split(LIST_SEPARATOR)).map(String);
      continue;
    }
    // Lists go comma-joined, as the backend's _build_query_string sends them.
    query[wire(entry)] = Array.isArray(value)
      ? value.join(',')
      : typeof value === 'object' ? JSON.stringify(value) : value as string | number | boolean;
  }
  let body: Record<string, unknown> | undefined;
  if (route.spread && isPresent(args[route.spread])) {
    body = { ...(args[route.spread] as Record<string, unknown>) };
  } else if (request.body?.length) {
    body = {};
    for (const entry of request.body) {
      if (entry.startsWith(CONST_PREFIX)) {
        const [key, value] = constEntry(entry);
        body[key] = jsonValue(value);
      } else if (args[entry] !== undefined) {
        body[wire(entry)] = value(entry);
      }
    }
  }
  // The totals cover every row whatever the page; one row keeps the answer small.
  if (route.summaryOnly && args[route.summaryOnly] === true) query.page_size = SUMMARY_ONLY_PAGE_SIZE;
  return { method: request.method, path, query, body };
}

const TOOL_NAME_TOKEN = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;

/**
 * Catalog text names the agent's tools: a name this server shows differently
 * is rewritten, and a sentence naming a tool it does not serve is dropped.
 */
export function alignText(text: string, published: ReadonlySet<string>): string {
  const known = (token: string) => BACKEND_TOOLS.has(token) || token in TOOL_ALIASES;
  const renamed = text.replace(TOOL_NAME_TOKEN, (token) => {
    const current = PUBLIC_TOOL_NAMES[token] ?? resolveToolName(token);
    return current !== token && published.has(current) ? current : token;
  });
  const isDangling = (sentence: string) =>
    [...sentence.matchAll(TOOL_NAME_TOKEN)].some(([token]) => known(token) && !published.has(token));
  return renamed
    .split('\n')
    .map((line) => line.split(/(?<=[.!?])\s+/).filter((sentence) => !isDangling(sentence)).join(' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function alignSchema(node: unknown, published: ReadonlySet<string>): unknown {
  if (Array.isArray(node)) return node.map((item) => alignSchema(item, published));
  if (!node || typeof node !== 'object') return node;
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [
    key,
    key === 'description' && typeof value === 'string' ? alignText(value, published) : alignSchema(value, published),
  ]));
}

/**
 * `description` with "Needs <requires>." after its first sentence, or before
 * it when that would not fit, so the shortened description tools/list shows
 * keeps it.
 */
export function withRequirement(description: string, requires: string | undefined): string {
  if (!requires) return description;
  const text = description.trim();
  const needs = `Needs ${requires}.`;
  const paragraphEnd = text.search(/\n\s*\n/);
  const firstParagraph = paragraphEnd === -1 ? text : text.slice(0, paragraphEnd);
  const end = firstParagraph.search(/[.!?](\s|$)/);
  if (end === -1 || end + needs.length + 2 > DESCRIPTION_MAX_CHARS) return `${needs} ${text}`;
  return `${text.slice(0, end + 1)} ${needs}${text.slice(end + 1)}`;
}

/** `error` with the route's own next step for its status, if it has one. */
export function withRouteNextStep(error: unknown, nextSteps: BackendRoute['nextSteps']): unknown {
  const status = (error as { status?: unknown } | null)?.status;
  const step = typeof status === 'number' ? nextSteps?.[status] : undefined;
  if (!step || !(error instanceof Error)) return error;
  const index = error.message.indexOf(NEXT_STEP_PREFIX);
  error.message = `${index === -1 ? error.message : error.message.slice(0, index)}${NEXT_STEP_PREFIX}${step}`;
  return error;
}

/** A 401 or 403 refusal that also says who may call the tool, before its next step. */
export function withRefusalRequirement(error: unknown, requires: string | undefined): unknown {
  if (!requires || !(error instanceof Error) || !REFUSED_STATUS.test(error.message)) return error;
  const index = error.message.indexOf(NEXT_STEP_PREFIX);
  const head = index === -1 ? error.message : error.message.slice(0, index);
  const tail = index === -1 ? '' : error.message.slice(index);
  // In place, so the error keeps its `status` and leading status text.
  error.message = `${head}\nThis tool needs ${requires}.${tail}`;
  return error;
}

/** The catalog contract narrowed to the arguments this route sends. */
function routedContract(name: string, route: BackendRoute, published: ReadonlySet<string>): BackendToolContract {
  const contract = route.contract ?? BACKEND_TOOLS.get(name);
  if (!contract) throw new Error(`registerRoutedTools: '${name}' is not in lib/generated/backend-tools.json`);
  const sent = forwardedArgs(route);
  const { properties = {}, required = [], ...schema } = contract.inputSchema;
  // A confirmed route always takes user_confirmation, even when its catalog
  // contract has none, and needs it unless it confirms an optional argument.
  const confirmed = route.confirm
    ? { [CONFIRMATION_ARG]: properties[CONFIRMATION_ARG] ?? { type: 'string', description: `${confirmationTarget(route.confirm)}, as the user typed it to confirm.` } }
    : {};
  const isConfirmationRequired = route.confirm !== undefined && !route.isConfirmingOnlyWhenGiven;
  return {
    ...contract,
    description: withRequirement(alignText(contract.description, published), route.requires),
    inputSchema: alignSchema({
      ...schema,
      properties: Object.fromEntries(Object.entries({ ...properties, ...confirmed }).filter(([key]) => sent.has(key))),
      required: [...new Set([...required, ...(isConfirmationRequired ? [CONFIRMATION_ARG] : [])])].filter((key) => sent.has(key)),
    }, published) as BackendToolContract['inputSchema'],
  };
}

function annotationsOf(name: string, route: BackendRoute): ToolAnnotations {
  if ((route.contract ?? BACKEND_TOOLS.get(name))?.readOnly) return READ_ONLY_WORKSPACE_TOOL;
  return route.destructive ? DESTRUCTIVE_TOOL : ADDITIVE_WRITE_TOOL;
}

/** Registers every routed tool under its backend name, description and schema. */
export function registerRoutedTools(
  server: McpServer,
  client: AuthenticatedClient | null,
  routes: Readonly<Record<string, BackendRoute>>,
  published: ReadonlySet<string>,
): void {
  for (const [name, route] of Object.entries(routes)) {
    const shown = PUBLIC_TOOL_NAMES[name] ?? name;
    const omitted = new Set(route.omit);
    registerBackendTool(server, client, shown, annotationsOf(name, route), async (c, args) => {
      const send = async (sent: Record<string, any>) => {
        const { method, path, query, body } = buildRequest(route, sent);
        const headers = route.isMatchingEtag ? await ifMatchHeader(c, path) : undefined;
        return rawFetch(c, path, { method, query, body, headers });
      };
      if (route.confirm || route.isRefusingOwnKey) await assertConfirmed(c, route, args, buildRequest(route, args).path);
      let data: unknown;
      try {
        data = await send(args);
      } catch (caught) {
        const error = withRefusalRequirement(withRouteNextStep(caught, route.nextSteps), route.requires);
        // A trace id is stored as it was sent, so the other form may be the one stored.
        const other = route.dashedId ? otherIdForm(args[route.dashedId]) : undefined;
        const isNotFound = error instanceof Error && error.message.startsWith(NOT_FOUND_PREFIX);
        if (!other || !isNotFound) throw error;
        // Neither form found: the error names the id the caller sent.
        data = await send({ ...args, [route.dashedId!]: other }).catch((retryError: unknown) => {
          throw retryError instanceof Error && retryError.message.startsWith(NOT_FOUND_PREFIX) ? error : retryError;
        });
      }
      const isSummaryOnly = route.summaryOnly !== undefined && args[route.summaryOnly] === true;
      const summarized = isSummaryOnly && data && typeof data === 'object' && !Array.isArray(data)
        ? Object.fromEntries(Object.entries(data).filter(([key]) => key !== RESULTS_KEY))
        : data;
      const kept = omitted.size ? omitKeys(summarized, omitted) : summarized;
      const previewChars = route.preview ? args[route.preview] : undefined;
      return typeof previewChars === 'number' && previewChars > 0 ? truncateStrings(kept, previewChars) : kept;
    }, { ...routedContract(name, route, published), name: shown });
  }
}
