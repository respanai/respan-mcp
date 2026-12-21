import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/shared/mcp-handler.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';

async function fixture(
  responses: Array<{ status?: number; body: unknown }> = [{ body: {} }],
  { isReadOnly = false, token = 'fixture' }: { isReadOnly?: boolean; token?: string } = {},
) {
  let index = 0;
  const fetch = vi.fn(async () => {
    const response = responses[Math.min(index++, responses.length - 1)];
    return new Response(JSON.stringify(response.body), { status: response.status ?? 200 });
  });
  const auth = { auth: `Bearer ${token}`, baseUrl: 'https://api.example.invalid', fetch } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth, undefined, undefined, isReadOnly, true).connect(b);
  const client = new Client({ name: 'settings-test', version: '1' });
  await client.connect(a);
  const call = (i = 0) => {
    const [url, init] = fetch.mock.calls[i] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    return { method: init.method, path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), body: init.body ? JSON.parse(String(init.body)) : undefined };
  };
  return { client, fetch, call };
}
const text = (result: any): string => result.content[0].text;

describe('api_key_create', () => {
  it('posts the key settings and returns the secret once', async () => {
    const { client, call } = await fixture([{ body: { id: 'k1', name: 'ci-readonly', prefix: 'abcd1234', api_key: 'abcd1234.secret', permissions_override: ['*:read'] } }]);
    try {
      const result = await client.callTool({ name: 'api_key_create', arguments: { name: 'ci-readonly', permissions_override: ['*:read'], expiry_date: '2026-12-31T00:00:00Z' } });
      expect(call()).toEqual({ method: 'POST', path: '/api/keys/', query: {}, body: { name: 'ci-readonly', permissions_override: ['*:read'], expiry_date: '2026-12-31T00:00:00Z' } });
      expect(text(result)).toContain('abcd1234.secret');
    } finally { await client.close(); }
  });
});

describe('read-only connections', () => {
  it('list the settings reads and none of the settings writes', async () => {
    const { client } = await fixture([{ body: {} }], { isReadOnly: true });
    try {
      const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
      for (const read of ['retention_get', 'limit_policy_list', 'limit_policy_get', 'webhook_config_list', 'api_key_list']) expect(names, read).toContain(read);
      for (const write of ['api_key_create', 'api_key_customer_revoke', 'limit_policy_create', 'limit_policy_update', 'limit_policy_delete', 'webhook_config_create', 'webhook_config_delete']) expect(names, write).not.toContain(write);
    } finally { await client.close(); }
  });
});

describe('one tool per limit-policy action', () => {
  it('serves limit_policy_* and not the limit_policy_config_* duplicates', async () => {
    const { client } = await fixture();
    try {
      const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
      for (const name of ['limit_policy_create', 'limit_policy_update', 'limit_policy_delete', 'limit_policy_get']) expect(names, name).toContain(name);
      for (const name of ['limit_policy_config_create', 'limit_policy_config_get', 'webhook_list', 'export_list']) expect(names, name).not.toContain(name);
    } finally { await client.close(); }
  });

  it('runs an old limit_policy_config_* name as its limit_policy_* tool', async () => {
    const { client, call } = await fixture([{ body: { id: 'p1' } }]);
    try {
      const rules = [{ trigger: { counter: { operator: 'gte', value: 100 } }, severity: 'hard', is_active: true }];
      await client.callTool({ name: 'tool_run', arguments: { name: 'limit_policy_config_create', arguments: { scope: 'Organization', scope_value: 'proj-1', metric: 'cost', period: 'month', rules } } });
      expect(call()).toEqual({ method: 'POST', path: '/api/limit-policies/', query: {}, body: { scope: 'Organization', scope_value: 'proj-1', metric: 'cost', period: 'month', rules } });
    } finally { await client.close(); }
  });

  it('reads webhook_list arguments under webhook_config_list', async () => {
    const { client, call } = await fixture([{ body: { data: [] } }]);
    try {
      await client.callTool({ name: 'tool_run', arguments: { name: 'webhook_list', arguments: { is_active: true } } });
      expect(call()).toMatchObject({ method: 'GET', path: '/v2/webhooks', query: { is_active: 'true' } });
    } finally { await client.close(); }
  });

  it('renames webhook write fields to v2 names', async () => {
    const { client, call } = await fixture([{ body: { id: 'wh-1' } }]);
    try {
      await client.callTool({ name: 'webhook_config_create', arguments: { url: 'https://example.com/hook', active: false, organization_key: 'pk_1' } });
      await client.callTool({ name: 'webhook_config_update', arguments: { webhook_id: 'wh-1', active: true, organization_key: null } });
      expect(call(0)).toEqual({ method: 'POST', path: '/v2/webhooks', query: {}, body: { url: 'https://example.com/hook', is_active: false, api_key: 'pk_1' } });
      expect(call(1)).toEqual({ method: 'PATCH', path: '/v2/webhooks/wh-1', query: {}, body: { is_active: true, api_key: null } });
    } finally { await client.close(); }
  });

  it('routes export job tools and integration updates to v2', async () => {
    const { client, call } = await fixture([{ body: { data: [] } }]);
    try {
      await client.callTool({ name: 'export_job_list', arguments: { page: 2, page_size: 10 } });
      await client.callTool({ name: 'export_job_get', arguments: { export_job_id: 'exp-1' } });
      await client.callTool({ name: 'export_job_chunk_list', arguments: { export_job_id: 'exp-1' } });
      await client.callTool({ name: 'export_job_cancel', arguments: { export_job_id: 'exp-1' } });
      await client.callTool({ name: 'export_job_delete', arguments: { export_job_id: 'exp-1', user_confirmation: 'exp-1' } });
      await client.callTool({ name: 'integration_update', arguments: { integration: 'pk-1', title: 'Primary OpenAI' } });
      expect(call(0)).toEqual({ method: 'GET', path: '/v2/export-jobs', query: { page: '2', limit: '10' }, body: undefined });
      expect(call(1)).toEqual({ method: 'GET', path: '/v2/export-jobs/exp-1', query: {}, body: undefined });
      expect(call(2)).toEqual({ method: 'GET', path: '/v2/export-jobs/exp-1/files', query: {}, body: undefined });
      expect(call(3)).toEqual({ method: 'POST', path: '/v2/export-jobs/exp-1:cancel', query: {}, body: undefined });
      expect(call(4)).toEqual({ method: 'DELETE', path: '/v2/export-jobs/exp-1', query: {}, body: undefined });
      expect(call(5)).toEqual({ method: 'PATCH', path: '/v2/provider-keys/pk-1', query: {}, body: { name: 'Primary OpenAI' } });
    } finally { await client.close(); }
  });
});

describe('destructive settings tools', () => {
  it('refuse a delete whose user_confirmation does not match, before any request', async () => {
    const { client, fetch } = await fixture();
    try {
      for (const [name, args] of [
        ['webhook_config_delete', { webhook_id: '6' }],
        ['limit_policy_delete', { policy_id: 'p1', user_confirmation: 'p2' }],
        ['tag_delete', { tag_id: 't1', user_confirmation: '' }],
        ['export_job_delete', { export_job_id: 'e1' }],
      ] as const) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, name).toBe(true);
        expect(text(result), name).toContain('user_confirmation');
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('sends a delete whose user_confirmation matches the id, without the confirmation', async () => {
    const { client, call } = await fixture([{ status: 204, body: {} }]);
    try {
      await client.callTool({ name: 'webhook_config_delete', arguments: { webhook_id: 'wh-6', user_confirmation: 'wh-6' } });
      expect(call()).toEqual({ method: 'DELETE', path: '/v2/webhooks/wh-6', query: {}, body: undefined });
    } finally { await client.close(); }
  });

  it('confirms an integration delete by the integration name it reads first', async () => {
    const integration = { body: { id: 'pk-7', name: 'openai-prod' } };
    const { client, call, fetch } = await fixture([integration, integration, { status: 204, body: {} }]);
    try {
      const refused = await client.callTool({ name: 'integration_delete', arguments: { integration: 'pk-7', user_confirmation: 'pk-7' } });
      expect(refused.isError).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      await client.callTool({ name: 'integration_delete', arguments: { integration: 'pk-7', user_confirmation: 'openai-prod' } });
      expect(call(1)).toMatchObject({ method: 'GET', path: '/v2/provider-keys/pk-7' });
      expect(call(2)).toMatchObject({ method: 'DELETE', path: '/v2/provider-keys/pk-7' });
    } finally { await client.close(); }
  });

  it('refuse to revoke the API key the connection uses', async () => {
    const { client, fetch } = await fixture([{ body: { id: 'k1', name: 'mine', prefix: 'abcd1234' } }], { token: 'abcd1234.secret' });
    try {
      const result = await client.callTool({ name: 'api_key_customer_revoke', arguments: { key_id: 'k1', user_confirmation: 'mine' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('this connection uses');
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { await client.close(); }
  });

  it('revoke another key once its name is confirmed', async () => {
    const { client, call } = await fixture([{ body: { id: 'k2', name: 'old-ci', prefix: 'zzzz9999' } }, { body: {} }], { token: 'abcd1234.secret' });
    try {
      await client.callTool({ name: 'api_key_customer_revoke', arguments: { key_id: 'k2', user_confirmation: 'old-ci' } });
      expect(call(1)).toEqual({ method: 'DELETE', path: '/api/keys/k2/', query: {}, body: undefined });
    } finally { await client.close(); }
  });
});

describe('retention_get', () => {
  it('on a sign-in, reads the session\'s current project, so a project with no API keys works', async () => {
    const { client, call, fetch } = await fixture([
      { body: { unique_organization_id: 'proj-2', name: 'Proj' } },
      { body: { effective_logs_retention_period_in_days: 14, logs_retention_source: 'workspace', logs_retention_period_in_days: null } },
    ], { token: 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoxfQ.c2lnbmF0dXJl' });
    try {
      const result = await client.callTool({ name: 'retention_get', arguments: {} });
      expect(call(0)).toMatchObject({ method: 'GET', path: '/auth/current-organization/' });
      expect(call(1)).toMatchObject({ method: 'GET', path: '/user/organization/proj-2/' });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(JSON.parse(text(result))).toEqual({ project_id: 'proj-2', effective_logs_retention_period_in_days: 14, logs_retention_source: 'workspace', logs_retention_period_in_days: null });
    } finally { await client.close(); }
  });

  it('reads the project from a key row, then returns only its retention fields', async () => {
    const { client, call } = await fixture([
      { body: { results: [{ id: 'k1', project: 'proj-1' }] } },
      { body: { name: 'Proj', effective_logs_retention_period_in_days: 30, logs_retention_source: 'plan', logs_retention_period_in_days: null, stripe_customer_id: 'cus_x' } },
    ]);
    try {
      const result = await client.callTool({ name: 'retention_get', arguments: {} });
      expect(call(0)).toMatchObject({ method: 'POST', path: '/api/keys/list/', query: { page_size: '1', include_revoked: 'true' } });
      expect(call(1)).toMatchObject({ method: 'GET', path: '/user/organization/proj-1/' });
      expect(JSON.parse(text(result))).toEqual({ project_id: 'proj-1', effective_logs_retention_period_in_days: 30, logs_retention_source: 'plan', logs_retention_period_in_days: null });
    } finally { await client.close(); }
  });
});
