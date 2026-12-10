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
import { V2_RESULT_MAX_CHARS, V2_TOOLS, callV2Tool } from '../lib/v2/tools.js';
import { buildCatalog, serializeCatalog } from '../scripts/emit-v2-tools.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';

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
  return rpcResult(response).result.tools as { name: string; annotations: Record<string, unknown> }[];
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

describe('the generated v2 catalog', () => {
  it('names every tool by an overlay operationId, in overlay order, read-only only for GETs', () => {
    expect(V2_TOOLS.map((tool) => tool.name)).toEqual(V2_TOOL_OVERLAY.map((entry) => entry.operationId));
    for (const tool of V2_TOOLS) {
      expect(tool.isReadOnly, tool.name).toBe(Boolean(V2_TOOL_OVERLAY.find((e) => e.operationId === tool.name)?.isReadOnly));
      if (tool.isReadOnly) expect(tool.method, tool.name).toBe('GET');
      if (['DELETE', 'PATCH', 'PUT'].includes(tool.method)) expect(tool.isDestructive, tool.name).toBe(true);
    }
  });

  it('carries no internal tracker references', () => {
    expect(readFileSync(new URL('../lib/generated/v2-tools.json', import.meta.url), 'utf8')).not.toMatch(/\bDEV-\d+/);
  });

  // The diff against the backend spec: set RESPAN_V2_SPEC to api_v2/openapi.json
  // (npm run v2:check -- --spec <path|url> does the same from the command line).
  it.skipIf(!process.env.RESPAN_V2_SPEC)('matches the v2 spec it was emitted from', () => {
    const committed = readFileSync(new URL('../lib/generated/v2-tools.json', import.meta.url), 'utf8');
    expect(serializeCatalog(buildCatalog(readFileSync(process.env.RESPAN_V2_SPEC!, 'utf8')))).toBe(committed);
  });
});

describe('compileV2Tools', () => {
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
      schemas: {
        Thing: {
          type: 'object',
          required: ['id', 'name'],
          properties: { id: { type: 'string', readOnly: true }, name: { type: 'string' } },
        },
      },
    },
  };

  it('compiles arguments, drops server-owned headers and read-only body fields, keeps If-Match', () => {
    const [tool] = compileV2Tools(spec, [{ operationId: 'things_partial_update' }]);
    expect(tool).toMatchObject({
      name: 'things_partial_update',
      method: 'PATCH',
      description: 'Edit a thing, as agreed.',
      pathParams: ['id'],
      bodyParams: ['name'],
      ifMatch: 'required',
      isDestructive: true,
      isJwtOnly: false,
    });
    expect(tool.inputSchema.required).toEqual(['id', 'if_match', 'name']);
  });

  it('marks dashboard-token-only operations and refuses a read-only POST or an unknown id', () => {
    expect(compileV2Tools(spec, [{ operationId: 'things_create' }])[0].isJwtOnly).toBe(true);
    expect(() => compileV2Tools(spec, [{ operationId: 'things_create', isReadOnly: true }])).toThrow(/only a GET/);
    expect(() => compileV2Tools(spec, [{ operationId: 'things_list' }])).toThrow(/not in the v2 spec/);
    expect(publicText('Shared with them (decision 2) by a grant')).toBe('Shared with them by a grant');
  });
});

describe('/mcp/v2', () => {
  it('lists v2 tools with their annotations, and hides sign-in-only operations from an API key', async () => {
    const tools = await listTools(v2Handler, API_KEY);
    const names = tools.map((tool) => tool.name);
    expect(names).toContain('prompts_list');
    expect(names).toContain('project_list');
    expect(names).not.toContain('behaviors_suggest');
    expect(tools.find((t) => t.name === 'prompts_list')?.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.find((t) => t.name === 'prompts_destroy')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.find((t) => t.name === 'prompts_create')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect((await listTools(v2Handler, JWT)).map((tool) => tool.name)).toContain('behaviors_suggest');
  });

  it('serves only read-only operations at /mcp/v2/readonly', async () => {
    const names = (await listTools(v2ReadOnlyHandler, JWT, '/mcp/v2/readonly')).map((tool) => tool.name);
    const reads = V2_TOOLS.filter((tool) => tool.isReadOnly).map((tool) => tool.name);
    expect(names.sort()).toEqual([...reads, 'project_list'].sort());
  });
});

describe('/mcp/v2 sign-in', () => {
  const start = (resource: string) => new OAuthBroker({
    config: loadOAuthConfig({ ...process.env, MCP_PUBLIC_BASE_URL: 'https://mcp.respan.ai' }),
    store: new InMemorySessionStore(),
  }).startAuthorization({
    realm: 'platform', clientId: 'enc_client', clientName: 'v2', redirectUri: 'http://127.0.0.1/callback',
    clientState: 'state', codeChallenge: 'c'.repeat(43), resource,
  });

  it('binds /mcp/v2 tokens to the realm resource, and /mcp/v2/readonly to read scope', async () => {
    const full = await start('https://mcp.respan.ai/mcp/v2');
    expect(full.transaction.resource).toBe('https://mcp.respan.ai/mcp');
    expect(full.transaction.requestedScope).not.toBe('mcp:read');
    const readOnly = await start('https://mcp.respan.ai/mcp/v2/readonly');
    expect(readOnly.transaction.resource).toBe('https://mcp.respan.ai/mcp');
    expect(readOnly.transaction.requestedScope).toBe('mcp:read');
    await expect(start('https://mcp.respan.ai/mcp/v3')).rejects.toThrow(/Invalid OAuth resource/);
  });

  it('publishes resource metadata for each v2 URL', () => {
    process.env.MCP_PUBLIC_BASE_URL = 'https://mcp.respan.ai';
    const full = new MockResponse();
    v2ResourceMetadata({ method: 'GET' } as any, full as any);
    expect(full.body.resource).toBe('https://mcp.respan.ai/mcp/v2');
    const readOnly = new MockResponse();
    v2ReadOnlyResourceMetadata({ method: 'GET' } as any, readOnly as any);
    expect(readOnly.body).toMatchObject({ resource: 'https://mcp.respan.ai/mcp/v2/readonly', scopes_supported: ['mcp:read'] });
  });
});

describe('callV2Tool', () => {
  it('passes a problem+json error through unchanged, and pins no project for an API key', async () => {
    const problem = '{"type":"about:blank","title":"Not Found","status":404,"detail":"No prompt with that id."}';
    const fetchMock = vi.fn(async () => new Response(problem, { status: 404, headers: { 'content-type': 'application/problem+json' } }));
    const result = await callV2Tool(client(API_KEY, fetchMock as any), toolNamed('prompts_retrieve'), { id: 'abc' }, async () => undefined);
    expect(result).toEqual({ content: [{ type: 'text', text: problem }], isError: true });
    const [url, init] = (fetchMock.mock.calls[0] as unknown) as [string, RequestInit];
    expect(url).toBe('https://api.respan.ai/v2/prompts/abc');
    expect(new Headers(init.headers).has('X-Respan-Project-Id')).toBe(false);
  });

  it("sends a sign-in's project, If-Match and the body, and returns the answer with its ETag", async () => {
    const answer = '{"id":"abc","name":"renamed"}';
    const fetchMock = vi.fn(async () => new Response(answer, { status: 200, headers: { etag: '"v2"' } }));
    const result = await callV2Tool(
      client(JWT, fetchMock as any), toolNamed('prompts_partial_update'),
      { id: 'abc', if_match: '"v1"', name: 'renamed' }, async () => PROJECT,
    );
    expect(result.content).toEqual([{ type: 'text', text: answer }, { type: 'text', text: 'ETag: "v2"' }]);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const headers = new Headers(init.headers);
    expect(headers.get('X-Respan-Project-Id')).toBe(PROJECT);
    expect(headers.get('If-Match')).toBe('"v1"');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ name: 'renamed' });
  });

  it('refuses a path argument that would resolve to another path', async () => {
    const fetchMock = vi.fn();
    const result = await callV2Tool(client(API_KEY, fetchMock as any), toolNamed('prompts_retrieve'), { id: '..' }, async () => undefined);
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('trims a list page past the budget and clears its cursor', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ id: i, text: 'x'.repeat(1_000) }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: rows, next_cursor: 'c2' })));
    const result = await callV2Tool(client(API_KEY, fetchMock as any), toolNamed('prompts_list'), {}, async () => undefined);
    const page = JSON.parse((result.content[0] as { text: string }).text);
    expect((result.content[0] as { text: string }).text.length).toBeLessThanOrEqual(V2_RESULT_MAX_CHARS);
    expect(page.data.length).toBeLessThan(50);
    expect(page.next_cursor).toBeNull();
  });
});
