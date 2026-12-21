// lib/prompts/tools.ts
//
// prompt_run: the Playground's run of a prompt version, through the gateway's
// chat completions with a `prompt` reference, as an API key calls it.
// prompt_list: its name / tags / is_deleted shorthands become `filters`
// conditions, as the backend executor builds them.
// prompt_version_update and prompt_deploy: what their backend executors
// (utils/mcp/tools/prompt_tools.py in respan-backend) do on top of one
// request. The version endpoint refuses an edit of a committed version, so the
// edit goes to the draft, or to a new draft seeded from that version; the
// deploy endpoint refuses a draft, so the current draft is committed first.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PROJECT_ARGUMENT, passedArgs, registerBackendTool, withProjectArgument } from '../shared/backend-tool.js';
import { inProject, rawFetch, rawFetchWithHeaders, requireClient, type AuthenticatedClient } from '../shared/client.js';
import { ADDITIVE_WRITE_TOOL, DESTRUCTIVE_TOOL } from '../shared/tool-policy.js';
import { READ_ONLY_WORKSPACE_TOOL, textResult } from '../shared/tool-result.js';

export const PROMPT_RUN_TOOL_NAME = 'prompt_run';
export const PROMPT_DEPLOY_TOOL_NAME = 'prompt_deploy';
export const PROMPT_VERSION_UPDATE_TOOL_NAME = 'prompt_version_update';
export const PROMPT_LIST_TOOL_NAME = 'prompt_list';

const CHAT_COMPLETIONS_PATH = '/api/chat/completions';
const LOG_ID_HEADER = 'x-respan-log-id';
const LATEST_VERSION = 'latest';
/** prompt_list shorthand -> the `filters` operator it is sent with. */
const PROMPT_LIST_SHORTHANDS: Readonly<Record<string, string>> = { name: 'icontains', tags: 'overlap', is_deleted: '' };

/** The version endpoint's refusal of an edit to a committed version. */
const READONLY_REFUSAL = /readonly prompt version/;
/** At most one draft exists, and the list is newest first. */
const DRAFT_LOOKUP_PAGE_SIZE = 100;
/** A version's content: what an edit may set and a new draft carries over. */
const VERSION_CONTENT_KEYS = ['messages', 'description', 'model', 'temperature', 'max_tokens', 'top_p', 'frequency_penalty', 'presence_penalty', 'stream', 'variables', 'fallback_models', 'load_balance_models', 'tools', 'tool_choice', 'response_format', 'reasoning_effort', 'seed', 'thinking', 'verbosity', 'json_schema', 'is_enforcing_response_format'] as const;
/** Server-owned columns of a version, never copied into a new draft. */
const VERSION_IDENTITY_KEYS: ReadonlySet<string> = new Set(['created_at', 'current_prompt', 'edited_by', 'id', 'live_prompt', 'parent_prompt', 'prompt', 'prompt_version_id', 'readonly', 'request_logs', 'updated_at', 'version']);
const draftForkedNotice = (version: unknown) => `The version you targeted was already committed, so the edit was applied to a NEW DRAFT, version ${version}. A draft does not affect anything that is running: test it with prompt_run, commit it with prompt_commit, then make it live with prompt_deploy (deploy only when the user asked for the change to go live).`;

/** The deploy endpoint's refusal of a draft: "Cannot deploy a draft version. Commit it first." */
const DRAFT_REFUSAL = /Cannot deploy a draft|Commit it first/;

type Json = Record<string, any>;

const enc = encodeURIComponent;
const promptPath = (promptId: string) => `/api/prompts/${enc(promptId)}/`;

function asObject(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}

function errorResult(text: string) {
  return { isError: true as const, content: [{ type: 'text' as const, text }] };
}

const PROMPT_RUN_DESCRIPTION = `Run a prompt version once with variables and return the model's answer: the Playground's run, for testing a prompt before or after deploying it. BILLED: every run is a real model call, charged to this project like any other request (or to your own provider key when one is set up), and it appears in the logs. Ask before running it in a loop.

version picks what runs: a version number (drafts included, so an edit can be tried before it is committed), "latest" for the newest version, or leave it out for the deployed version, the one production requests without a version get. Leaving it out fails when nothing is deployed yet.

variables fill the {{name}} placeholders. Any you leave out take the version's saved values, as the Playground does.

Returns prompt_id, version (the number that ran), variables (as sent), output (the answer text), tool_calls, finish_reason, model, usage (tokens) and log_id; pass log_id as span_id to span_get for cost and latency.`;

/** The version the call runs, read the way the gateway picks it, or an error text. */
async function versionToRun(client: AuthenticatedClient, promptId: string, version: number | string | undefined): Promise<Json | string> {
  if (typeof version === 'number') {
    return asObject(await rawFetch(client, `${promptPath(promptId)}versions/${version}/`, { method: 'GET' }));
  }
  const prompt = asObject(await rawFetch(client, promptPath(promptId), { method: 'GET' }));
  if (version === LATEST_VERSION) return asObject(prompt.current_version);
  const live = asObject(prompt.live_version);
  if (!Object.keys(live).length) {
    return `Prompt ${promptId} has no deployed version, so nothing ran and nothing was billed. Pass version (a number or "latest"), or deploy one with prompt_deploy first.`;
  }
  return live;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function registerPromptTools(server: McpServer, client: AuthenticatedClient | null): void {
  server.registerTool(
    PROMPT_RUN_TOOL_NAME,
    {
      title: 'Run prompt (Playground)',
      description: PROMPT_RUN_DESCRIPTION,
      inputSchema: withProjectArgument(client, {
        prompt_id: z.string().describe('The prompt to run (prompt_id from prompt_list).'),
        version: z.union([z.number().int(), z.literal(LATEST_VERSION)]).optional()
          .describe('A version number (drafts included) or "latest". Omit to run the deployed version.'),
        variables: z.record(z.any()).optional()
          .describe('Values for the {{name}} placeholders, e.g. {"user_input": "Hi"}. Omitted ones keep their saved values.'),
      }),
      annotations: ADDITIVE_WRITE_TOOL,
    },
    async (args) => {
      const c = inProject(requireClient(client), args[PROJECT_ARGUMENT]);
      const promptId = args.prompt_id;
      const resolved = await versionToRun(c, promptId, args.version);
      if (typeof resolved === 'string') return errorResult(resolved);
      const variables = { ...asObject(resolved.variables), ...(args.variables ?? {}) };
      const reference: Json = { prompt_id: promptId, variables };
      if (args.version !== undefined) reference.version = args.version;
      const { body, headers } = await rawFetchWithHeaders(c, CHAT_COMPLETIONS_PATH, {
        method: 'POST',
        body: { prompt: reference, stream: false },
      });
      const completion = asObject(body);
      const choice = asObject(Array.isArray(completion.choices) ? completion.choices[0] : undefined);
      const message = asObject(choice.message);
      return textResult(JSON.stringify({
        prompt_id: promptId,
        version: resolved.version ?? args.version ?? null,
        variables,
        output: message.content ?? null,
        tool_calls: message.tool_calls ?? null,
        finish_reason: choice.finish_reason ?? null,
        model: completion.model ?? null,
        usage: completion.usage ?? null,
        log_id: headers.get(LOG_ID_HEADER),
      }));
    },
  );

  registerBackendTool(server, client, PROMPT_DEPLOY_TOOL_NAME, DESTRUCTIVE_TOOL, async (c, args) => {
    const promptId: string = args.prompt_id;
    const version: number = args.version;
    const deploymentsPath = `${promptPath(promptId)}deployments/`;
    try {
      return await rawFetch(c, deploymentsPath, { method: 'POST', body: { version } });
    } catch (error) {
      if (!DRAFT_REFUSAL.test(errorMessage(error))) throw error;
    }
    // Only the current draft can be committed (the commit endpoint takes no version).
    const prompt = asObject(await rawFetch(c, promptPath(promptId), { method: 'GET' }));
    const draftVersion = asObject(prompt.current_version).version;
    if (draftVersion !== version) {
      throw new Error(`Version ${version} is a draft but not the current one (current draft is v${draftVersion}); nothing was deployed. Deploy a committed version, or the current draft.`);
    }
    const committed = asObject(await rawFetch(c, `${promptPath(promptId)}commits/`, { method: 'POST', body: {} }));
    const committedVersion = committed.version ?? version;
    const deployed = await rawFetch(c, deploymentsPath, { method: 'POST', body: { version: committedVersion } });
    return { ...asObject(deployed), message: `Committed draft v${committedVersion}, then deployed it.` };
  });

  registerBackendTool(server, client, PROMPT_LIST_TOOL_NAME, READ_ONLY_WORKSPACE_TOOL, async (c, args) => {
    const filters: Json = { ...asObject(args.filters) };
    for (const [key, operator] of Object.entries(PROMPT_LIST_SHORTHANDS)) {
      if (args[key] !== undefined && args[key] !== null) filters[key] = { operator, value: args[key] };
    }
    return rawFetch(c, '/api/prompts/list/', {
      method: 'POST',
      query: { page: args.page, page_size: args.page_size, sort_by: args.sort_by },
      body: Object.keys(filters).length ? { filters } : {},
    });
  });

  registerBackendTool(server, client, PROMPT_VERSION_UPDATE_TOOL_NAME, DESTRUCTIVE_TOOL, async (c, args) => {
    const promptId: string = args.prompt_id;
    const versionsPath = `${promptPath(promptId)}versions/`;
    const edit = passedArgs(args, VERSION_CONTENT_KEYS);
    // An empty edit of a committed version would make an empty draft.
    if (!Object.keys(edit).length) throw new Error(`No fields to update. Pass at least one of: ${VERSION_CONTENT_KEYS.join(', ')}.`);
    try {
      return await rawFetch(c, `${versionsPath}${args.version}/`, { method: 'PATCH', body: edit });
    } catch (error) {
      if (!READONLY_REFUSAL.test(errorMessage(error))) throw error;
    }
    const listed = asObject(await rawFetch(c, versionsPath, { method: 'GET', query: { page_size: DRAFT_LOOKUP_PAGE_SIZE } }));
    const rows: Json[] = Array.isArray(listed.results) ? listed.results : [];
    const draft = rows.find((row) => row && !row.readonly);
    // A second draft would strand the first: a commit takes only the newest.
    if (draft) return rawFetch(c, `${versionsPath}${draft.version}/`, { method: 'PATCH', body: edit });
    const source = asObject(await rawFetch(c, `${versionsPath}${args.version}/`, { method: 'GET' }));
    const seeded = Object.fromEntries(Object.entries(source).filter(([key]) => !VERSION_IDENTITY_KEYS.has(key)));
    const forked = asObject(await rawFetch(c, versionsPath, { method: 'POST', body: { ...seeded, ...edit } }));
    return { ...forked, is_live: false, message: draftForkedNotice(forked.version) };
  });
}
