import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import v2Handler from '../api/mcp/v2.js';
import v2ReadOnlyHandler from '../api/mcp/v2-readonly.js';
import v2ResourceMetadata from '../api/well-known/oauth-protected-resource-v2.js';
import v2ReadOnlyResourceMetadata from '../api/well-known/oauth-protected-resource-v2-readonly.js';
import { OAuthBroker } from '../lib/oauth/broker.js';
import { loadOAuthConfig, resetOAuthConfigForTests } from '../lib/oauth/config.js';
import { InMemorySessionStore } from '../lib/oauth/memory-store.js';
import { resetSessionStoreForTests, setSessionStoreForTests } from '../lib/oauth/store-factory.js';
import { compileV2Tools, publicText } from '../lib/v2/compile.js';
import { V2_TOOL_OVERLAY } from '../lib/v2/overlay.js';
import { V2_RESULT_MAX_CHARS, V2_SERVER_INSTRUCTIONS, V2_TOOLS, callV2Tool } from '../lib/v2/tools.js';
import { buildCatalog, serializeCatalog } from '../scripts/emit-v2-tools.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';

// Full-catalog assertions opt in to listing every tool; the eager default surface is tested separately below.
process.env.RESPAN_MCP_LIST_ALL = '1';

const API_KEY = 'AbCdEfGh.0123456789abcdef0123456789abcdef';
const JWT = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"sub":1}').toString('base64url')}.sig`;
const PROJECT = '11111111-2222-3333-4444-555555555555';

class MockResponse {
  statusCode = 200;
  headers = new Map<string, string | string[]>();
  body: any;
  headersSent = false;
  setHeader(name: string, value: string | string[]) { this.headers.set(name.toLowerCase(), value); return this; }
  status(code: number) { this.statusCode = code; return this; }
  json(body: unknown) { this.body = body; this.headersSent = true; return this; }
  send(body: unknown) { this.body = body; this.headersSent = true; return this; }
  end() { this.headersSent = true; return this; }
}

function rpc(credential: string, method: string, params: unknown, url = '/mcp/v2') {
  return {
    method: 'POST',
    url,
    headers: {
      authorization: `Bearer ${credential}`,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-11-25',
    },
    body: { jsonrpc: '2.0', id: 1, method, params },
    socket: { remoteAddress: '127.0.0.1' },
  } as any;
}

function rpcResult(response: MockResponse): any {
  if (typeof response.body === 'object' && response.body !== null && !Buffer.isBuffer(response.body)) return response.body;
  const text = String(response.body);
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data ? data.slice('data: '.length) : text);
}

async function listTools(handler: (req: any, res: any) => Promise<unknown>, credential: string, url?: string) {
  const response = new MockResponse();
  await handler(rpc(credential, 'tools/list', {}, url), response as any);
  return rpcResult(response).result.tools as { name: string; annotations: Record<string, unknown>; inputSchema: { properties?: Record<string, unknown> } }[];
}

const client = (credential: string, fetchMock: typeof fetch): AuthenticatedClient => ({
  client: {} as any, auth: `Bearer ${credential}`, baseUrl: 'https://api.respan.ai', fetch: fetchMock,
});
const toolNamed = (name: string) => V2_TOOLS.find((tool) => tool.name === name)!;

beforeEach(async () => {
  process.env.OAUTH_SECRET = 'v2-test-secret-that-is-at-least-thirty-two-chars';
  process.env.OAUTH_SESSION_STORE = 'memory';
  resetOAuthConfigForTests();
  await resetSessionStoreForTests();
  setSessionStoreForTests(new InMemorySessionStore());
});

afterEach(() => vi.restoreAllMocks());

describe('the v2 catalog', () => {
  // The diff against the backend spec runs when RESPAN_V2_SPEC points at
  // api_v2/openapi.json (npm run v2:check -- --spec <path|url> does the same).
  it('follows the overlay, carries no tracker references, and matches the spec it was emitted from', () => {
    const committed = readFileSync(new URL('../lib/generated/v2-tools.json', import.meta.url), 'utf8');
    expect(V2_TOOLS.map((tool) => tool.name)).toEqual(V2_TOOL_OVERLAY.map((entry) => entry.operationId));
    for (const tool of V2_TOOLS) {
      expect(tool.isReadOnly, tool.name).toBe(Boolean(V2_TOOL_OVERLAY.find((e) => e.operationId === tool.name)?.isReadOnly));
      if (tool.isReadOnly) expect(tool.method, tool.name).toBe('GET');
      if (['DELETE', 'PATCH', 'PUT'].includes(tool.method)) expect(tool.isDestructive, tool.name).toBe(true);
    }
    expect(committed).not.toMatch(/\bDEV-\d+/);
    if (process.env.RESPAN_V2_SPEC) expect(serializeCatalog(buildCatalog(readFileSync(process.env.RESPAN_V2_SPEC, 'utf8')))).toBe(committed);
  });

  it('includes expanded domain operations, omits duplicate body environment on scores_partial_update, and excludes secret-returning ops', () => {
    const names = new Set(V2_TOOLS.map((tool) => tool.name));
    for (const expected of [
      'caches_list', 'workflows_list', 'dashboards_list', 'scores_partial_update',
      'benchmarks_list', 'ab_tests_list', 'inbox_rules_list', 'tool_connections_list',
      'oauth_integrations_list', 'billing_status_retrieve', 'me_retrieve',
    ]) {
      expect(names.has(expected), expected).toBe(true);
    }
    for (const excluded of ['api_keys_create', 'api_keys_rotate', 'webhooks_create', 'webhooks_rotate']) {
      expect(names.has(excluded), excluded).toBe(false);
    }
    const scoresPatch = toolNamed('scores_partial_update');
    expect(scoresPatch.queryParams).toContain('environment');
    expect(scoresPatch.bodyParams).not.toContain('environment');
    expect(V2_SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(2_048);
    expect(V2_SERVER_INSTRUCTIONS.split('\n\n')[0].length).toBeLessThanOrEqual(512);
  });

  it('compiles arguments, drops server-owned headers and read-only body fields, keeps If-Match', () => {
    const spec = {
      paths: {
        '/v2/things/{id}': {
          patch: {
            operationId: 'things_partial_update',
            description: 'Edit a thing, as agreed (DEV-123).',
            parameters: [
              { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
              { $ref: '#/components/parameters/Project' },
              { name: 'If-Match', in: 'header', required: true, schema: { type: 'string' } },
            ],
            requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } } },
          },
        },
        '/v2/things': { post: { operationId: 'things_create', security: [{ DashboardTokenAuth: [] }] } },
      },
      components: {
        parameters: { Project: { name: 'X-Respan-Project-Id', in: 'header', schema: { type: 'string' } } },
        schemas: { Thing: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string', readOnly: true }, name: { type: 'string' } } } },
      },
    };
    const [tool] = compileV2Tools(spec, [{ operationId: 'things_partial_update' }]);
    expect(tool).toMatchObject({
      name: 'things_partial_update', method: 'PATCH', description: 'Edit a thing, as agreed.',
      pathParams: ['id'], bodyParams: ['name'], ifMatch: 'required', isDestructive: true, isJwtOnly: false,
    });
    expect(tool.inputSchema.required).toEqual(['id', 'if_match', 'name']);
    expect(compileV2Tools(spec, [{ operationId: 'things_create' }])[0].isJwtOnly).toBe(true);
    expect(() => compileV2Tools(spec, [{ operationId: 'things_create', isReadOnly: true }])).toThrow(/only a GET/);
    expect(() => compileV2Tools(spec, [{ operationId: 'things_list' }])).toThrow(/not in the v2 spec/);
    expect(publicText('Shared with them (decision 2) by a grant')).toBe('Shared with them by a grant');
  });

  it('flattens oneOf object request bodies with merged properties and intersected required fields', () => {
    const spec = {
      paths: {
        '/v2/items:try': {
          post: {
            operationId: 'items_try',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    oneOf: [
                      {
                        type: 'object',
                        required: ['kind', 'name', 'definition', 'inputs'],
                        properties: {
                          kind: { type: 'string', enum: ['llm', 'code'] },
                          name: { type: 'string', minLength: 1, description: 'Item name.' },
                          definition: { type: 'object', properties: { prompt: { type: 'string' } } },
                          inputs: { type: 'object' },
                        },
                      },
                      {
                        type: 'object',
                        required: ['kind', 'name', 'definition', 'row_id'],
                        properties: {
                          kind: { type: 'string', enum: ['behavior'], default: 'behavior' },
                          name: { type: ['string', 'null'], maxLength: 128, description: 'Display name.' },
                          definition: { type: 'string', minLength: 3 },
                          row_id: { type: 'string' },
                        },
                      },
                    ],
                  },
                },
              },
            },
          },
        },
      },
    };
    const [tool] = compileV2Tools(spec, [{ operationId: 'items_try' }]);
    expect(tool.bodyParams).toEqual(['kind', 'name', 'definition', 'inputs', 'row_id']);
    expect(tool.inputSchema.required).toEqual(['kind', 'name', 'definition']);
    expect(tool.inputSchema.properties.kind).toEqual({ type: 'string', enum: ['llm', 'code', 'behavior'], default: 'behavior' });
    expect(tool.inputSchema.properties.name).toEqual({ type: ['string', 'null'], description: 'Item name.\n\nDisplay name.' });
    expect(tool.inputSchema.properties.definition.oneOf).toEqual([
      { type: 'object', properties: { prompt: { type: 'string' } } },
      { type: 'string', minLength: 3 },
    ]);
  });

  it('omits explicitly listed optional body parameters that collide with query parameters', () => {
    const spec = {
      paths: {
        '/v2/items/{id}': {
          patch: {
            operationId: 'items_partial_update',
            parameters: [
              { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
              { name: 'kind', in: 'query', required: false, schema: { type: 'string' } },
            ],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['name'],
                    properties: {
                      kind: { type: 'string' },
                      name: { type: 'string' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    expect(() => compileV2Tools(spec, [{ operationId: 'items_partial_update' }])).toThrow(/collision on kind/);
    expect(() => compileV2Tools(spec, [{ operationId: 'items_partial_update', omitBodyParams: ['kind', 'name'] }])).toThrow(/cannot omit required/);
    const [tool] = compileV2Tools(spec, [{ operationId: 'items_partial_update', omitBodyParams: ['kind'] }]);
    expect(tool.queryParams).toEqual(['kind']);
    expect(tool.bodyParams).toEqual(['name']);
  });
});

describe('/mcp/v2', () => {
  it('lists v2 tools with their annotations, hides sign-in-only ones from an API key, and serves only reads at /readonly', async () => {
    const tools = await listTools(v2Handler, API_KEY);
    const names = tools.map((tool) => tool.name);
    expect(names).toContain('prompts_list');
    expect(names).toContain('project_list');
    expect(names).toEqual(expect.arrayContaining(['query_run', 'query_schema_get']));
    expect(tools.find((t) => t.name === 'query_run')?.annotations).toMatchObject({ readOnlyHint: true });
    expect(names).not.toContain('evaluators_suggest');
    expect(tools.find((t) => t.name === 'prompts_list')?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find((t) => t.name === 'prompts_destroy')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === 'prompts_create')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect((await listTools(v2Handler, JWT)).map((tool) => tool.name)).toContain('evaluators_suggest');
    const readOnly = (await listTools(v2ReadOnlyHandler, JWT, '/mcp/v2/readonly')).map((tool) => tool.name);
    expect(readOnly.sort()).toEqual([...V2_TOOLS.filter((tool) => tool.isReadOnly).map((tool) => tool.name), 'project_list', 'query_run', 'query_schema_get', 'tool_run', 'tool_search'].sort());
  });

  it('serves the compact eager surface by default and finds folded tools via tool_search', async () => {
    const prev = process.env.RESPAN_MCP_LIST_ALL;
    delete process.env.RESPAN_MCP_LIST_ALL;
    try {
      const listed = (await listTools(v2Handler, API_KEY)).map((tool) => tool.name);
      expect(listed).toEqual(expect.arrayContaining([
        'query_run', 'query_schema_get', 'prompts_list', 'evaluators_list', 'tool_search', 'tool_run', 'log_create',
      ]));
      expect(listed.length).toBe(14);
      expect(listed).not.toContain('caches_list');

      const searchRes = new MockResponse();
      await v2Handler(rpc(API_KEY, 'tools/call', { name: 'tool_search', arguments: { keywords: 'caches' } }), searchRes as any);
      const found = JSON.parse(rpcResult(searchRes).result.content[0].text).tools as { name: string }[];
      expect(found.map((t) => t.name)).toContain('caches_list');

      const legacyRes = new MockResponse();
      await v2Handler(rpc(API_KEY, 'tools/call', { name: 'span_list', arguments: {} }), legacyRes as any);
      const legacyError = JSON.parse(rpcResult(legacyRes).result.content[0].text).error;
      expect(legacyError.code).toBe('tool_replaced');
      expect(legacyError.message).toContain('query_run');

      const runLegacyRes = new MockResponse();
      await v2Handler(rpc(API_KEY, 'tools/call', { name: 'tool_run', arguments: { name: 'monitor_list', arguments: {} } }), runLegacyRes as any);
      const runLegacyError = JSON.parse(rpcResult(runLegacyRes).result.content[0].text).error;
      expect(runLegacyError.code).toBe('tool_replaced');
      expect(runLegacyError.message).toContain('workflows_list');
    } finally {
      if (prev === undefined) delete process.env.RESPAN_MCP_LIST_ALL;
      else process.env.RESPAN_MCP_LIST_ALL = prev;
    }
  });

  it('binds sign-in tokens to the realm resource (read scope at /readonly) and publishes resource metadata per URL', async () => {
    const start = (resource: string) => new OAuthBroker({
      config: loadOAuthConfig({ ...process.env, MCP_PUBLIC_BASE_URL: 'https://mcp.respan.ai' }),
      store: new InMemorySessionStore(),
    }).startAuthorization({
      realm: 'platform', clientId: 'enc_client', clientName: 'v2', redirectUri: 'http://127.0.0.1/callback',
      clientState: 'state', codeChallenge: 'c'.repeat(43), resource,
    });
    const full = await start('https://mcp.respan.ai/mcp/v2');
    expect(full.transaction.resource).toBe('https://mcp.respan.ai/mcp');
    expect(full.transaction.requestedScope).not.toBe('mcp:read');
    const readOnly = await start('https://mcp.respan.ai/mcp/v2/readonly');
    expect(readOnly.transaction.resource).toBe('https://mcp.respan.ai/mcp');
    expect(readOnly.transaction.requestedScope).toBe('mcp:read');
    await expect(start('https://mcp.respan.ai/mcp/v3')).rejects.toThrow(/Invalid OAuth resource/);

    process.env.MCP_PUBLIC_BASE_URL = 'https://mcp.respan.ai';
    const fullMetadata = new MockResponse();
    v2ResourceMetadata({ method: 'GET' } as any, fullMetadata as any);
    expect(fullMetadata.body.resource).toBe('https://mcp.respan.ai/mcp/v2');
    const readOnlyMetadata = new MockResponse();
    v2ReadOnlyResourceMetadata({ method: 'GET' } as any, readOnlyMetadata as any);
    expect(readOnlyMetadata.body).toMatchObject({ resource: 'https://mcp.respan.ai/mcp/v2/readonly', scopes_supported: ['mcp:read'] });
  });
});

describe('callV2Tool', () => {
  it("sends a sign-in's project, If-Match and the body, returns the answer with its ETag, and passes problem+json through", async () => {
    const answer = '{"id":"abc","name":"renamed"}';
    const fetchMock = vi.fn(async () => new Response(answer, { status: 200, headers: { etag: '"v2"' } }));
    const result = await callV2Tool(
      client(JWT, fetchMock as any), toolNamed('prompts_partial_update'),
      { id: 'abc', if_match: '"v1"', name: 'renamed' }, async () => PROJECT,
    );
    expect(result.content).toEqual([{ type: 'text', text: answer }, { type: 'text', text: 'ETag: "v2"' }]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(url).toBe('https://api.respan.ai/v2/prompts/abc');
    expect(headers.get('X-Respan-Project-Id')).toBe(PROJECT);
    expect(headers.get('If-Match')).toBe('"v1"');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ name: 'renamed' });

    const problem = '{"type":"about:blank","title":"Not Found","status":404,"detail":"No prompt with that id."}';
    const notFound = vi.fn(async () => new Response(problem, { status: 404, headers: { 'content-type': 'application/problem+json' } }));
    expect(await callV2Tool(client(API_KEY, notFound as any), toolNamed('prompts_retrieve'), { id: 'abc' }, async () => undefined))
      .toEqual({ content: [{ type: 'text', text: problem }], isError: true });
    expect(new Headers((notFound.mock.calls[0] as unknown as [string, RequestInit])[1].headers).has('X-Respan-Project-Id')).toBe(false);
  });

  it('refuses a path argument that would resolve to another path, and trims a list page past the budget', async () => {
    const refused = vi.fn();
    for (const badId of ['.', '..', 'a/b', 'a:b', '']) {
      expect((await callV2Tool(client(API_KEY, refused as any), toolNamed('prompts_retrieve'), { id: badId }, async () => undefined)).isError, badId).toBe(true);
    }
    expect(refused).not.toHaveBeenCalled();

    const rows = Array.from({ length: 50 }, (_, i) => ({ id: i, text: 'x'.repeat(1_000) }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: rows, next_cursor: 'c2' })));
    const result = await callV2Tool(client(API_KEY, fetchMock as any), toolNamed('prompts_list'), {}, async () => undefined);
    const text = (result.content[0] as { text: string }).text;
    expect(text.length).toBeLessThanOrEqual(V2_RESULT_MAX_CHARS);
    expect(JSON.parse(text).data.length).toBeLessThan(50);
    expect(JSON.parse(text).next_cursor).toBeNull();
  });

  it('exposes in_project only on non-workspace v2 tools for sign-in sessions and prefers it over the active project', async () => {
    const jwtTools = await listTools(v2Handler, JWT);
    expect(jwtTools.find((t) => t.name === 'prompts_list')?.inputSchema.properties).toHaveProperty('in_project');
    const workspaceTool = jwtTools.find((t) => t.name.startsWith('workspaces_'));
    expect(workspaceTool?.inputSchema.properties ?? {}).not.toHaveProperty('in_project');
    const apiKeyTools = await listTools(v2Handler, API_KEY);
    expect(apiKeyTools.find((t) => t.name === 'prompts_list')?.inputSchema.properties ?? {}).not.toHaveProperty('in_project');

    const resolveActive = vi.fn(async () => PROJECT);
    const fetchMock = vi.fn(async () => new Response('{"data":[]}', { status: 200 }));
    await callV2Tool(client(JWT, fetchMock as any), toolNamed('prompts_list'), { in_project: 'proj-override' }, resolveActive);
    expect(resolveActive).not.toHaveBeenCalled();
    const headers = new Headers((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers);
    expect(headers.get('X-Respan-Project-Id')).toBe('proj-override');

    const apiKeyFetch = vi.fn(async () => new Response('{"data":[]}', { status: 200 }));
    await callV2Tool(client(API_KEY, apiKeyFetch as any), toolNamed('prompts_list'), { in_project: 'proj-override' }, async () => undefined);
    expect(new Headers((apiKeyFetch.mock.calls[0] as unknown as [string, RequestInit])[1].headers).has('X-Respan-Project-Id')).toBe(false);
  });
});
