import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/shared/mcp-handler.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';

const LAUNCH = 'redteam_campaign_create';

async function fixture(responses: Array<{ status?: number; body: unknown }> = [{ body: {} }], isReadOnly = false) {
  let index = 0;
  const fetch = vi.fn(async () => {
    const response = responses[Math.min(index++, responses.length - 1)];
    return new Response(JSON.stringify(response.body), { status: response.status ?? 200 });
  });
  const auth = { auth: 'Bearer fixture', baseUrl: 'https://api.example.invalid', fetch } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth, undefined, undefined, isReadOnly, true).connect(b);
  const client = new Client({ name: 'redteam-test', version: '1' });
  await client.connect(a);
  const call = (i = 0) => {
    const [url, init] = fetch.mock.calls[i] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    return { method: init.method, path: parsed.pathname, body: init.body ? JSON.parse(String(init.body)) : undefined };
  };
  return { client, fetch, call };
}
const text = (result: any): string => result.content[0].text;

describe('redteam_campaign_create', () => {
  it('is a write tool whose description states the cost', async () => {
    const { client } = await fixture();
    try {
      const tool = (await client.listTools()).tools.find((candidate) => candidate.name === LAUNCH);
      expect(tool?.annotations?.readOnlyHint).toBe(false);
      expect(tool?.description).toContain("COSTS one run of the project's monthly campaign allowance");
      expect(tool?.description).toContain('redteam_usage_get');
      expect(tool?.inputSchema.required).toEqual(['target_id', 'consent', 'user_confirmation']);
    } finally { await client.close(); }
  });

  it('launches nothing unless user_confirmation is the target id', async () => {
    const { client, fetch } = await fixture();
    try {
      for (const user_confirmation of [undefined, '', 'yes', true]) {
        const result = await client.callTool({ name: 'tool_run', arguments: { name: LAUNCH, arguments: { target_id: 'shopbot-leaky', consent: true, user_confirmation } } });
        expect(result.isError).toBe(true);
        expect(text(result)).toContain('user_confirmation');
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('posts the target and consent, never the confirmation', async () => {
    const { client, call } = await fixture([{ status: 202, body: { id: 'c1', status: 'queued', target_id: 'shopbot-leaky' } }]);
    try {
      const result = await client.callTool({ name: LAUNCH, arguments: { target_id: 'shopbot-leaky', consent: true, user_confirmation: 'shopbot-leaky' } });
      expect(call()).toEqual({ method: 'POST', path: '/redteam/campaigns/', body: { target_id: 'shopbot-leaky', consent: true } });
      expect(text(result)).toContain('queued');
    } finally { await client.close(); }
  });

  it("runs the catalog's redteam_sandbox_run name under the same confirmation", async () => {
    const { client, fetch } = await fixture();
    try {
      const result = await client.callTool({ name: 'tool_run', arguments: { name: 'redteam_sandbox_run', arguments: { target_id: 'shopbot-leaky', consent: true, user_confirmation: true } } });
      expect(result.isError).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });

  it('is not served on a read-only connection', async () => {
    const { client, fetch } = await fixture([{ body: {} }], true);
    try {
      const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
      expect(names).not.toContain(LAUNCH);
      for (const read of ['redteam_campaign_list', 'redteam_campaign_get', 'redteam_report_get', 'redteam_usage_get']) expect(names, read).toContain(read);
      const result = await client.callTool({ name: 'tool_run', arguments: { name: LAUNCH, arguments: { target_id: 'shopbot-leaky', consent: true, user_confirmation: 'shopbot-leaky' } } });
      expect(result.isError).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });
});
