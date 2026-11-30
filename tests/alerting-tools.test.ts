// Monitor test sends and Inbox rules: the requests each tool sends.
import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/shared/mcp-handler.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';

async function fixture() {
  const fetch = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
  const auth = { auth: 'Bearer fixture', baseUrl: 'https://api.example.invalid', fetch } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth).connect(b);
  const client = new Client({ name: 'alerting-test', version: '1' });
  await client.connect(a);
  const call = () => {
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    return { method: init.method, path: new URL(url).pathname, body: init.body ? JSON.parse(String(init.body)) : undefined };
  };
  return { client, call };
}

describe('test sends', () => {
  for (const noun of ['monitor', 'automation', 'report']) {
    it(`${noun}_test validates the draft through the validations route`, async () => {
      const { client, call } = await fixture();
      try {
        await client.callTool({ name: 'tool_run', arguments: { name: `${noun}_test`, arguments: { [`${noun}_id`]: 'family-1' } } });
        expect(call()).toMatchObject({ method: 'POST', path: '/api/workflows/family-1/validations/' });
      } finally { await client.close(); }
    });
  }
});

describe('inbox rules', () => {
  const policy = { source_type: { value: 'workflow_failure' } };

  it('creates a rule with only the fields the caller sent', async () => {
    const { client, call } = await fixture();
    try {
      await client.callTool({ name: 'tool_run', arguments: { name: 'inbox_rule_create', arguments: { name: 'Broken channels', condition_policy: policy, actions: { set_severity: 'critical' } } } });
      expect(call()).toEqual({ method: 'POST', path: '/api/triage/rules/', body: { name: 'Broken channels', condition_policy: policy, actions: { set_severity: 'critical' } } });
    } finally { await client.close(); }
  });

  it('updates one rule by id', async () => {
    const { client, call } = await fixture();
    try {
      await client.callTool({ name: 'tool_run', arguments: { name: 'inbox_rule_update', arguments: { rule_id: 'rule-1', is_enabled: false } } });
      expect(call()).toEqual({ method: 'PATCH', path: '/api/triage/rules/rule-1/', body: { is_enabled: false } });
    } finally { await client.close(); }
  });

  it('reorders with every rule id', async () => {
    const { client, call } = await fixture();
    try {
      await client.callTool({ name: 'tool_run', arguments: { name: 'inbox_rule_reorder', arguments: { rule_ids: ['b', 'a'] } } });
      expect(call()).toEqual({ method: 'POST', path: '/api/triage/rules/reorder/', body: { rule_ids: ['b', 'a'] } });
    } finally { await client.close(); }
  });
});
