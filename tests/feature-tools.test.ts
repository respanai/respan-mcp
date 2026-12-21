import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/shared/mcp-handler.js';
import { fitFilterSchema } from '../lib/production/filter-schema.js';
import { fitQueryResult } from '../lib/production/query.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';

async function fixture(responses: Array<{ status?: number; body: unknown }> = [{ body: {} }]) {
  let index = 0;
  const fetch = vi.fn(async () => {
    const response = responses[Math.min(index++, responses.length - 1)];
    return new Response(JSON.stringify(response.body), { status: response.status ?? 200 });
  });
  const auth = { auth: 'Bearer fixture', baseUrl: 'https://api.example.invalid', fetch } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth).connect(b);
  const client = new Client({ name: 'feature-test', version: '1' });
  await client.connect(a);
  const call = (i = 0) => {
    const [url, init] = fetch.mock.calls[i] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    return { method: init.method, path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), body: init.body ? JSON.parse(String(init.body)) : undefined };
  };
  return { client, fetch, call };
}
const window = { start_time: '2026-10-01T00:00:00Z', end_time: '2026-10-02T00:00:00Z' };
const text = (result: any): string => result.content[0].text;

describe('model_usage_list filters', () => {
  it('forwards filters the breakdown endpoint compiles', async () => {
    const { client, call } = await fixture();
    try {
      const filters = { provider_id: { operator: '', value: 'anthropic' } };
      await client.callTool({ name: 'model_usage_list', arguments: { ...window, filters } });
      expect(call().body).toEqual({ filters });
    } finally { await client.close(); }
  });

  it('rejects filters the breakdown endpoint cannot compile before issuing a request', async () => {
    const { client, fetch } = await fixture();
    try {
      for (const field of ['behaviors', 'topics', 'fault_domain', 'messages_smart', 'unique_organization_id', 'organization_id']) {
        const result = await client.callTool({ name: 'model_usage_list', arguments: { ...window, filters: { [field]: { operator: '', value: 'x' } } } });
        expect(result.isError, field).toBe(true);
        expect(text(result), field).toContain(`Cannot filter by ${field}`);
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });
});

describe('custom behavior live scoring', () => {
  it('sends is_scoring_live_traffic on create and on update', async () => {
    const { client, call } = await fixture([{ body: { id: 'b1' } }]);
    try {
      await client.callTool({ name: 'custom_behavior_create', arguments: { name: 'Refund', description: 'The user asks for a refund.', polarity: 'negative', is_scoring_live_traffic: true } });
      expect(call(0)).toEqual({ method: 'POST', path: '/v2/evaluators', query: {}, body: { kind: 'behavior', name: 'Refund', description: 'The user asks for a refund.', polarity: 'negative', is_scoring_live_traffic: true } });
      await client.callTool({ name: 'custom_behavior_update', arguments: { behavior_id: 'b1', is_scoring_live_traffic: false } });
      expect(call(1)).toEqual({ method: 'PATCH', path: '/v2/evaluators/b1', query: {}, body: { is_scoring_live_traffic: false } });
    } finally { await client.close(); }
  });

  it('checks one definition or a batch, and drafts suggestions', async () => {
    const { client, call } = await fixture();
    try {
      await client.callTool({ name: 'custom_behavior_analyze', arguments: { description: 'The user asks for a refund.' } });
      expect(call(0)).toEqual({ method: 'POST', path: '/v2/evaluators:analyze', query: {}, body: { descriptions: ['The user asks for a refund.'] } });
      await client.callTool({ name: 'custom_behavior_analyze', arguments: { descriptions: ['a', 'b'] } });
      expect(call(1)).toEqual({ method: 'POST', path: '/v2/evaluators:analyze', query: {}, body: { descriptions: ['a', 'b'] } });
      // The API reads the project's existing behaviors itself.
      await client.callTool({ name: 'custom_behavior_suggest', arguments: { agent_description: 'A support bot.', existing_behaviors: [{ name: 'Refund' }] } });
      expect(call(2)).toEqual({ method: 'POST', path: '/v2/evaluators:suggest', query: {}, body: { agent_description: 'A support bot.' } });
    } finally { await client.close(); }
  });
});

describe('pii and custom guardrail tools', () => {
  it('route to the PII and custom guardrail endpoints', async () => {
    const { client, call } = await fixture([{ body: { id: 'g1', name: 'n', description: 'd' } }]);
    try {
      await client.callTool({ name: 'pii_preview', arguments: { text: 'Mail jane@example.com', sensitivity: 'LIKELY' } });
      expect(call(0)).toMatchObject({ method: 'POST', path: '/api/guardrails/pii/preview/', body: { text: 'Mail jane@example.com', sensitivity: 'LIKELY' } });
      await client.callTool({ name: 'pii_settings_update', arguments: { is_telemetry_enabled: true } });
      expect(call(1)).toMatchObject({ method: 'PATCH', path: '/api/guardrails/pii/settings/', body: { is_telemetry_enabled: true } });
      await client.callTool({ name: 'custom_guardrail_get', arguments: { guardrail_id: 'g1' } });
      expect(call(2)).toMatchObject({ method: 'GET', path: '/api/guardrails/behaviors/custom/g1/' });
    } finally { await client.close(); }
  });
});

describe('span_filter_schema_get', () => {
  it('reads the backend filter schema with a GET and passes the environment', async () => {
    const schema = { filters: [{ metric: 'latency', percentiles: { p90: 4.4 } }], operators: {}, measurements: { is_measured: true } };
    const { client, call } = await fixture([{ body: schema }]);
    try {
      const result = await client.callTool({ name: 'span_filter_schema_get', arguments: { environment: 'prod' } });
      expect(call()).toEqual({ path: '/api/request-logs/filter-schema/', method: 'GET', query: { environment: 'prod' }, body: undefined });
      expect(JSON.parse(text(result))).toEqual(schema);
    } finally { await client.close(); }
  });

  it('says the backend lacks the endpoint when it answers 404', async () => {
    const { client } = await fixture([{ status: 404, body: { detail: 'Not found.' } }]);
    try {
      const result = await client.callTool({ name: 'span_filter_schema_get', arguments: {} });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('not available on this Respan backend');
    } finally { await client.close(); }
  });

  it('drops whole metadata example values first, keeping closed vocabularies whole', async () => {
    const value = 'tenant-value-0000000';
    const status = { metric: 'status', operators: [''], example_values: ['success', 'failed'], value_count: 2, value_labels: { failed: 'Error' } };
    const metadata = Array.from({ length: 100 }, (_, i) => ({
      metric: `metadata__key_${i}`,
      operators: ['', 'in'],
      example_values: Array.from({ length: 30 }, (__, j) => `${value}${j}`),
    }));
    const { client } = await fixture([{ body: { filters: [status, ...metadata], operators: {}, measurements: { is_measured: true } } }]);
    try {
      const result = await client.callTool({ name: 'span_filter_schema_get', arguments: {} });
      const body = JSON.parse(text(result));
      expect(text(result).length).toBeLessThanOrEqual(40_000);
      expect(body.filters).toHaveLength(101);
      expect(body.filters[0]).toEqual(status);
      expect(body.filters[1].example_values).toEqual(Array.from({ length: 10 }, (_, j) => `${value}${j}`));
    } finally { await client.close(); }
  });

  it('drops the labels of values it drops, then metadata keys as a last resort', () => {
    const ids = Array.from({ length: 30 }, (_, j) => `prompt-${j}`);
    const prompt = {
      metric: 'prompt_id',
      example_values: ids,
      value_count: 30,
      value_labels: Object.fromEntries(ids.map((id) => [id, 'x'.repeat(2_000)])),
    };
    const metadata = Array.from({ length: 100 }, (_, i) => ({ metric: `metadata__${'k'.repeat(400)}${i}` }));

    const body = JSON.parse(fitFilterSchema({ filters: [prompt, ...metadata], metadata_filters_omitted: 5 }));

    expect(body.filters).toEqual([{ ...prompt, example_values: ids.slice(0, 3), value_labels: Object.fromEntries(ids.slice(0, 3).map((id) => [id, 'x'.repeat(2_000)])) }]);
    expect(body.metadata_filters_omitted).toBe(105);
  });

  it('still reports other backend errors', async () => {
    const { client } = await fixture([{ status: 403, body: 'denied' }]);
    try {
      const result = await client.callTool({ name: 'span_filter_schema_get', arguments: {} });
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/403/);
    } finally { await client.close(); }
  });
});

describe('ab_test tools', () => {
  const split = {
    id: 'ab1', name: 'nano vs haiku', created_at: '2026-11-24T06:59:15Z', running_status: 'running', skipped_sessions: 0,
    run_config: { model: 'gpt-4o-mini', live_sampling: { mode: 'split', budget_usd: 1, sampling_rate: 0.7,
      variants: [{ name: 'nano', model: 'gpt-4.1-nano', sampling_rate: 0.35 }, { name: 'haiku', model: 'claude-haiku-4-5', sampling_rate: 0.35 }] } },
  };

  it('ab_test_summary reads each split side\'s calls and sessions by its metadata', async () => {
    const calls = (cost: number) => ({ body: { number_of_requests: 8, total_cost: cost, avg_latency: 0.5, total_tokens: 100 } });
    const sessions = { body: { total_count: 4 } };
    const { client, call, fetch } = await fixture([{ body: split }, calls(0.1), sessions, calls(0.2), sessions, calls(0.3), sessions]);
    try {
      const result = await client.callTool({ name: 'ab_test_summary', arguments: { ab_test_id: 'ab1' } });
      expect(call(0)).toMatchObject({ method: 'GET', path: '/api/datasets/ab1/versions/ab1/' });
      expect(fetch).toHaveBeenCalledTimes(7);
      const reads = [1, 2, 3, 4, 5, 6].map((i) => call(i));
      expect(new Set(reads.map((c) => c.path))).toEqual(new Set(['/api/request-logs/summary/', '/clickhouse/threads/summary/']));
      expect(new Set(reads.map((c) => c.body.filters.metadata__ab_test_side.value))).toEqual(new Set(['primary', 'nano', 'haiku']));
      expect(reads.every((c) => c.body.filters.metadata__ab_test_id.value === 'ab1' && c.query.start_time === split.created_at)).toBe(true);
      const data = JSON.parse(text(result));
      expect(data.running_status).toBe('running');
      expect(data.sampling_rate).toBe(0.7);
      const sides = Object.entries(data.ab_test_side) as Array<[string, any]>;
      expect(sides.map(([name, s]) => [name, s.model])).toEqual([['primary', null], ['nano', 'gpt-4.1-nano'], ['haiku', 'claude-haiku-4-5']]);
      expect(sides.every(([, s]) => s.total_count === 4 && s.number_of_requests === 8 && s.avg_latency === 0.5)).toBe(true);
      expect(sides.map(([, s]) => s.total_cost)).toEqual([0.1, 0.2, 0.3]);
    } finally { await client.close(); }
  });

  it('ab_test_create starts a test on a dataset, or makes its own', async () => {
    const { client, call } = await fixture([{ body: { id: 'v' } }, { body: { id: 'v' } }]);
    const live_sampling = { mode: 'split', budget_usd: 1, expires_at: '2026-12-31T00:00:00Z', variants: [{ name: 'nano', model: 'gpt-4.1-nano', sampling_rate: 0.05 }] };
    try {
      await client.callTool({ name: 'ab_test_create', arguments: { dataset_id: 'ds1', name: 't', live_sampling, user_confirmation: 'ds1' } });
      await client.callTool({ name: 'ab_test_create', arguments: { name: 't', live_sampling, user_confirmation: 't' } });
      expect(call(0)).toMatchObject({ method: 'POST', path: '/api/datasets/ds1/versions/', body: { name: 't', live_sampling } });
      expect(call(1)).toMatchObject({ method: 'POST', path: '/api/datasets/', body: { name: 't', live_sampling } });
    } finally { await client.close(); }
  });

  it('ab_test_update takes exactly one change per call', async () => {
    const { client, fetch } = await fixture();
    try {
      const both = await client.callTool({ name: 'ab_test_update', arguments: { ab_test_id: 'ab1', status: 'paused', live_sampling: { budget_usd: 5 }, user_confirmation: 'ab1' } });
      const neither = await client.callTool({ name: 'ab_test_update', arguments: { ab_test_id: 'ab1', user_confirmation: 'ab1' } });
      expect(both.isError).toBe(true);
      expect(text(both)).toContain('only one of: status, live_sampling');
      expect(neither.isError).toBe(true);
      expect(text(neither)).toContain('one of: status, live_sampling');
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('ab_test_stop stops the run', async () => {
    const { client, call } = await fixture();
    try {
      await client.callTool({ name: 'ab_test_stop', arguments: { ab_test_id: 'ab1', user_confirmation: 'ab1' } });
      expect(call()).toEqual({ method: 'PATCH', path: '/api/datasets/ab1/run/', query: {}, body: { status: 'stopped' } });
    } finally { await client.close(); }
  });
});

describe('typed confirmation on destructive and credit-spending tools', () => {
  const AB_LIVE_SAMPLING = { mode: 'shadow', sampling_rate: 0.1, budget_usd: 5, expires_at: '2026-12-31T00:00:00Z' };
  // [tool, arguments without user_confirmation, the id the user types, the request it sends]
  const BY_ID: ReadonlyArray<readonly [string, Record<string, unknown>, string, { method: string; path: string }]> = [
    ['ab_test_stop', { ab_test_id: 'ab1' }, 'ab1', { method: 'PATCH', path: '/api/datasets/ab1/run/' }],
    ['dataset_version_cancel', { dataset_id: 'v1' }, 'v1', { method: 'PATCH', path: '/api/datasets/v1/run/' }],
    ['automation_undeploy', { automation_id: 'w1' }, 'w1', { method: 'DELETE', path: '/api/workflows/w1/deployments/' }],
    ['evaluator_undeploy', { evaluator_id: 'w2' }, 'w2', { method: 'DELETE', path: '/api/workflows/w2/deployments/' }],
    ['monitor_undeploy', { monitor_id: 'w3' }, 'w3', { method: 'DELETE', path: '/api/workflows/w3/deployments/' }],
    ['report_undeploy', { report_id: 'w4' }, 'w4', { method: 'DELETE', path: '/api/workflows/w4/deployments/' }],
    ['custom_behavior_delete', { behavior_id: 'b1' }, 'b1', { method: 'DELETE', path: '/v2/evaluators/b1' }],
    ['dataset_log_bulk_delete', { dataset_id: 'd1', unique_ids: ['r1', 'r2'] }, 'd1', { method: 'DELETE', path: '/api/datasets/d1/logs/import/' }],
    ['dataset_log_delete', { dataset_id: 'd1', unique_id: 'r1' }, 'r1', { method: 'DELETE', path: '/api/datasets/d1/logs/r1/' }],
    ['inbox_rule_delete', { rule_id: 'i1' }, 'i1', { method: 'DELETE', path: '/api/triage/rules/i1/' }],
    ['notification_method_delete', { notification_method_id: 'n1' }, 'n1', { method: 'DELETE', path: '/user/organization-notification-methods/n1/' }],
    ['route_delete', { name: 'openai/gpt-6-luna' }, 'openai/gpt-6-luna', { method: 'DELETE', path: '/api/routes/openai/gpt-6-luna/' }],
    ['saved_dashboard_delete', { dashboard_id: 'sd1' }, 'sd1', { method: 'DELETE', path: '/api/dashboards/sd1/' }],
    ['saved_view_delete', { saved_view_id: 'sv1' }, 'sv1', { method: 'DELETE', path: '/api/saved-filter/sv1/' }],
    ['schema_delete', { schema_id: 's1' }, 's1', { method: 'DELETE', path: '/api/response-format-presets/s1/' }],
    ['tag_assignment_delete', { tag_id: 't1', feature_type: 'prompts', object_id: 'o1' }, 't1', { method: 'DELETE', path: '/api/tag-assignments/prompts/tags/t1/objects/o1/' }],
    ['dataset_eval_run', { dataset_id: 'd1', is_scoring_behaviors: true }, 'd1', { method: 'POST', path: '/api/datasets/d1/evals/runs/' }],
    ['dataset_version_create', { dataset_id: 'd1', workflow: [{ type: 'completion', config: { model: 'gpt-4.1-mini' } }] }, 'd1', { method: 'POST', path: '/api/datasets/d1/versions/' }],
    ['evaluator_run_now', { evaluator_id: 'e1:2' }, 'e1:2', { method: 'POST', path: '/api/workflow-runs/' }],
    ['ab_test_create', { dataset_id: 'ds1', name: 't', live_sampling: AB_LIVE_SAMPLING }, 'ds1', { method: 'POST', path: '/api/datasets/ds1/versions/' }],
    ['ab_test_create', { name: 'nano trial', live_sampling: AB_LIVE_SAMPLING }, 'nano trial', { method: 'POST', path: '/api/datasets/' }],
    ['cache_delete', { cache_id: 7 }, '7', { method: 'DELETE', path: '/api/cache/7/' }],
    ['cache_delete', { cache_key: 'k1' }, 'k1', { method: 'DELETE', path: '/api/caches/k1/' }],
    ['cache_bulk_delete', { all: true }, 'clear_all', { method: 'DELETE', path: '/api/caches/bulk/' }],
    ['cache_bulk_delete', { cache_keys: ['k1', 'k2'] }, 'delete_selected', { method: 'DELETE', path: '/api/caches/bulk/' }],
    ['behavior_scoring_update', { project_id: 'p1', is_enabled: false }, 'p1', { method: 'PATCH', path: '/user/organization/p1/' }],
    ['ab_test_update', { ab_test_id: 'ab1', status: 'running' }, 'ab1', { method: 'PATCH', path: '/api/datasets/ab1/run/' }],
    ['ab_test_update', { ab_test_id: 'ab1', live_sampling: { budget_usd: 20, expires_at: '2027-01-31T00:00:00Z' } }, 'ab1', { method: 'PATCH', path: '/api/datasets/ab1/' }],
    ['cache_bulk_delete', { ids: [3, 4], all: false }, 'delete_selected', { method: 'DELETE', path: '/api/caches/bulk/' }],
  ];
  // [tool, arguments without user_confirmation, the record path read first]
  const BY_NAME: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
    ['automation_delete', { automation_id: 'w1' }, '/api/workflows/w1/'],
    ['evaluator_delete', { evaluator_id: 'w2' }, '/api/workflows/w2/'],
    ['monitor_delete', { monitor_id: 'w3' }, '/api/workflows/w3/'],
    ['report_delete', { report_id: 'w4' }, '/api/workflows/w4/'],
    ['dataset_delete', { dataset_id: 'd1' }, '/api/datasets/d1/'],
    ['grader_delete', { grader_id: 'g1' }, '/v2/evaluators/g1'],
    ['prompt_delete', { prompt_id: 'p1' }, '/api/prompts/p1/'],
  ];
  const SPENDING = new Set(['dataset_eval_run', 'dataset_version_create', 'evaluator_run_now', 'ab_test_create', 'ab_test_update']);

  it('mark every confirmed tool destructive, credit-spending runs included, so auto-approving clients still ask', async () => {
    const { client } = await fixture();
    try {
      const names = [...new Set([...BY_ID.map(([tool]) => tool), ...BY_NAME.map(([tool]) => tool)])];
      const found = await client.callTool({ name: 'tool_search', arguments: { keywords: `select:${names.join(',')}` } });
      const listed = new Map((JSON.parse(text(found)).tools as Array<{ name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }>).map((tool) => [tool.name, tool]));
      for (const name of names) {
        const tool = listed.get(name);
        expect(tool, name).toBeDefined();
        expect(tool?.annotations?.destructiveHint, name).toBe(true);
        expect(tool?.annotations?.readOnlyHint, name).toBe(false);
      }
    } finally { await client.close(); }
  });

  it('refuse a call without the id typed back, or with another value, before any request', async () => {
    const { client, fetch } = await fixture();
    try {
      for (const [name, args, typed] of BY_ID) {
        for (const user_confirmation of [undefined, '', `${typed}x`]) {
          const result = await client.callTool({ name: 'tool_run', arguments: { name, arguments: { ...args, user_confirmation } } });
          expect(result.isError, `${name} ${user_confirmation}`).toBe(true);
          expect(text(result), name).toContain('user_confirmation');
        }
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('send the request once the id is typed back, without the confirmation', async () => {
    const { client, call } = await fixture();
    try {
      for (const [index, [name, args, typed, request]] of BY_ID.entries()) {
        const result = await client.callTool({ name, arguments: { ...args, user_confirmation: typed } });
        expect(result.isError, name).toBeFalsy();
        expect(call(index), name).toMatchObject(request);
        expect(JSON.stringify(call(index)), name).not.toContain('user_confirmation');
      }
    } finally { await client.close(); }
  });

  it('confirm a delete by the name it reads first, refusing the id', async () => {
    for (const [name, args, path] of BY_NAME) {
      const { client, call, fetch } = await fixture([{ body: { id: 'x', name: 'Support triage' } }]);
      try {
        const id = String(Object.values(args)[0]);
        for (const user_confirmation of [id, '', undefined]) {
          const refused = await client.callTool({ name: 'tool_run', arguments: { name, arguments: { ...args, user_confirmation } } });
          expect(refused.isError, `${name} ${user_confirmation}`).toBe(true);
          expect(text(refused), name).toContain('user_confirmation');
        }
        // Only the id reached the record read; a missing or empty value is refused by the schema or before it.
        const reads = fetch.mock.calls.length;
        for (let i = 0; i < reads; i++) expect(call(i), name).toMatchObject({ method: 'GET', path });
        expect(call(0), name).toMatchObject({ method: 'GET', path });
        await client.callTool({ name, arguments: { ...args, user_confirmation: 'Support triage' } });
        expect(call(reads + 1), name).toMatchObject({ method: 'DELETE', path });
      } finally { await client.close(); }
    }
  });

  it('require user_confirmation in every schema and say so in the description', async () => {
    const { client } = await fixture();
    try {
      const names = [...new Set([...BY_ID.map(([name]) => name), ...BY_NAME.map(([name]) => name)])];
      const found = await client.callTool({ name: 'tool_search', arguments: { keywords: `select:${names.join(',')}` } });
      const tools = JSON.parse(text(found)).tools as Array<{ name: string; description: string; inputSchema: { properties: Record<string, unknown>; required: string[] } }>;
      expect(tools.map((tool) => tool.name).sort()).toEqual([...names].sort());
      for (const tool of tools) {
        expect(tool.inputSchema.required, tool.name).toContain('user_confirmation');
        expect(tool.inputSchema.properties, tool.name).toHaveProperty('user_confirmation');
        expect(tool.inputSchema.properties, tool.name).not.toHaveProperty('is_confirmed');
        expect(tool.description, tool.name).toMatch(/\btype\b|confirm/i);
        if (SPENDING.has(tool.name)) {
          expect(tool.description, tool.name).toMatch(/^COSTS CREDITS/);
          expect(tool.description, tool.name).toContain('billed to the project');
        }
      }
    } finally { await client.close(); }
  });

  it('confirm whichever of several selectors the call passes, and ask for one when none is', async () => {
    const { client, fetch } = await fixture();
    try {
      const crossed = await client.callTool({ name: 'cache_delete', arguments: { cache_key: 'k1', user_confirmation: '7' } });
      expect(crossed.isError).toBe(true);
      expect(text(crossed)).toContain('typing the exact cache_key');
      const broadened = await client.callTool({ name: 'cache_bulk_delete', arguments: { all: true, user_confirmation: 'delete_selected' } });
      expect(broadened.isError).toBe(true);
      expect(text(broadened)).toContain("typing 'clear_all'");
      const selectedAsAll = await client.callTool({ name: 'cache_bulk_delete', arguments: { ids: [3], all: false, user_confirmation: 'clear_all' } });
      expect(selectedAsAll.isError).toBe(true);
      expect(text(selectedAsAll)).toContain("typing 'delete_selected'");
      for (const name of ['cache_delete', 'cache_bulk_delete']) {
        const none = await client.callTool({ name: 'tool_run', arguments: { name, arguments: { user_confirmation: 'clear_all' } } });
        expect(none.isError, name).toBe(true);
        expect(text(none), name).toContain('Provide one of:');
      }
      // Both selectors, as the backend executor refuses: neither path is guessed.
      for (const user_confirmation of ['7', 'k1']) {
        const both = await client.callTool({ name: 'cache_delete', arguments: { cache_id: 7, cache_key: 'k1', user_confirmation } });
        expect(both.isError, user_confirmation).toBe(true);
        expect(text(both), user_confirmation).toContain('Provide only one of: cache_id, cache_key');
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('send the behaviors switch as the project field the Behaviors page writes', async () => {
    const { client, call } = await fixture([{ body: { unique_organization_id: 'p1', is_span_behaviors_enabled: true } }]);
    try {
      await client.callTool({ name: 'behavior_scoring_update', arguments: { project_id: 'p1', is_enabled: true, user_confirmation: 'p1' } });
      expect(call()).toEqual({ method: 'PATCH', path: '/user/organization/p1/', query: {}, body: { is_span_behaviors_enabled: true } });
    } finally { await client.close(); }
  });
});

describe('trace_get id forms', () => {
  const hex = 'fe77889a755a96c85410be6d6b8ef526';
  const dashed = 'fe77889a-755a-96c8-5410-be6d6b8ef526';

  it('retries a 404 with the other form of the id', async () => {
    const { client, call } = await fixture([{ status: 404, body: { detail: 'Not found.' } }, { body: { trace_unique_id: hex } }]);
    try {
      const result = await client.callTool({ name: 'trace_get', arguments: { trace_id: dashed } });
      expect(result.isError).toBeFalsy();
      expect(call(0).path).toBe(`/api/traces/${dashed}/`);
      expect(call(1).path).toBe(`/api/traces/${hex}/`);
    } finally { await client.close(); }
  });

  it('reports the id the caller sent when neither form is found', async () => {
    const { client, fetch } = await fixture([{ status: 404, body: { detail: 'first' } }, { status: 404, body: { detail: 'second' } }]);
    try {
      const result = await client.callTool({ name: 'trace_get', arguments: { trace_id: hex } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('first');
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { await client.close(); }
  });

  it('does not retry an id that has no other form, or another error', async () => {
    const { client, fetch } = await fixture([{ status: 404, body: { detail: 'Not found.' } }]);
    try {
      expect((await client.callTool({ name: 'trace_get', arguments: { trace_id: 'gwreq_1' } })).isError).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { await client.close(); }
    const forbidden = await fixture([{ status: 403, body: { detail: 'No.' } }]);
    try {
      expect((await forbidden.client.callTool({ name: 'trace_get', arguments: { trace_id: hex } })).isError).toBe(true);
      expect(forbidden.fetch).toHaveBeenCalledTimes(1);
    } finally { await forbidden.client.close(); }
  });
});

describe('query tools', () => {
  it('query_run posts the query and its window; the workspace goes in the URL', async () => {
    const { client, call } = await fixture([{ body: { columns: [], rows: [], next_cursor: null } }]);
    try {
      const query = 'SELECT model, count() AS n FROM spans GROUP BY model';
      await client.callTool({ name: 'query_run', arguments: { query, ...window, page_size: 10, is_workspace_level: true, workspace: 'w1' } });
      expect(call()).toEqual({ method: 'POST', path: '/api/query/', query: { is_workspace_level: 'true', workspace: 'w1' }, body: { query, ...window, page_size: 10 } });
    } finally { await client.close(); }
  });

  it('query_schema_get reads the schema', async () => {
    const { client, call } = await fixture([{ body: { entities: [] } }]);
    try {
      await client.callTool({ name: 'query_schema_get', arguments: {} });
      expect(call()).toMatchObject({ method: 'GET', path: '/api/query/schema/' });
    } finally { await client.close(); }
  });
});

describe('fitQueryResult', () => {
  it('shortens row values but keeps next_cursor and sql whole', () => {
    const cursor = 'c'.repeat(600);
    const sql = 's'.repeat(600);
    const rows = Array.from({ length: 1000 }, (_, i) => [`row-${i}`, 'x'.repeat(300)]);
    const fitted = JSON.parse(fitQueryResult({ columns: [], rows, next_cursor: cursor, sql }));
    expect(fitted.next_cursor).toBe(cursor);
    expect(fitted.sql).toBe(sql);
    expect(fitted.rows).toHaveLength(1000);
    expect(fitted.rows[0][1].length).toBeLessThan(300);
  });
});

describe('incident and error trend tools', () => {
  it('reads one incident and drops the dashboard paths', async () => {
    const detail = {
      incident: { id: 'i1', title: 'Not found in prod' },
      contributors: { items: [{ fingerprint: 'FP1', error_group_url: '/api/pulses/errors/FP1/' }] },
      occurrence_preview: [{ unique_id: 'u1', log_url: '/api/request-logs/u1/' }],
      links: { timeseries: '/api/pulses/incidents/i1/timeseries/' },
    };
    const { client, call } = await fixture([{ body: detail }]);
    try {
      const result = await client.callTool({ name: 'incident_get', arguments: { incident_id: 'i1' } });
      expect(call()).toEqual({ method: 'POST', path: '/api/pulses/incidents/i1/', query: {}, body: undefined });
      const body = JSON.parse(text(result));
      expect(body.contributors.items[0]).toEqual({ fingerprint: 'FP1' });
      expect(body.occurrence_preview[0]).toEqual({ unique_id: 'u1' });
      expect(body.links).toBeUndefined();
    } finally { await client.close(); }
  });

  it('sends the error trend window, grain and grouping in the body', async () => {
    const { client, call } = await fixture([{ body: { granularity: 'hour', group_by: 'issue', series: [] } }]);
    try {
      await client.callTool({ name: 'error_group_timeseries', arguments: { ...window, granularity: 'hour', group_by: 'issue', status: 404 } });
      expect(call()).toEqual({ method: 'POST', path: '/api/pulses/errors/timeseries/', query: {}, body: { ...window, granularity: 'hour', group_by: 'issue', status: 404 } });
    } finally { await client.close(); }
  });

  it('are found by tool_search, read-only, with their full contract', async () => {
    const { client } = await fixture();
    try {
      const result = await client.callTool({ name: 'tool_search', arguments: { keywords: 'select:incident_get,error_group_timeseries' } });
      const tools = JSON.parse(text(result)).tools as Array<{ name: string; description: string; annotations?: { readOnlyHint?: boolean } }>;
      expect(tools.map((tool) => tool.name).sort()).toEqual(['error_group_timeseries', 'incident_get']);
      for (const tool of tools) {
        expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
        expect(tool.description, tool.name).toContain('span_get');
      }
    } finally { await client.close(); }
  });

  it('span_list says how to open an error group\'s logs by its fingerprint', async () => {
    const { client } = await fixture();
    try {
      const result = await client.callTool({ name: 'tool_search', arguments: { keywords: 'select:span_list' } });
      const [tool] = JSON.parse(text(result)).tools as Array<{ description: string }>;
      expect(tool.description).toContain('{"error_fingerprint": {"operator": "", "value": "<fingerprint from error_group_list>"}}');
    } finally { await client.close(); }
  });
});

describe('simulation tools', () => {
  const spec = {
    title: 'Late return', persona: 'Shopper', goal: 'Return shoes bought 45 days ago', situation: '', interaction_style: '',
    opening_message: 'Can I return shoes from 45 days ago?', success_criteria: ['Says no'], failure_criteria: ['Offers a refund'], max_turns: 1,
  };

  it('creates a scenario set, adds a scenario and runs the set over the simulation endpoints', async () => {
    const { client, call } = await fixture([{ status: 201, body: { id: 's1' } }]);
    try {
      await client.callTool({ name: 'simulation_scenario_set_create', arguments: { prompt_id: 'p1', scenario_count: 1, user_confirmation: 'p1' } });
      expect(call(0)).toEqual({ method: 'POST', path: '/simulation/datasets/', query: {}, body: { prompt_id: 'p1', scenario_count: 1 } });
      await client.callTool({ name: 'simulation_scenario_create', arguments: { dataset_id: 's1', spec } });
      expect(call(1)).toEqual({ method: 'POST', path: '/simulation/scenarios/', query: {}, body: { dataset_id: 's1', spec } });
      await client.callTool({ name: 'simulation_run', arguments: { dataset_id: 's1', prompt_version_id: 'p1-2', user_confirmation: 's1' } });
      expect(call(2)).toEqual({ method: 'POST', path: '/simulation/runs/', query: {}, body: { dataset_id: 's1', prompt_version_id: 'p1-2' } });
    } finally { await client.close(); }
  });

  it('refuses to spend credits on a set or a run without the typed confirmation, before any request', async () => {
    const { client, fetch } = await fixture([{ status: 201, body: { id: 's1' } }]);
    try {
      for (const [name, args] of [
        ['simulation_scenario_set_create', { prompt_id: 'p1', user_confirmation: 'p2' }],
        ['simulation_run', { dataset_id: 's1', user_confirmation: 's2' }],
      ] as const) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, name).toBe(true);
        expect(text(result), name).toContain('user_confirmation');
      }
      expect(fetch).not.toHaveBeenCalled();
      const found = await client.callTool({ name: 'tool_search', arguments: { keywords: 'select:simulation_scenario_set_create,simulation_run' } });
      const tools = JSON.parse(text(found)).tools as Array<{ name: string; description: string; inputSchema: { required: string[] } }>;
      expect(tools).toHaveLength(2);
      for (const tool of tools) {
        expect(tool.description, tool.name).toMatch(/^COSTS CREDITS/);
        expect(tool.description, tool.name).toContain('billed to the project');
        expect(tool.inputSchema.required, tool.name).toContain('user_confirmation');
      }
    } finally { await client.close(); }
  });

  it('edits and deletes a scenario as a row of the set\'s scenarios dataset', async () => {
    const { client, call, fetch } = await fixture([{ body: {} }]);
    try {
      await client.callTool({ name: 'simulation_scenario_update', arguments: { scenario_dataset_id: 'd1', scenario_id: 'r1', spec } });
      expect(call(0)).toEqual({ method: 'PATCH', path: '/api/datasets/d1/logs/r1/', query: {}, body: { input: spec } });
      const refused = await client.callTool({ name: 'simulation_scenario_delete', arguments: { scenario_dataset_id: 'd1', scenario_id: 'r1', user_confirmation: 'r2' } });
      expect(refused.isError).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      await client.callTool({ name: 'simulation_scenario_delete', arguments: { scenario_dataset_id: 'd1', scenario_id: 'r1', user_confirmation: 'r1' } });
      expect(call(1)).toEqual({ method: 'DELETE', path: '/api/datasets/d1/logs/r1/', query: {}, body: undefined });
    } finally { await client.close(); }
  });

  it('serves the old simulation dataset names as scenario set tools', async () => {
    const { client, call } = await fixture([{ body: { id: 's1' } }]);
    try {
      const result = await client.callTool({ name: 'tool_run', arguments: { name: 'simulation_dataset_get', arguments: { dataset_id: 's1' } } });
      expect(result.isError).toBeFalsy();
      expect(call(0)).toEqual({ method: 'GET', path: '/simulation/datasets/s1/', query: {}, body: undefined });
    } finally { await client.close(); }
  });

  it('names the new arguments to an old-shape scenario update or delete, before any request', async () => {
    const { client, fetch } = await fixture();
    try {
      const update = await client.callTool({ name: 'simulation_scenario_update', arguments: { scenario_id: 'r1', title: 'New', is_enabled: false } });
      expect(update.isError).toBe(true);
      expect(text(update)).toContain('scenario_dataset_id');
      expect(text(update)).toContain('spec.title');
      const removed = await client.callTool({ name: 'tool_run', arguments: { name: 'simulation_scenario_delete', arguments: { scenario_id: 'r1', user_confirmation: 'r1' } } });
      expect(removed.isError).toBe(true);
      expect(text(removed)).toContain('scenario_dataset_id');
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('serves the old run report and event reads as the run\'s rows', async () => {
    const { client, call } = await fixture([{ body: { results: [] } }]);
    try {
      for (const name of ['simulation_report_get', 'simulation_event_list']) {
        const result = await client.callTool({ name: 'tool_run', arguments: { name, arguments: { run_id: 'v1' } } });
        expect(result.isError, name).toBeFalsy();
      }
      expect(call(0)).toMatchObject({ method: 'POST', path: '/api/datasets/v1/logs/list/' });
      expect(call(1)).toMatchObject({ method: 'POST', path: '/api/datasets/v1/logs/list/' });
    } finally { await client.close(); }
  });

  it('says what replaced the other retired simulation reads, by name or through tool_run', async () => {
    const { client, fetch } = await fixture();
    try {
      for (const [name, replacement] of [
        ['simulation_run_get', 'dataset_version_get'],
        ['simulation_run_history', 'dataset_version_list'],
        ['simulation_scenario_get', 'simulation_scenario_set_get'],
      ]) {
        const direct = await client.callTool({ name, arguments: { run_id: 'v1' } });
        expect(direct.isError, name).toBe(true);
        expect(text(direct), name).toContain(`replaced by ${replacement}`);
        const viaRun = await client.callTool({ name: 'tool_run', arguments: { name, arguments: {} } });
        expect(text(viaRun), name).toContain(`replaced by ${replacement}`);
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('stops serving the reads that never see a scenario set\'s scenarios or runs', async () => {
    const { client } = await fixture();
    try {
      const result = await client.callTool({ name: 'tool_search', arguments: { keywords: 'simulation', include_folded: true } });
      const names = (JSON.parse(text(result)).tools as Array<{ name: string }>).map((tool) => tool.name);
      expect(names).toContain('simulation_run');
      for (const name of ['simulation_scenario_get', 'simulation_run_get', 'simulation_run_history', 'simulation_report_get', 'simulation_event_list', 'simulation_run_compare']) {
        expect(names, name).not.toContain(name);
      }
    } finally { await client.close(); }
  });
});

describe('dashboard metric tools', () => {
  const searchNames = async (client: Client, keywords: string) => {
    const result = await client.callTool({ name: 'tool_search', arguments: { keywords } });
    return (JSON.parse(text(result)).tools as Array<{ name: string }>).map((tool) => tool.name);
  };

  it('are found by the words people use for Dashboard numbers', async () => {
    const { client } = await fixture();
    try {
      expect((await searchNames(client, 'requests per day'))[0]).toBe('metric_timeseries');
      expect((await searchNames(client, 'p95 latency')).slice(0, 2)).toEqual(['metric_quantile_summary', 'metric_quantile_timeseries']);
      expect((await searchNames(client, 'median latency'))[0]).toBe('metric_quantile_summary');
      expect((await searchNames(client, 'latency by model'))[0]).toBe('metric_chart_get');
      expect((await searchNames(client, 'error rate over time')).slice(0, 3)).toContain('metric_chart_get');
      // Words that already found their tool still do.
      expect((await searchNames(client, 'cost by model'))[0]).toBe('model_usage_list');
      expect((await searchNames(client, 'cost per customer')).slice(0, 2)).toContain('end_user_usage_list');
      expect((await searchNames(client, 'log list'))[0]).toBe('span_list');
      expect((await searchNames(client, 'request detail')).slice(0, 4)).toContain('span_get');
    } finally { await client.close(); }
  });

  it('describe metric_chart_get by what this server returns, not a drawn chart', async () => {
    const { client } = await fixture();
    try {
      const result = await client.callTool({ name: 'tool_search', arguments: { keywords: 'select:metric_chart_get' } });
      const [tool] = JSON.parse(text(result)).tools as Array<{ description: string }>;
      expect(tool.description).toContain('"date_group"');
      expect(tool.description).not.toMatch(/chart payload|do NOT retype|downsampled/);
    } finally { await client.close(); }
  });

  it('answer the old dashboard tool names', async () => {
    const { client, call } = await fixture([{ body: { summary: {} } }]);
    try {
      await client.callTool({ name: 'tool_run', arguments: { name: 'dashboard_quantiles_summary', arguments: { ...window, metrics_to_aggregate: ['latency_quantiles'] } } });
      expect(call()).toMatchObject({ method: 'POST', path: '/clickhouse/dashboard/quantiles/summary/', body: { metrics_to_aggregate: ['latency_quantiles'] } });
    } finally { await client.close(); }
  });
});

describe('trace_summary group_by and behavior options', () => {
  it('exposes and forwards group_by, paging, and behavior options', async () => {
    const { client, call } = await fixture([{ body: { results: [], count: 0 } }]);
    try {
      const search = await client.callTool({ name: 'tool_search', arguments: { keywords: 'select:trace_summary' } });
      const [tool] = JSON.parse(text(search)).tools as Array<{ inputSchema: { properties: Record<string, unknown> } }>;
      for (const arg of ['group_by', 'page', 'page_size', 'behavior_columns', 'is_including_behavior_final_score']) {
        expect(tool.inputSchema.properties).toHaveProperty(arg);
      }
      await client.callTool({
        name: 'tool_run',
        arguments: {
          name: 'trace_summary',
          arguments: {
            ...window,
            group_by: 'metadata__version',
            page: 2,
            page_size: 10,
            filters: { metadata__config: { operator: '', value: 'support-bot' } },
            behavior_columns: ['b1'],
            is_including_behavior_final_score: true,
          },
        },
      });
      expect(call()).toEqual({
        method: 'POST',
        path: '/clickhouse/traces/summary/',
        query: {
          ...window,
          group_by: 'metadata__version',
          page: '2',
          page_size: '10',
        },
        body: {
          filters: { metadata__config: { operator: '', value: 'support-bot' } },
          behavior_columns: ['b1'],
          is_including_behavior_final_score: true,
        },
      });
    } finally { await client.close(); }
  });
});
