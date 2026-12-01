import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpHandler, createServer } from '../lib/shared/mcp-handler.js';
import { registerDocTools } from '../lib/docs/tools.js';
import { applyToolPolicy } from '../lib/shared/tool-policy.js';
import { ARGUMENT_ALIASES, TOOL_ALIASES, resolveToolName, rewriteArguments, rewriteToolCallNames } from '../lib/shared/tool-aliases.js';
import { BACKEND_TOOLS } from '../lib/shared/backend-tool.js';
import { PUBLIC_TOOL_NAMES, buildRequest, otherIdForm } from '../lib/shared/backend-route.js';
import { BACKEND_ROUTES } from '../lib/shared/backend-routes.js';

// These tests cover the whole tool surface, not only the tools listed by default.
process.env.RESPAN_MCP_LIST_ALL = '1';

async function toolNames(server: McpServer): Promise<string[]> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'alias-test', version: '0.0.0' });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((tool) => tool.name);
}

async function allToolNames(): Promise<Set<string>> {
  const docs = new McpServer({ name: 'respan-docs', version: '1.0.0' });
  applyToolPolicy(docs);
  registerDocTools(docs);
  return new Set([...await toolNames(createServer(null)), ...await toolNames(docs)]);
}

class MockResponse {
  statusCode = 200;
  headers = new Map<string, string | string[]>();
  body: any;
  headersSent = false;
  setHeader(name: string, value: string | string[]) { this.headers.set(name.toLowerCase(), value); return this; }
  getHeader(name: string) { return this.headers.get(name.toLowerCase()); }
  status(code: number) { this.statusCode = code; return this; }
  json(body: unknown) { this.body = body; this.headersSent = true; return this; }
  send(body: unknown) { this.body = body; this.headersSent = true; return this; }
}

function rpcRequest(method: string, params: unknown, headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    url: '/mcp',
    headers: {
      authorization: 'Bearer sk-respan-test-key',
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-11-25',
      ...headers,
    },
    body: { jsonrpc: '2.0', id: 1, method, params },
    socket: { remoteAddress: '127.0.0.1' },
  } as any;
}

/** The JSON-RPC message in a buffered streamable-HTTP response. */
function rpcResult(response: MockResponse): any {
  const text = String(response.body);
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data ? data.slice('data: '.length) : text);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('tool aliases', () => {
  it('points every old name at a tool that exists, and shadows none', async () => {
    const names = await allToolNames();
    for (const [oldName, newName] of Object.entries(TOOL_ALIASES)) {
      expect(names.has(newName), `${oldName} -> ${newName} is not registered`).toBe(true);
      expect(names.has(oldName), `${oldName} is still registered`).toBe(false);
    }
  });

  it('rewrites old names in tools/call, single and batched, and nothing else', () => {
    const single = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_traces', arguments: {} } };
    expect(rewriteToolCallNames(single)).toEqual(['list_traces']);
    expect(single.params.name).toBe('trace_list');

    const batch = [
      { method: 'tools/call', params: { name: 'get_log_detail' } },
      { method: 'tools/call', params: { name: 'trace_get' } },
      { method: 'tools/list', params: { name: 'list_logs' } },
    ];
    expect(rewriteToolCallNames(batch)).toEqual(['get_log_detail']);
    expect(batch.map((m) => m.params.name)).toEqual(['span_get', 'trace_get', 'list_logs']);

    expect(rewriteToolCallNames(undefined)).toEqual([]);
    expect(resolveToolName('not_a_tool')).toBe('not_a_tool');
  });

  it('moves deprecated id arguments to their public names; the public name wins', () => {
    const call = { method: 'tools/call', params: { name: 'get_log_detail', arguments: { unique_id: 'abc' } } };
    rewriteToolCallNames(call);
    expect(call.params).toEqual({ name: 'span_get', arguments: { span_id: 'abc' } });

    const both: Record<string, unknown> = { log_id: 'old', span_id: 'new', evaluator_id: 'e' };
    expect(rewriteArguments('score_create', both)).toEqual(['log_id']);
    expect(both).toEqual({ span_id: 'new', evaluator_id: 'e' });
    expect(rewriteArguments('trace_list', { unique_id: 'x' })).toEqual([]);

    // session_identifier is the session name; the old ones still reach it.
    for (const old of ['session_id', 'thread_identifier', 'thread_id']) {
      const args: Record<string, unknown> = { [old]: 's1' };
      expect(rewriteArguments('session_get', args)).toEqual([old]);
      expect(args).toEqual({ session_identifier: 's1' });
    }
  });

  it('serves thread_* as session_* and log_* as span_*, under the backend routes', () => {
    expect(resolveToolName('thread_list')).toBe('session_list');
    expect(resolveToolName('log_get')).toBe('span_get');
    expect(resolveToolName('list_logs')).toBe('span_list');
    expect(resolveToolName('log_filter_schema_get')).toBe('span_filter_schema_get');
    const args: Record<string, unknown> = { thread_identifier: 's1' };
    const call = { method: 'tools/call', params: { name: 'thread_get', arguments: args } };
    expect(rewriteToolCallNames(call)).toEqual(['thread_get']);
    expect(call.params).toEqual({ name: 'session_get', arguments: { session_identifier: 's1' } });
  });

  it('writes a trace id in its other form', () => {
    expect(otherIdForm('fe77889a755a96c85410be6d6b8ef526')).toBe('fe77889a-755a-96c8-5410-be6d6b8ef526');
    expect(otherIdForm('FE77889A-755A-96C8-5410-BE6D6B8EF526')).toBe('FE77889A755A96C85410BE6D6B8EF526');
    expect(otherIdForm('gwreq_1')).toBeUndefined();
    expect(otherIdForm(undefined)).toBeUndefined();
  });

  it('sends score_create\'s span_id as log_id', () => {
    const { body } = buildRequest(BACKEND_ROUTES.score_create, { span_id: 's1', evaluator_id: 'e1', boolean_value: true });
    expect(body).toEqual({ log_id: 's1', evaluator_id: 'e1', boolean_value: true });
    expect(buildRequest(BACKEND_ROUTES.log_get, { span_id: 'a/b' }).path).toBe('/clickhouse/request-logs/a%2Fb/');
    expect(buildRequest(BACKEND_ROUTES.thread_get, { session_identifier: 'chat 1' }).path).toBe('/clickhouse/threads/chat%201/');
  });

  it('sends log_summary\'s old polarity-counts argument under its is_including_ name', () => {
    const args: Record<string, unknown> = { start_time: 's', end_time: 'e', behavior_polarity_counts: true };
    expect(rewriteArguments('span_summary', args)).toEqual(['behavior_polarity_counts']);
    expect(args).toEqual({ start_time: 's', end_time: 'e', is_including_behavior_polarity_counts: true });
    const { body } = buildRequest(BACKEND_ROUTES.log_summary, args);
    expect(body).toMatchObject({ is_including_behavior_polarity_counts: true });
    expect(body).not.toHaveProperty('behavior_polarity_counts');
  });

  it('points every deprecated argument at a public name the tool takes', () => {
    for (const [tool, aliases] of Object.entries(ARGUMENT_ALIASES)) {
      const backendName = Object.keys(PUBLIC_TOOL_NAMES).find((name) => PUBLIC_TOOL_NAMES[name] === tool) ?? tool;
      const properties = BACKEND_TOOLS.get(backendName)?.inputSchema.properties ?? {};
      for (const [old, current] of Object.entries(aliases)) {
        expect(current in properties, `${tool}: ${current} is not an argument`).toBe(true);
        expect(old in properties, `${tool}: ${old} is still an argument`).toBe(false);
      }
    }
  });

  it('accepts old names in the Respan-Enabled-Tools header', async () => {
    const handler = createMcpHandler('https://api.respan.ai', '/.well-known/oauth-protected-resource', 'platform');
    const response = new MockResponse();
    await handler(rpcRequest('tools/list', {}, { 'respan-enabled-tools': 'list_traces, get_trace_tree, behavior_list' }), response as any);
    expect(response.statusCode).toBe(200);
    const names = rpcResult(response).result.tools.map((tool: { name: string }) => tool.name).sort();
    expect(names).toEqual(['behavior_list', 'trace_get', 'trace_list']);
  });

  it('discovers and calls a product-renamed tool through its compatible backend name', async () => {
    const handler = createMcpHandler('https://api.respan.ai', '/.well-known/oauth-protected-resource', 'platform');
    const listed = new MockResponse();
    await handler(rpcRequest('tools/list', {}, { 'respan-enabled-tools': 'dashboard_llm_metrics_summary,workspace_current' }), listed as any);
    expect(rpcResult(listed).result.tools.map((t: any) => t.name).sort()).toEqual(['metric_summary', 'project_get']);
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ number_of_requests: 2 }), { status: 200 }));
    const called = new MockResponse();
    await handler(rpcRequest('tools/call', { name: 'dashboard_llm_metrics_summary', arguments: {} }, { 'respan-enabled-tools': 'metric_summary' }), called as any);
    expect(rpcResult(called).result.isError).toBeFalsy();
    expect(String(fetchMock.mock.calls[0][0])).toContain('/clickhouse/dashboard/llm-metrics/summary/');
  });

  it('runs a tools/call that uses an old name', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify({ trace_unique_id: 'abc', span_tree: [] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    const handler = createMcpHandler('https://api.respan.ai', '/.well-known/oauth-protected-resource', 'platform');
    const response = new MockResponse();
    await handler(rpcRequest('tools/call', { name: 'get_trace_tree', arguments: { trace_id: 'abc' } }), response as any);
    expect(response.statusCode).toBe(200);
    expect(rpcResult(response).result.isError).toBeFalsy();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.respan.ai/api/traces/abc/');
  });
});
