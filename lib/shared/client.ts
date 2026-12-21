import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { RespanClient } from '@respan/respan-api';

export interface AuthConfig {
  token: string;
  baseUrl?: string;
}

export interface AuthenticatedClient {
  client: RespanClient;
  auth: string; // "Bearer <token>"
  baseUrl: string; // For endpoints not yet in the SDK
  // Used by rawFetch when set, so the hosted handler can see a backend 401 on
  // raw calls too and send the OAuth client back through login.
  fetch?: typeof fetch;
  /** Runs this client's calls in this project instead of the account's active one. */
  projectId?: string;
}

/** The backend scopes one request to the named project, without switching the user. */
export const PROJECT_ID_HEADER = 'X-Respan-Project-Id';

/** `client` with its calls run in `projectId`, when a non-empty string is given. */
export function inProject(client: AuthenticatedClient, projectId: unknown): AuthenticatedClient {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : '';
  return trimmed ? { ...client, projectId: trimmed } : client;
}

const DEFAULT_BASE_URL = 'https://api.respan.ai';

export function createClient(auth: AuthConfig, baseUrl?: string): AuthenticatedClient {
  const resolvedBaseUrl = baseUrl || auth.baseUrl || DEFAULT_BASE_URL;
  const authHeader = `Bearer ${auth.token}`;
  return {
    // @respan/respan-api 0.1.21 makes `authorization` a required option, but requests are signed
    // from `respanApiKey`; pass the caller's credential so SDK calls never fall back to RESPAN_API_KEY.
    client: new RespanClient({
      environment: resolvedBaseUrl,
      authorization: authHeader,
      respanApiKey: auth.token,
    }),
    auth: authHeader,
    baseUrl: resolvedBaseUrl,
  };
}

const BEARER_PREFIX = 'Bearer ';
/** A backend sign-in token (a JWT: three base64url parts); API keys never look like one. */
const JWT_SHAPE = /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/;

/**
 * True when the connection calls the backend with a sign-in (OAuth, or a
 * `respan login` session), not an API key.
 */
export function isSignInSession(client: AuthenticatedClient): boolean {
  return client.auth.startsWith(BEARER_PREFIX) && JWT_SHAPE.test(client.auth.slice(BEARER_PREFIX.length));
}

/** True when rawFetch failed with a 401: the backend did not accept the caller's credentials. */
export function isUnauthorized(error: unknown): boolean {
  return error instanceof Error && /^401\b/.test(error.message);
}

/** What the agent can do about a failed backend call, by HTTP status. */
export const NEXT_STEP_BY_STATUS: Readonly<Record<number, string>> = {
  400: 'Fix the arguments the error names and call again. tool_search with "select:<tool name>" returns the full input schema.',
  401: 'Respan did not accept the credential. With OAuth, sign in again. With an API key, check it under Settings > API keys; if other tools work with the same key, this tool needs an OAuth sign-in instead.',
  403: 'The credential cannot do this. Check that the API key is valid, not expired and allowed to make this change (Settings > API keys), or that the signed-in user has the role it needs.',
  404: 'Nothing with that id exists in the current project. Get a valid id from the matching *_list tool. Ids from another project are not visible here; with OAuth, project_list shows your other projects.',
  409: 'This conflicts with the current state, such as a duplicate name or a concurrent change. Read the current record with its *_get tool, then call again.',
  429: 'Rate limited. Wait, then call again once. Summary tools and smaller pages need fewer calls.',
};
/** Starts the line rawFetch appends to an error message. */
export const NEXT_STEP_PREFIX = '\nNext step: ';
const NEXT_STEP_SERVER_ERROR = 'Respan failed on its side. Call again once; if it fails again, narrow the time range or page size, and report the time of the call to Respan support.';

/** `message` without the next step rawFetch appended, for callers that explain the error themselves. */
export function withoutNextStep(message: string): string {
  const index = message.indexOf(NEXT_STEP_PREFIX);
  return index === -1 ? message : message.slice(0, index);
}

/** The next step for a failed call, or undefined for statuses with none. */
export function nextStepFor(status: number, retryAfter?: string | null): string | undefined {
  if (status >= 500) return NEXT_STEP_SERVER_ERROR;
  const step = NEXT_STEP_BY_STATUS[status];
  // Retry-After may also be an HTTP date; only seconds read as a wait.
  if (status === 429 && step && retryAfter && /^\d+$/.test(retryAfter.trim())) {
    return `${step} Retry after ${retryAfter.trim()} seconds.`;
  }
  return step;
}

/**
 * Raw fetch helper for endpoints not yet in the SDK.
 * Throws on non-2xx with the response body included, then a line saying
 * what to do next. The message keeps its leading status (isUnauthorized).
 */
export async function rawFetch(
  client: AuthenticatedClient,
  path: string,
  init: RawFetchInit = {},
): Promise<unknown> {
  return (await rawFetchWithHeaders(client, path, init)).body;
}

export interface RawFetchInit {
  method?: string;
  body?: unknown;
  /** A list value is sent repeated: `?tag=a&tag=b`. */
  query?: Record<string, string | number | boolean | readonly string[] | undefined>;
  /** Extra request headers (e.g. If-Match); Content-Type and Authorization are always set. */
  headers?: Record<string, string>;
}

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;

function assertSafeRequestPath(path: string): void {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`Refusing request path that is not origin-relative: ${path}`);
  }
  if (CONTROL_CHAR_PATTERN.test(path) || path.includes('\\')) {
    throw new Error('Refusing request path containing forbidden characters.');
  }
  const end = path.search(/[?#]/);
  const pathname = end === -1 ? path : path.slice(0, end);
  for (const segment of pathname.split('/')) {
    if (segment === '.' || segment === '..') {
      throw new Error('Refusing request path containing traversal segments.');
    }
    try {
      const decoded = decodeURIComponent(segment);
      if (decoded === '.' || decoded === '..') {
        throw new Error('Refusing request path containing encoded traversal segments.');
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Refusing request path')) throw error;
    }
  }
}

/** rawFetch, also returning the response headers (e.g. the gateway's log id). */
export async function rawFetchWithHeaders(
  client: AuthenticatedClient,
  path: string,
  init: RawFetchInit = {},
): Promise<{ body: unknown; headers: Headers }> {
  assertSafeRequestPath(path);
  const baseUrl = new URL(client.baseUrl);
  const parsedUrl = new URL(path, baseUrl);
  if (parsedUrl.origin !== baseUrl.origin) {
    throw new Error(`Refusing cross-origin request URL: ${parsedUrl.origin}`);
  }
  for (const [key, value] of Object.entries(init.query ?? {})) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) parsedUrl.searchParams.append(key, String(item));
  }
  const url = parsedUrl.toString();
  const res = await (client.fetch ?? fetch)(url, {
    method: init.method || 'POST',
    redirect: 'manual',
    headers: {
      ...init.headers,
      'Content-Type': 'application/json',
      Authorization: client.auth,
      ...(client.projectId ? { [PROJECT_ID_HEADER]: client.projectId } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let parsed: unknown;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  if (!res.ok) {
    const step = nextStepFor(res.status, res.headers.get('retry-after'));
    const detail = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
    throw Object.assign(
      new Error(`${res.status} ${res.statusText}: ${detail}${step ? `${NEXT_STEP_PREFIX}${step}` : ''}`),
      { status: res.status },
    );
  }
  return { body: parsed, headers: res.headers };
}

/**
 * Read credentials from ~/.respan/credentials.json (written by `respan login`).
 * Returns the active profile's token and baseUrl, or null if not available.
 */
function resolveAuthFromCredentialFile(): AuthConfig | null {
  try {
    const configDir = join(homedir(), '.respan');

    // Read active profile from config.json
    let activeProfile = 'default';
    try {
      const configRaw = readFileSync(join(configDir, 'config.json'), 'utf-8');
      const config = JSON.parse(configRaw);
      if (config.activeProfile) {
        activeProfile = config.activeProfile;
      }
    } catch {
      // No config file or invalid — use default profile
    }

    // Read credentials.json
    const credsRaw = readFileSync(join(configDir, 'credentials.json'), 'utf-8');
    const creds = JSON.parse(credsRaw);
    const credential = creds[activeProfile];
    if (!credential) return null;

    // Support both api_key and jwt credential types
    let token: string | undefined;
    if (credential.type === 'api_key' && credential.apiKey) {
      token = credential.apiKey;
    } else if (credential.type === 'jwt' && credential.accessToken) {
      token = credential.accessToken;
    }

    if (!token) return null;

    return {
      token,
      baseUrl: credential.baseUrl || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Resolve auth from environment variables or credential file.
 * Priority: env var > credential file
 */
export function resolveAuthFromEnv(): AuthConfig | null {
  // 1. Environment variable (highest priority)
  const envToken = process.env.RESPAN_API_KEY;
  if (envToken) {
    return {
      token: envToken,
      baseUrl: process.env.RESPAN_API_BASE_URL || undefined,
    };
  }

  // 2. Credential file (~/.respan/credentials.json, written by `respan login`)
  return resolveAuthFromCredentialFile();
}

export function requireClient(client: AuthenticatedClient | null): AuthenticatedClient {
  if (!client) {
    throw new Error(
      'This tool requires authentication. Set RESPAN_API_KEY or run `respan login` to authenticate.'
    );
  }
  return client;
}
