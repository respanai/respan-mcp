import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/shared/mcp-handler.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';
import { withRequirement } from '../lib/shared/backend-route.js';
import { WORKSPACE_ROUTES } from '../lib/workspace/tools.js';

async function fixture(
  responses: Array<{ status?: number; body: unknown }> = [{ body: {} }],
  { isReadOnly = false }: { isReadOnly?: boolean } = {},
) {
  let index = 0;
  const fetch = vi.fn(async () => {
    const response = responses[Math.min(index++, responses.length - 1)];
    return new Response(JSON.stringify(response.body), { status: response.status ?? 200 });
  });
  const auth = { auth: 'Bearer fixture', baseUrl: 'https://api.example.invalid', fetch } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth, undefined, undefined, isReadOnly, true).connect(b);
  const client = new Client({ name: 'workspace-test', version: '1' });
  await client.connect(a);
  const call = (i = 0) => {
    const [url, init] = fetch.mock.calls[i] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    return { method: init.method, path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), body: init.body ? JSON.parse(String(init.body)) : undefined };
  };
  return { client, fetch, call };
}
const text = (result: any): string => result.content[0].text;
const WS = 'ws-1';

const READS = ['workspace_list', 'workspace_get', 'workspace_role_list', 'workspace_member_list', 'workspace_project_list', 'workspace_domain_list', 'workspace_billing_get', 'workspace_billing_breakdown_get', 'workspace_credit_transaction_list', 'workspace_subscription_list', 'workspace_limit_get', 'join_request_list'];
const WRITES = ['workspace_update', 'workspace_member_invite', 'workspace_member_update', 'workspace_member_remove', 'workspace_project_access_grant', 'workspace_project_access_update', 'workspace_project_access_revoke', 'workspace_domain_create', 'workspace_domain_verify', 'join_request_approve', 'join_request_deny'];

describe('workspace tools', () => {
  it('list the role catalog', async () => {
    const { client, call } = await fixture([{ body: [{ role: 'member' }] }]);
    try {
      await client.callTool({ name: 'workspace_role_list', arguments: {} });
      expect(call()).toEqual({ method: 'GET', path: '/api/workspaces/roles/', query: {}, body: undefined });
    } finally { await client.close(); }
  });

  it("change a member's workspace role", async () => {
    const { client, call } = await fixture([{ body: { id: 'mem-5', role: 'guest' } }]);
    try {
      await client.callTool({ name: 'workspace_member_update', arguments: { workspace: WS, workspace_member_id: 'mem-5', role: 'guest' } });
      expect(call()).toEqual({ method: 'PATCH', path: `/v2/workspaces/${WS}/members/mem-5`, query: {}, body: { role: 'guest' } });
    } finally { await client.close(); }
  });

  it('lists workspace members and updates or revokes project access on v2', async () => {
    const { client, fetch, call } = await fixture([{ body: { data: [] } }]);
    try {
      await client.callTool({ name: 'workspace_member_list', arguments: { workspace: WS, search: 'ada', page: 1, page_size: 20 } });
      await client.callTool({ name: 'workspace_project_access_update', arguments: { workspace: WS, workspace_member_id: 'mem-5', project_id: 'proj-2', role: 'admin' } });
      const refused = await client.callTool({ name: 'workspace_project_access_revoke', arguments: { workspace: WS, workspace_member_id: 'mem-5', project_id: 'proj-2', user_confirmation: 'wrong' } });
      expect(refused.isError).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
      await client.callTool({ name: 'workspace_project_access_revoke', arguments: { workspace: WS, workspace_member_id: 'mem-5', project_id: 'proj-2', user_confirmation: 'proj-2' } });
      expect(call(0)).toEqual({ method: 'GET', path: `/v2/workspaces/${WS}/members`, query: { search: 'ada', page: '1', limit: '20' }, body: undefined });
      expect(call(1)).toEqual({ method: 'PATCH', path: `/v2/workspaces/${WS}/members/mem-5/projects/proj-2`, query: {}, body: { role: 'admin' } });
      expect(call(2)).toEqual({ method: 'DELETE', path: `/v2/workspaces/${WS}/members/mem-5/projects/proj-2`, query: {}, body: undefined });
    } finally { await client.close(); }
  });

  it('lists, approves and denies join requests on v2', async () => {
    const { client, call } = await fixture([{ body: { data: [] } }]);
    try {
      await client.callTool({ name: 'join_request_list', arguments: { workspace: WS, status: 'pending', page_size: 10 } });
      await client.callTool({ name: 'join_request_list', arguments: { project: 'proj-2', kind: 'project_join' } });
      const both = await client.callTool({ name: 'join_request_list', arguments: { workspace: WS, project: 'proj-2' } });
      expect(both.isError).toBe(true);
      await client.callTool({ name: 'join_request_approve', arguments: { join_request_id: 'req-9' } });
      await client.callTool({ name: 'join_request_deny', arguments: { join_request_id: 'req-9' } });
      expect(call(0)).toEqual({ method: 'GET', path: `/v2/workspaces/${WS}/access-requests`, query: { status: 'pending', limit: '10' }, body: undefined });
      expect(call(1)).toEqual({ method: 'GET', path: '/v2/projects/proj-2/access-requests', query: { kind: 'project_join' }, body: undefined });
      expect(call(2)).toEqual({ method: 'POST', path: '/v2/access-requests/req-9:approve', query: {}, body: undefined });
      expect(call(3)).toEqual({ method: 'POST', path: '/v2/access-requests/req-9:deny', query: {}, body: undefined });
    } finally { await client.close(); }
  });

  it('claim, list and verify a domain', async () => {
    const { client, call } = await fixture([{ body: { id: 'dom-9' } }]);
    try {
      await client.callTool({ name: 'workspace_domain_create', arguments: { domain: 'acme.com' } });
      await client.callTool({ name: 'workspace_domain_list', arguments: { page: 1, page_size: 15 } });
      await client.callTool({ name: 'workspace_domain_verify', arguments: { domain_id: 'dom-9' } });
      expect(call(0)).toEqual({ method: 'POST', path: '/v2/domain-verifications', query: {}, body: { domain: 'acme.com' } });
      expect(call(1)).toMatchObject({ method: 'GET', path: '/v2/domain-verifications', query: { page: '1', limit: '15' } });
      expect(call(2)).toMatchObject({ method: 'POST', path: '/v2/domain-verifications/dom-9:verify' });
    } finally { await client.close(); }
  });

  it('set the domain join role and the data security settings', async () => {
    const { client, call } = await fixture();
    try {
      await client.callTool({ name: 'workspace_update', arguments: { workspace: WS, domain_join_role: 'guest', is_mfa_required: false } });
      expect(call()).toEqual({ method: 'PATCH', path: `/api/workspaces/${WS}/`, query: {}, body: { domain_join_role: 'guest', is_mfa_required: false } });
    } finally { await client.close(); }
  });

  it('refuse a retention change without the value typed back, before any request', async () => {
    const { client, fetch, call } = await fixture();
    try {
      for (const args of [
        { workspace: WS, logs_retention_period_in_days: 7 },
        { workspace: WS, logs_retention_period_in_days: 7, user_confirmation: '30' },
        { workspace: WS, logs_retention_period_in_days: null },
      ]) {
        const result = await client.callTool({ name: 'workspace_update', arguments: args });
        expect(result.isError, JSON.stringify(args)).toBe(true);
        expect(text(result)).toContain('user_confirmation');
      }
      expect(fetch).not.toHaveBeenCalled();
      await client.callTool({ name: 'workspace_update', arguments: { workspace: WS, logs_retention_period_in_days: 7, user_confirmation: '7' } });
      expect(call(0)).toEqual({ method: 'PATCH', path: `/api/workspaces/${WS}/`, query: {}, body: { logs_retention_period_in_days: 7 } });
      await client.callTool({ name: 'workspace_update', arguments: { workspace: WS, logs_retention_period_in_days: null, user_confirmation: 'null' } });
      expect(call(1)).toEqual({ method: 'PATCH', path: `/api/workspaces/${WS}/`, query: {}, body: { logs_retention_period_in_days: null } });
    } finally { await client.close(); }
  });

  it('refuse a member removal or access revoke without the confirmed id, before any request', async () => {
    const { client, fetch, call } = await fixture([{ status: 204, body: {} }]);
    try {
      for (const [name, args] of [
        ['workspace_member_remove', { workspace: WS, workspace_member_id: 'mem-5' }],
        ['workspace_project_access_revoke', { workspace: WS, workspace_member_id: 'mem-5', project_id: 'proj-3', user_confirmation: 'proj-4' }],
      ] as const) {
        const result = await client.callTool({ name, arguments: args });
        expect(result.isError, name).toBe(true);
        expect(text(result), name).toContain('user_confirmation');
      }
      expect(fetch).not.toHaveBeenCalled();
      await client.callTool({ name: 'workspace_member_remove', arguments: { workspace: WS, workspace_member_id: 'mem-5', user_confirmation: 'mem-5' } });
      expect(call()).toEqual({ method: 'DELETE', path: `/v2/workspaces/${WS}/members/mem-5`, query: {}, body: undefined });
    } finally { await client.close(); }
  });

  it('say who may call the tool when the backend refuses', async () => {
    const { client } = await fixture([{ status: 403, body: { detail: 'You do not have permission to perform this action.' } }]);
    try {
      const result = await client.callTool({ name: 'workspace_member_update', arguments: { workspace: WS, workspace_member_id: 'mem-5', role: 'guest' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('This tool needs an OAuth sign-in by a workspace admin or owner');
      expect(text(result)).toContain('Next step:');
    } finally { await client.close(); }
  });

  it('name the required role in every listed workspace description', async () => {
    const { client } = await fixture();
    try {
      const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));
      for (const name of [...READS, ...WRITES]) {
        expect(tools.get(name)?.description, name).toMatch(/(^| )Needs (an?|any) /);
      }
    } finally { await client.close(); }
  });

  it('list the workspace reads and none of the writes on a read-only connection', async () => {
    const { client } = await fixture([{ body: {} }], { isReadOnly: true });
    try {
      const names = new Set((await client.listTools()).tools.map((tool) => tool.name));
      for (const read of READS) expect(names, read).toContain(read);
      for (const write of WRITES) expect(names, write).not.toContain(write);
    } finally { await client.close(); }
  });

  it('keep every workspace write off the read-only annotation', () => {
    for (const [name, route] of Object.entries(WORKSPACE_ROUTES)) {
      expect(route.contract?.readOnly, name).toBe(READS.includes(name));
    }
  });
});

describe('workspace_domain_verify', () => {
  it('says to publish the record, not to fix the arguments, on a DNS miss', async () => {
    const { client } = await fixture([{ status: 400, body: { id: 'dom-9', status: 'failed', message: 'TXT record not found.' } }]);
    try {
      const result = await client.callTool({ name: 'workspace_domain_verify', arguments: { domain_id: 'dom-9' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('TXT record not found.');
      expect(text(result)).toContain('publish txt_record');
      expect(text(result)).not.toContain('Fix the arguments');
    } finally { await client.close(); }
  });
});

describe('withRequirement', () => {
  it('puts the requirement after the first sentence', () => {
    expect(withRequirement('Do a thing. More detail.', 'a workspace admin')).toBe('Do a thing. Needs a workspace admin. More detail.');
    expect(withRequirement('No period', 'x')).toBe('Needs x. No period');
    expect(withRequirement('No period here\n\nLater. Para.', 'x')).toBe('Needs x. No period here\n\nLater. Para.');
    const long = `${'word '.repeat(60).trim()}. Rest.`;
    expect(withRequirement(long, 'a workspace admin')).toBe(`Needs a workspace admin. ${long}`);
  });
});
