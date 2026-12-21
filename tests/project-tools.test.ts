import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ProjectSelectionError,
  resolveTeamId,
  toProjects,
} from '../lib/account/projects.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';
import { createServer } from '../lib/shared/mcp-handler.js';

const ACME = {
  id: 11,
  role: 'admin',
  organization: { unique_organization_id: 'org-acme', name: 'Acme' },
};
const GLOBEX = {
  id: 22,
  role: 'member',
  organization: { unique_organization_id: 'org-globex', name: 'Globex' },
};
// Sibling org in the same company that the user has no membership in — the
// backend synthesizes these with id/role null (organization/utils: get_visible_teams_for_user).
const SIBLING = {
  id: null,
  role: null,
  organization: { unique_organization_id: 'org-sibling', name: 'Initech' },
};

function projects() {
  return toProjects([ACME, GLOBEX, SIBLING], 'org-globex');
}

describe('toProjects', () => {

  it('marks nothing current when the active project is unknown', () => {
    expect(toProjects([ACME], undefined).some((o) => o.is_current)).toBe(false);
  });
});

describe('resolveTeamId', () => {
  it.each([
    ['name', 'Acme'],
    ['name in a different case', 'aCMe'],
    ['project_id', 'org-acme'],
    ['team_id', '11'],
  ])('resolves by %s', (_label, selector) => {
    expect(resolveTeamId(projects(), selector)).toBe(11);
  });

  it('trims surrounding whitespace', () => {
    expect(resolveTeamId(projects(), '  Acme ')).toBe(11);
  });

  it('refuses a project the user is not a member of', () => {
    expect(() => resolveTeamId(projects(), 'Initech'))
      .toThrow(ProjectSelectionError);
    expect(() => resolveTeamId(projects(), 'Initech'))
      .toThrow(/not a member/);
  });
});

const JWT_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig';
const API_KEY_TOKEN = 'respan_test_key';
const TARGET_PROJECT = 'proj-other-uuid';
const TIME_WINDOW = { start_time: '2026-10-01T00:00:00Z', end_time: '2026-10-02T00:00:00Z' };

async function connectWith(token: string, responses: Array<unknown> = [{}]) {
  let index = 0;
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(responses[Math.min(index++, responses.length - 1)]), { status: 200 }));
  const auth = {
    auth: `Bearer ${token}`,
    baseUrl: 'https://api.example.invalid',
    fetch: fetchMock,
  } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth, undefined, undefined, false, true).connect(b);
  const client = new Client({ name: 'in-project-test', version: '1' });
  await client.connect(a);
  const callAt = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    return {
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
  };
  return { client, fetchMock, callAt };
}

describe('per-call in_project', () => {
  it('exposes in_project on sign-in sessions and sends X-Respan-Project-Id without leaking it into query or body', async () => {
    const { client, callAt } = await connectWith(JWT_TOKEN, [
      { results: [] },
      { filters: [] },
      { rows: [] },
      { version: 1, variables: {} },
      { choices: [{ message: { content: 'ok' } }] },
    ]);
    try {
      const { tools } = await client.listTools();
      const propsOf = (name: string) => tools.find((t) => t.name === name)?.inputSchema.properties ?? {};
      for (const name of ['span_list', 'span_filter_schema_get', 'query_run', 'prompt_run', 'model_usage_list']) {
        expect(propsOf(name), name).toHaveProperty('in_project');
      }
      expect(propsOf('log_create')).not.toHaveProperty('in_project');

      const search = await client.callTool({ name: 'tool_search', arguments: { keywords: 'select:model_usage_list' } });
      const [selected] = JSON.parse((search.content as Array<{ text: string }>)[0].text).tools;
      expect(selected.inputSchema.properties).toHaveProperty('in_project');

      const spanRes = await client.callTool({ name: 'span_list', arguments: { ...TIME_WINDOW, in_project: ` ${TARGET_PROJECT} ` } });
      expect(spanRes.isError).not.toBe(true);
      expect(callAt(0).headers.get('X-Respan-Project-Id')).toBe(TARGET_PROJECT);
      expect(callAt(0).query).not.toHaveProperty('in_project');
      expect(callAt(0).body).not.toHaveProperty('in_project');

      const schemaRes = await client.callTool({ name: 'span_filter_schema_get', arguments: { in_project: TARGET_PROJECT } });
      expect(schemaRes.isError).not.toBe(true);
      expect(callAt(1).headers.get('X-Respan-Project-Id')).toBe(TARGET_PROJECT);
      expect(callAt(1).query).not.toHaveProperty('in_project');

      const queryRes = await client.callTool({ name: 'query_run', arguments: { query: 'SELECT 1', in_project: TARGET_PROJECT } });
      expect(queryRes.isError).not.toBe(true);
      expect(callAt(2).headers.get('X-Respan-Project-Id')).toBe(TARGET_PROJECT);
      expect(callAt(2).query).not.toHaveProperty('in_project');
      expect(callAt(2).body).not.toHaveProperty('in_project');

      const promptRes = await client.callTool({ name: 'prompt_run', arguments: { prompt_id: 'p1', version: 1, in_project: TARGET_PROJECT } });
      expect(promptRes.isError).not.toBe(true);
      expect(callAt(3).headers.get('X-Respan-Project-Id')).toBe(TARGET_PROJECT);
      expect(callAt(4).headers.get('X-Respan-Project-Id')).toBe(TARGET_PROJECT);
      expect(callAt(4).body).not.toHaveProperty('in_project');
    } finally { await client.close(); }
  });

  it('omits X-Respan-Project-Id when in_project is omitted on sign-in sessions', async () => {
    const { client, callAt } = await connectWith(JWT_TOKEN, [{ results: [] }]);
    try {
      const spanRes = await client.callTool({ name: 'span_list', arguments: { ...TIME_WINDOW } });
      expect(spanRes.isError).not.toBe(true);
      expect(callAt(0).headers.has('X-Respan-Project-Id')).toBe(false);
    } finally { await client.close(); }
  });

  it('hides in_project and sends no X-Respan-Project-Id on API-key sessions', async () => {
    const { client, callAt } = await connectWith(API_KEY_TOKEN, [{ results: [] }]);
    try {
      const { tools } = await client.listTools();
      for (const name of ['span_list', 'span_filter_schema_get', 'query_run', 'prompt_run']) {
        expect(tools.find((t) => t.name === name)?.inputSchema.properties ?? {}, name).not.toHaveProperty('in_project');
      }
      const search = await client.callTool({ name: 'tool_search', arguments: { keywords: 'select:model_usage_list' } });
      const [selected] = JSON.parse((search.content as Array<{ text: string }>)[0].text).tools;
      expect(selected.inputSchema.properties).not.toHaveProperty('in_project');

      const spanRes = await client.callTool({ name: 'span_list', arguments: { ...TIME_WINDOW, in_project: TARGET_PROJECT } });
      expect(spanRes.isError).not.toBe(true);
      expect(callAt(0).headers.has('X-Respan-Project-Id')).toBe(false);
    } finally { await client.close(); }
  });
});
