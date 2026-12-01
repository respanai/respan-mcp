import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/shared/mcp-handler.js';
import type { AuthenticatedClient } from '../lib/shared/client.js';
import {
  LEGACY_LOG_CREATE_PATH,
  SAMPLE_LOG_PATH,
  SAMPLE_METADATA_KEY,
  SAMPLE_METADATA_VALUE,
  SIGN_IN_REFUSAL,
} from '../lib/logs/create.js';
import { SERVER_INSTRUCTIONS } from '../lib/shared/instructions.js';

type Reply = { status?: number; body: unknown };

/** A backend sign-in token's shape: what an OAuth connection forwards. */
const SIGN_IN_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoxfQ.c2lnbmF0dXJl';

async function fixture(responses: Reply[], token = 'fixture') {
  let index = 0;
  const fetch = vi.fn(async () => {
    const response = responses[Math.min(index++, responses.length - 1)];
    return new Response(JSON.stringify(response.body), { status: response.status ?? 200 });
  });
  const auth = { auth: `Bearer ${token}`, baseUrl: 'https://api.example.invalid', fetch } as unknown as AuthenticatedClient;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(auth).connect(b);
  const client = new Client({ name: 'log-create-test', version: '1' });
  await client.connect(a);
  const call = (i: number) => {
    const [url, init] = fetch.mock.calls[i] as unknown as [string, RequestInit];
    return { method: init.method, path: new URL(url).pathname, body: init.body ? JSON.parse(String(init.body)) : undefined };
  };
  return { client, fetch, call };
}

/** Runs the tool while advancing fake time, so the poll interval does not slow the test. */
async function runTool(client: Client) {
  const pending = client.callTool({ name: 'log_create', arguments: {} });
  await vi.runAllTimersAsync();
  const result: any = await pending;
  return { result, payload: result.isError ? null : JSON.parse(result.content[0].text) };
}

describe('log_create', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('asks the setup check for its unbilled sample and reads it back until it is stored', async () => {
    const { client, call, fetch } = await fixture([
      { status: 201, body: { unique_id: 'log-1' } },
      { status: 404, body: { detail: 'Not found.' } },
      { body: { id: 'log-1' } },
    ]);
    try {
      const { result, payload } = await runTool(client);
      expect(result.isError).toBeFalsy();
      expect(payload).toMatchObject({ span_id: 'log-1', is_stored: true });
      // The backend builds and marks the sample: the tool sends no body.
      expect(call(0)).toEqual({ method: 'POST', path: SAMPLE_LOG_PATH, body: undefined });
      expect(call(1)).toMatchObject({ method: 'GET', path: '/api/request-logs/log-1/' });
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      await client.close();
    }
  });

  it('on a backend without the setup check, logs the labeled sample through the logging API', async () => {
    const { client, call, fetch } = await fixture([
      { status: 404, body: { detail: 'Not found.' } },
      { status: 201, body: { unique_id: 'log-4' } },
      { body: { id: 'log-4' } },
    ]);
    try {
      const { payload } = await runTool(client);
      expect(payload).toMatchObject({ span_id: 'log-4', is_stored: true });
      const created = call(1);
      expect(created).toMatchObject({ method: 'POST', path: LEGACY_LOG_CREATE_PATH });
      expect(created.body.cost).toBe(0);
      expect(created.body.metadata).toEqual({ [SAMPLE_METADATA_KEY]: SAMPLE_METADATA_VALUE });
      expect(fetch).toHaveBeenCalledTimes(3);
    } finally {
      await client.close();
    }
  });

  it('does not fall back on a setup-check error other than not-found', async () => {
    const { client, fetch } = await fixture([{ status: 502, body: { detail: 'The sample log could not be sent; try again.' } }]);
    try {
      const { result } = await runTool(client);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('502');
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
    }
  });

  it('says when the log is not readable within the wait', async () => {
    const { client } = await fixture([
      { status: 201, body: { unique_id: 'log-2' } },
      { status: 404, body: { detail: 'Not found.' } },
    ]);
    try {
      const { payload } = await runTool(client);
      expect(payload.is_stored).toBe(false);
      expect(payload.next_step).toContain('span_get');
    } finally {
      await client.close();
    }
  });

  it('on an OAuth sign-in, sends nothing and points to span_list', async () => {
    const { client, fetch } = await fixture([{ status: 403, body: { detail: 'API key is invalid' } }], SIGN_IN_TOKEN);
    try {
      const { result } = await runTool(client);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(SIGN_IN_REFUSAL);
      expect(result.content[0].text).toContain('span_list');
      expect(fetch).not.toHaveBeenCalled();
      expect(SERVER_INSTRUCTIONS).toContain('log_create (API key only');
    } finally {
      await client.close();
    }
  });

  it('fails on an error other than not-found', async () => {
    const { client } = await fixture([
      { status: 201, body: { unique_id: 'log-3' } },
      { status: 403, body: { detail: 'Forbidden' } },
    ]);
    try {
      const { result } = await runTool(client);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('403');
    } finally {
      await client.close();
    }
  });
});
