import { describe, expect, it, vi } from 'vitest';
import { buildRequest } from '../lib/shared/backend-route.js';
import { BACKEND_ROUTES } from '../lib/shared/backend-routes.js';
import { rawFetchWithHeaders, type AuthenticatedClient } from '../lib/shared/client.js';

describe('buildRequest path parameter validation', () => {
  it('rejects traversal and unsafe values on standard path parameters', () => {
    const cases = [
      '.',
      '..',
      ' . ',
      ' .. ',
      '%2e',
      '%2e%2e',
      '%2E%2E',
      'a/../b',
      'a/%2e%2e/b',
      'a\\b',
      'bad\x00id',
      'bad\nid',
      '   ',
    ];
    for (const value of cases) {
      expect(() => buildRequest(BACKEND_ROUTES.dataset_get, { dataset_id: value }), JSON.stringify(value)).toThrow(/Invalid|required/);
    }
  });

  it('rejects traversal, empty segments, and unsafe values on slashed path parameters', () => {
    const cases = [
      '.',
      '..',
      '%2e%2e',
      'openai/../prompts/p1',
      'openai/%2e%2e/prompts/p1',
      '../keys/123',
      '/leading',
      'trailing/',
      'openai//gpt-6-luna',
      'openai\\gpt-6-luna',
      'openai/gpt\x00-6',
      '   ',
    ];
    for (const value of cases) {
      expect(() => buildRequest(BACKEND_ROUTES.route_delete, { name: value }), JSON.stringify(value)).toThrow(/Invalid|required/);
      expect(() => buildRequest(BACKEND_ROUTES.route_update, { name: value }), JSON.stringify(value)).toThrow(/Invalid|required/);
    }
  });

  it('preserves valid slashed and non-slashed path parameters', () => {
    expect(buildRequest(BACKEND_ROUTES.route_delete, { name: 'openai/gpt-6-luna' }))
      .toMatchObject({ method: 'DELETE', path: '/api/routes/openai/gpt-6-luna/' });
    expect(buildRequest(BACKEND_ROUTES.route_update, { name: 'team/my-route', mode: 'fallback' }))
      .toMatchObject({ method: 'PATCH', path: '/api/routes/team/my-route/' });
    expect(buildRequest(BACKEND_ROUTES.log_get, { span_id: 'a/b' }))
      .toMatchObject({ method: 'GET', path: '/clickhouse/request-logs/a%2Fb/' });
    expect(buildRequest(BACKEND_ROUTES.evaluator_get, { evaluator_id: 'e1:2' }))
      .toMatchObject({ method: 'GET', path: '/api/workflows/e1%3A2/' });
  });
});

describe('rawFetchWithHeaders path, origin, and redirect guards', () => {
  const makeClient = (fetchFn: typeof fetch): AuthenticatedClient => ({
    auth: 'Bearer test-token',
    baseUrl: 'https://api.respan.ai',
    fetch: fetchFn,
  } as unknown as AuthenticatedClient);

  it('rejects protocol-relative, absolute, traversal, and backslash paths before calling fetch', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
    const client = makeClient(fetchMock);
    const paths = [
      '//evil.example/x',
      'https://evil.example/x',
      'api/no-leading-slash',
      '/api/../secret',
      '/api/./secret',
      '/api/%2e%2e/secret',
      '/api/%2E/secret',
      '/api/foo\\bar',
      '/api/foo\nbar',
    ];
    for (const path of paths) {
      await expect(rawFetchWithHeaders(client, path), JSON.stringify(path)).rejects.toThrow(/Refusing/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses manual redirect handling for same-origin requests', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('{"ok":true}', { status: 200 }));
    const client = makeClient(fetchMock);
    await rawFetchWithHeaders(client, '/api/datasets/ds-1/', { method: 'GET', query: { page: 1 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.respan.ai/api/datasets/ds-1/?page=1');
    expect(init?.redirect).toBe('manual');
  });
});
