// lib/logs/create.ts
//
// log_create: the onboarding "send a first log" step. It asks the backend's
// setup check (POST /api/onboarding/sample-log/) to log one labeled sample,
// and reads it back by id until it is stored, so an agent setting Respan up
// can prove the project receives data. The backend builds the sample and marks
// it itself, so it is not billed as a log; a backend without the setup check
// (404) gets the same sample through the public logging API instead.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isSignInSession, rawFetch, requireClient, type AuthenticatedClient } from '../shared/client.js';
import { ADDITIVE_WRITE_TOOL } from '../shared/tool-policy.js';
import { textResult } from '../shared/tool-result.js';

export const LOG_CREATE_TOOL_NAME = 'log_create';

/** The backend's setup check: it logs its own sample, unbilled. */
export const SAMPLE_LOG_PATH = '/api/onboarding/sample-log/';
/** The public logging API, for a backend that predates the setup check. */
export const LEGACY_LOG_CREATE_PATH = '/api/request-logs/create/';
const logPath = (logId: string) => `/api/request-logs/${encodeURIComponent(logId)}/`;

/** Metadata key and value every sample log carries, so it can be filtered out. */
export const SAMPLE_METADATA_KEY = 'respan_sample';
export const SAMPLE_METADATA_VALUE = 'setup_check';

/**
 * The legacy route's sample, the same one the setup check logs: cost 0 and
 * explicit token counts, so it adds nothing to cost charts and logs without an
 * estimated-usage warning.
 */
const LEGACY_SAMPLE_LOG = {
  model: 'respan-sample',
  log_type: 'chat',
  input: [{ role: 'user', content: 'Respan setup check: is my project receiving logs?' }],
  output: { role: 'assistant', content: 'Yes. This sample log reached your Respan project.' },
  prompt_tokens: 12,
  completion_tokens: 11,
  cost: 0,
  metadata: { [SAMPLE_METADATA_KEY]: SAMPLE_METADATA_VALUE },
};

/** Ingestion is asynchronous: a log is readable a few seconds after it is accepted. */
const POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 30_000;
const NOT_FOUND_STATUS = 404;

const LOG_CREATE_DESCRIPTION = `Send one labeled sample log to this project and wait until it is stored: the setup check that proves the project receives data, for a first log while onboarding or when logs seem missing.

The sample has model "respan-sample", cost 0 and metadata ${SAMPLE_METADATA_KEY}="${SAMPLE_METADATA_VALUE}" (filter on that to hide it). It is not billed as a log, but it shows in log lists and counts, and logs cannot be deleted, so send it once rather than in a loop.

It needs an API key connection: the logging API refuses an OAuth sign-in. On OAuth, check that data arrives with span_list instead.

To check that the user's own app is sending data, use span_list over the last few minutes (start_time and end_time) instead.

Returns span_id (the log's id), is_stored (true once the log can be read back, usually within a few seconds; the tool waits up to ${POLL_TIMEOUT_MS / 1000}s) and waited_seconds. Pass span_id to span_get to see the stored log.`;

/** The setup check and the logging API take API keys only, and answer a sign-in with a misleading "API key is invalid". */
export const SIGN_IN_REFUSAL = 'log_create needs an API key connection; the logging API refuses an OAuth sign-in, and nothing was sent. '
  + 'On OAuth, use span_list over the last few minutes (start_time and end_time) to check that data arrives.';

function errorStatus(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

/** True once the log reads back by id; a 404 means not stored yet. */
async function isLogStored(client: AuthenticatedClient, logId: string): Promise<boolean> {
  try {
    await rawFetch(client, logPath(logId), { method: 'GET' });
    return true;
  } catch (error) {
    if (errorStatus(error) === NOT_FOUND_STATUS) return false;
    throw error;
  }
}

/** The setup check's sample, or on a backend without it (404), the logging API's. */
async function sendSample(client: AuthenticatedClient): Promise<unknown> {
  try {
    return await rawFetch(client, SAMPLE_LOG_PATH, { method: 'POST' });
  } catch (error) {
    if (errorStatus(error) !== NOT_FOUND_STATUS) throw error;
    return rawFetch(client, LEGACY_LOG_CREATE_PATH, { method: 'POST', body: LEGACY_SAMPLE_LOG });
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function registerLogCreateTool(server: McpServer, client: AuthenticatedClient | null): void {
  server.registerTool(
    LOG_CREATE_TOOL_NAME,
    {
      title: 'Send a sample log (setup check)',
      description: LOG_CREATE_DESCRIPTION,
      inputSchema: {},
      annotations: ADDITIVE_WRITE_TOOL,
    },
    async () => {
      const c = requireClient(client);
      if (isSignInSession(c)) throw new Error(SIGN_IN_REFUSAL);
      const created = await sendSample(c) as { unique_id?: unknown } | null;
      const logId = typeof created?.unique_id === 'string' ? created.unique_id : null;
      if (!logId) throw new Error('The backend accepted the sample but returned no log id.');
      const startedAt = Date.now();
      let isStored = false;
      while (!isStored && Date.now() - startedAt < POLL_TIMEOUT_MS) {
        await sleep(POLL_INTERVAL_MS);
        isStored = await isLogStored(c, logId);
      }
      return textResult(JSON.stringify({
        span_id: logId,
        is_stored: isStored,
        waited_seconds: Math.round((Date.now() - startedAt) / 1000),
        ...(isStored ? {} : { next_step: `Not readable yet. Ingestion can lag under load: call span_get with span_id in a minute.` }),
      }, null, 2));
    },
  );
}
