import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/shared/mcp-handler.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';

type Reply = { status?: number; body: unknown; headers?: Record<string, string> };

async function fixture(responses: Reply[]) {
  let index = 0;
  const fetch = vi.fn(async () => {
    const response = responses[Math.min(index++, responses.length - 1)];
    return new Response(JSON.stringify(response.body), { status: response.status ?? 200, headers: response.headers });
  });
  const auth = { auth: 'Bearer fixture', baseUrl: 'https://api.example.invalid', fetch } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth).connect(b);
  const client = new Client({ name: 'prompt-test', version: '1' });
  await client.connect(a);
  const call = (i = 0) => {
    const [url, init] = fetch.mock.calls[i] as unknown as [string, RequestInit];
    return { method: init.method, path: new URL(url).pathname, body: init.body ? JSON.parse(String(init.body)) : undefined };
  };
  return { client, fetch, call };
}
const text = (result: any): string => result.content[0].text;
const completion = {
  model: 'gpt-4o-mini',
  choices: [{ message: { role: 'assistant', content: 'banana' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 22, completion_tokens: 1, total_tokens: 23 },
};

describe('prompt_run', () => {
  it('runs a numbered version through chat completions, saved variables filled in', async () => {
    const { client, call } = await fixture([
      { body: { version: 3, variables: { word: 'apple', tone: 'dry' } } },
      { body: completion, headers: { 'X-Respan-Log-Id': 'log-1' } },
    ]);
    try {
      const result = await client.callTool({ name: 'prompt_run', arguments: { prompt_id: 'p1', version: 3, variables: { word: 'banana' } } });
      expect(call(0)).toEqual({ method: 'GET', path: '/api/prompts/p1/versions/3/', body: undefined });
      expect(call(1)).toEqual({
        method: 'POST',
        path: '/api/chat/completions',
        body: { prompt: { prompt_id: 'p1', version: 3, variables: { word: 'banana', tone: 'dry' } }, stream: false },
      });
      expect(JSON.parse(text(result))).toEqual({
        prompt_id: 'p1', version: 3, variables: { word: 'banana', tone: 'dry' }, output: 'banana', tool_calls: null,
        finish_reason: 'stop', model: 'gpt-4o-mini', usage: completion.usage, log_id: 'log-1',
      });
    } finally { await client.close(); }
  });

  it('runs the deployed version without naming one, as production does', async () => {
    const { client, call } = await fixture([
      { body: { live_version: { version: 2, variables: {} }, current_version: { version: 4 } } },
      { body: completion },
    ]);
    try {
      const result = await client.callTool({ name: 'prompt_run', arguments: { prompt_id: 'p1' } });
      expect(call(1).body).toEqual({ prompt: { prompt_id: 'p1', variables: {} }, stream: false });
      expect(JSON.parse(text(result)).version).toBe(2);
    } finally { await client.close(); }
  });

  it('refuses before any billed call when nothing is deployed', async () => {
    const { client, fetch } = await fixture([{ body: { live_version: null, current_version: { version: 1 } } }]);
    try {
      const result = await client.callTool({ name: 'prompt_run', arguments: { prompt_id: 'p1' } });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain('no deployed version');
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { await client.close(); }
  });
});

describe('prompt_deploy', () => {
  it('deploys a committed version in one call', async () => {
    const { client, fetch, call } = await fixture([{ status: 201, body: { version: 1 } }]);
    try {
      await client.callTool({ name: 'prompt_deploy', arguments: { prompt_id: 'p1', version: 1 } });
      expect(call(0)).toEqual({ method: 'POST', path: '/api/prompts/p1/deployments/', body: { version: 1 } });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { await client.close(); }
  });

  it('commits the current draft, then deploys it', async () => {
    const { client, call } = await fixture([
      { status: 400, body: { detail: 'Cannot deploy a draft version. Commit it first.' } },
      { body: { current_version: { version: 2 } } },
      { status: 201, body: { version: 2, readonly: true } },
      { status: 201, body: { version: 2 } },
    ]);
    try {
      const result = await client.callTool({ name: 'prompt_deploy', arguments: { prompt_id: 'p1', version: 2 } });
      expect(result.isError).toBeFalsy();
      expect(call(2)).toEqual({ method: 'POST', path: '/api/prompts/p1/commits/', body: {} });
      expect(call(3)).toEqual({ method: 'POST', path: '/api/prompts/p1/deployments/', body: { version: 2 } });
      expect(text(result)).toContain('Committed draft v2');
    } finally { await client.close(); }
  });

  it('commits nothing when the draft named is not the current one', async () => {
    const { client, fetch } = await fixture([
      { status: 400, body: { detail: 'Cannot deploy a draft version. Commit it first.' } },
      { body: { current_version: { version: 5 } } },
    ]);
    try {
      const result = await client.callTool({ name: 'prompt_deploy', arguments: { prompt_id: 'p1', version: 2 } });
      expect(result.isError).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { await client.close(); }
  });
});

describe('prompt_version_update', () => {
  const readonly = { status: 400, body: { readonly: ['You cannot edit a readonly prompt version'] } };
  const edit = { prompt_id: 'p1', version: 1, messages: [{ role: 'system', content: 'Be brief.' }] };

  it('edits a draft in place', async () => {
    const { client, fetch, call } = await fixture([{ body: { version: 1, readonly: false } }]);
    try {
      await client.callTool({ name: 'prompt_version_update', arguments: edit });
      expect(call(0)).toEqual({ method: 'PATCH', path: '/api/prompts/p1/versions/1/', body: { messages: edit.messages } });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { await client.close(); }
  });

  it('puts an edit of a committed version on the existing draft', async () => {
    const { client, call } = await fixture([
      readonly,
      { body: { results: [{ version: 3, readonly: false }, { version: 1, readonly: true }] } },
      { body: { version: 3 } },
    ]);
    try {
      await client.callTool({ name: 'prompt_version_update', arguments: edit });
      expect(call(2)).toEqual({ method: 'PATCH', path: '/api/prompts/p1/versions/3/', body: { messages: edit.messages } });
    } finally { await client.close(); }
  });

  it('forks a new draft from a committed version when there is none', async () => {
    const { client, call } = await fixture([
      readonly,
      { body: { results: [{ version: 1, readonly: true }] } },
      { body: { id: 'p1-1', version: 1, readonly: true, model: 'gpt-4o-mini', variables: { word: 'apple' }, messages: [] } },
      { status: 201, body: { version: 2, readonly: false } },
    ]);
    try {
      const result = await client.callTool({ name: 'prompt_version_update', arguments: edit });
      expect(call(3)).toEqual({
        method: 'POST',
        path: '/api/prompts/p1/versions/',
        body: { model: 'gpt-4o-mini', variables: { word: 'apple' }, messages: edit.messages },
      });
      const reply = JSON.parse(text(result));
      expect(reply.is_live).toBe(false);
      expect(reply.message).toContain('NEW DRAFT, version 2');
    } finally { await client.close(); }
  });

  it('sends nothing for an empty edit', async () => {
    const { client, fetch } = await fixture([{ body: {} }]);
    try {
      const result = await client.callTool({ name: 'prompt_version_update', arguments: { prompt_id: 'p1', version: 1 } });
      expect(result.isError).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally { await client.close(); }
  });
});

describe('prompt_list', () => {
  it('sends the name and tags shorthands as filters', async () => {
    const { client, call } = await fixture([{ body: { results: [] } }]);
    try {
      await client.callTool({ name: 'prompt_list', arguments: { name: 'Support', tags: ['t1'], filters: { model: { operator: '', value: 'gpt-4o-mini' } }, page_size: 5 } });
      const sent = call(0);
      expect(sent.path).toBe('/api/prompts/list/');
      expect(sent.body).toEqual({ filters: {
        model: { operator: '', value: 'gpt-4o-mini' },
        name: { operator: 'icontains', value: 'Support' },
        tags: { operator: 'overlap', value: ['t1'] },
      } });
    } finally { await client.close(); }
  });
});
