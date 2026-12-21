// lib/settings/tools.ts
//
// Project settings tools the backend catalog lacks or names twice:
// api_key_create (POST /api/keys/, the secret returned once), one limit-policy
// set (the catalog's limit_policy_config_* create/update/delete, served under
// limit_policy_*; the old names are aliases), webhook_config_list/delete
// without the catalog's sign-in-only wording, retention_get (the Data
// retention page, read only) and behavior_scoring_update (the Behaviors page's
// project switch).

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BackendRoute } from '../shared/backend-route.js';
import { BACKEND_TOOLS, registerBackendTool, type BackendToolContract } from '../shared/backend-tool.js';
import { isSignInSession, rawFetch, type AuthenticatedClient } from '../shared/client.js';
import { READ_ONLY_WORKSPACE_TOOL } from '../shared/tool-result.js';

/** A catalog contract served under `name` with its own description. */
function catalogContract(source: string, name: string, description: string): BackendToolContract {
  const contract = BACKEND_TOOLS.get(source);
  if (!contract) throw new Error(`lib/settings/tools.ts: '${source}' is not in lib/generated/backend-tools.json`);
  return { ...contract, name, description };
}

const API_KEY_CREATE_DESCRIPTION = `Create an API key for the current project and return its secret once: the Create key button on Settings > API keys. Use it for a key an app, CI job or teammate will use; api_key_list shows existing keys, never their secrets.

The response's api_key is the only time the secret is shown. Give it to the user to keep in their secret manager; never write it into code, files or logs yourself.

permissions_override limits what the key can do: ["*:read"] makes a read-only key (it reads project data and changes nothing); ["proxy:access"] only calls models through the gateway. Omit it for everything except managing API keys (a credential with limited access passes on its own); ["*"] gives full access, including managing API keys. A key never gets more access than the credential that creates it. expiry_date makes a temporary key; api_key_customer_revoke revokes one.

RETURNS: id, name, prefix, api_key (the secret, shown once), permissions_override, allowed_ip_ranges, expiry_date, status.`;

const LIMIT_POLICY_CREATE_DESCRIPTION = `Create a limit policy for the current project: a spend, request or token cap on the Limits page. Check limit_policy_list first so you do not add a duplicate; limit_policy_state_list shows usage against each limit right now.

Example, a $100 monthly spend cap on the whole project: scope "Organization", scope_value = the project id (the project field of any api_key_list row), metric "cost", period "month", rules [{"trigger": {"counter": {"operator": "gte", "value": 100}}, "severity": "hard", "is_active": true}]. A "hard" rule blocks requests once reached; a "soft" rule only warns (the limit_policy_soft_triggered webhook). To cap one customer, scope "Customer" and scope_value = their customer_identifier.

scope_value, metric, algorithm and period cannot change after creation: create a new policy instead. Changing or deleting a policy later needs a sign-in, or an API key granted limit_policies:update or limit_policies:delete.

RETURNS the saved policy: id, name, scope, scope_value, metric, period, rules, is_active and current_state (the current window and its value).`;

const LIMIT_POLICY_UPDATE_DESCRIPTION = `Change a limit policy's name, rules, priority or is_active. Rules replace the whole list, so send every rule to keep. Turning a policy off or raising a cap lifts a limit: confirm with the user first. To change what a policy counts (scope_value, metric, algorithm, period), create a new one with limit_policy_create and delete this one.

Needs a sign-in, or an API key granted limit_policies:update; other API keys get a 403.

RETURNS the saved policy.`;

const LIMIT_POLICY_DELETE_DESCRIPTION = `DESTRUCTIVE: delete a limit policy. Its cap stops applying at once and the policy cannot be restored. To pause it instead, use limit_policy_update with is_active false.

Ask the user to type the policy id to confirm, and pass it as user_confirmation; the server refuses a mismatch. Needs a sign-in, or an API key granted limit_policies:delete.`;

const WEBHOOK_CONFIG_LIST_DESCRIPTION = `List the project's webhooks, active and inactive unless active is set. Signing secrets are never returned.

RETURNS per webhook: id, name, url, event_type, is_active, api_key (the API key it is limited to, or null), created_at.`;

const WEBHOOK_CONFIG_DELETE_DESCRIPTION = `DESTRUCTIVE: permanently delete a webhook; it stops receiving events at once. To pause it instead, use webhook_config_update with active false.

Ask the user to type the webhook id to confirm, and pass it as user_confirmation; the server refuses a mismatch.`;

const BEHAVIOR_SCORING_UPDATE_DESCRIPTION = `Turn the project's whole span-behavior scoring pipeline on or off: the Enable behaviors switch on the Behaviors page. It gates every step that scores live spans (dispatch, the classifier, trace scoring), not one behavior. Turning it on adds scoring load: every live span is scored against each custom behavior that has is_scoring_live_traffic. While it is off, spans that arrive are not scored; behavior results, reads and analytics stay, and nothing scored before is deleted. One behavior's own live scoring is custom_behavior_update's is_scoring_live_traffic.

Ask the user to type the project_id to confirm, and pass it as user_confirmation; the server refuses a mismatch and changes nothing.

RETURNS the project, with is_span_behaviors_enabled.`;

const LIMIT_POLICY_PATH = '/api/limit-policies/{policy_id}/';

export const SETTINGS_ROUTES: Readonly<Record<string, BackendRoute>> = {
  api_key_create: {
    requests: [{ method: 'POST', path: '/api/keys/', body: ['name', 'permissions_override', 'expiry_date', 'allowed_ip_ranges'] }],
    contract: {
      name: 'api_key_create',
      description: API_KEY_CREATE_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: "Display name, e.g. 'ci-readonly'. A name an active key already has gets a random suffix." },
          permissions_override: {
            type: 'array',
            items: { type: 'string' },
            description: 'What the key may do: ["*:read"] read-only, ["proxy:access"] gateway calls only. Omit for everything except managing API keys; ["*"] for full access.',
          },
          expiry_date: { type: 'string', description: 'When the key stops working, ISO 8601 UTC. Omit for no expiry.' },
          allowed_ip_ranges: {
            type: 'array',
            items: { type: 'string' },
            description: 'IP addresses or CIDR ranges the key may be used from. Omit for any address.',
          },
        },
        required: ['name'],
      },
    },
  },
  limit_policy_create: {
    requests: [{ method: 'POST', path: '/api/limit-policies/', body: ['name', 'scope', 'scope_value', 'compose', 'metric', 'algorithm', 'period', 'effective_at', 'expires_at', 'anchor', 'anchor_at', 'refill_rate', 'rules', 'priority', 'is_active', 'include_existing_usage'] }],
    contract: catalogContract('limit_policy_config_create', 'limit_policy_create', LIMIT_POLICY_CREATE_DESCRIPTION),
  },
  limit_policy_update: {
    requests: [{ method: 'PATCH', path: LIMIT_POLICY_PATH, body: ['name', 'scope', 'rules', 'priority', 'is_active'] }],
    destructive: true,
    contract: catalogContract('limit_policy_config_update', 'limit_policy_update', LIMIT_POLICY_UPDATE_DESCRIPTION),
  },
  limit_policy_delete: {
    requests: [{ method: 'DELETE', path: LIMIT_POLICY_PATH }],
    destructive: true,
    confirm: 'policy_id',
    contract: catalogContract('limit_policy_config_delete', 'limit_policy_delete', LIMIT_POLICY_DELETE_DESCRIPTION),
  },
  behavior_scoring_update: {
    requests: [{ method: 'PATCH', path: '/user/organization/{project_id}/', body: ['is_enabled'] }],
    renames: { is_enabled: 'is_span_behaviors_enabled' },
    destructive: true,
    confirm: 'project_id',
    requires: 'a project admin or owner',
    contract: {
      name: 'behavior_scoring_update',
      description: BEHAVIOR_SCORING_UPDATE_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          project_id: { type: 'string', description: "The project's id: unique_organization_id from project_get, or the project field of any api_key_list row." },
          is_enabled: { type: 'boolean', description: 'true scores live spans with the project\'s behaviors; false stops it.' },
          user_confirmation: { type: 'string', description: 'The exact project_id, as the user typed it to confirm.' },
        },
        required: ['project_id', 'is_enabled', 'user_confirmation'],
      },
    },
  },
  webhook_config_list: {
    requests: [{ method: 'GET', path: '/v2/webhooks', query: ['event_type', 'active'] }],
    renames: { active: 'is_active' },
    contract: catalogContract('webhook_config_list', 'webhook_config_list', WEBHOOK_CONFIG_LIST_DESCRIPTION),
  },
  webhook_config_delete: {
    requests: [{ method: 'DELETE', path: '/v2/webhooks/{webhook_id}' }],
    destructive: true,
    confirm: 'webhook_id',
    contract: catalogContract('webhook_config_delete', 'webhook_config_delete', WEBHOOK_CONFIG_DELETE_DESCRIPTION),
  },
};

export const RETENTION_GET_TOOL_NAME = 'retention_get';

const RETENTION_GET_DESCRIPTION = `Read how long the current project keeps its logs: Settings > Data retention.

RETURNS: project_id; effective_logs_retention_period_in_days, the window enforced now (null = logs are kept indefinitely); logs_retention_source, where that window comes from (plan, workspace or project); logs_retention_period_in_days, this project's own setting (null = none, so the workspace or plan default applies).

Retention is changed in Settings > Data retention, not through this server: a shorter window permanently deletes older logs.`;

/** The fields of the project record that describe log retention. */
const RETENTION_FIELDS = ['effective_logs_retention_period_in_days', 'logs_retention_source', 'logs_retention_period_in_days'] as const;

const KEY_LIST_PATH = '/api/keys/list/';
const CURRENT_PROJECT_PATH = '/auth/current-organization/';
const projectPath = (projectId: string) => `/user/organization/${encodeURIComponent(projectId)}/`;

/**
 * The current project's id. A sign-in reads the session's current project,
 * as project_list does. API keys cannot read that endpoint, but every key row
 * (revoked ones too) names its project, and an API key connection always has
 * its own key to list.
 */
async function currentProjectId(client: AuthenticatedClient): Promise<string> {
  if (client.projectId) return client.projectId;
  let projectId: unknown;
  if (isSignInSession(client)) {
    const current = await rawFetch(client, CURRENT_PROJECT_PATH, { method: 'GET' }) as { unique_organization_id?: unknown } | null;
    projectId = current?.unique_organization_id;
  } else {
    const page = await rawFetch(client, KEY_LIST_PATH, {
      method: 'POST',
      query: { page_size: 1, include_revoked: true },
      body: {},
    }) as { results?: Array<{ project?: unknown; unique_organization_id?: unknown }> } | null;
    const row = page?.results?.[0];
    projectId = row?.project ?? row?.unique_organization_id;
  }
  if (typeof projectId !== 'string' || !projectId) {
    throw new Error('Could not tell which project this connection belongs to. Call project_list to see the active project.');
  }
  return projectId;
}

export function registerRetentionTool(server: McpServer, client: AuthenticatedClient | null): void {
  registerBackendTool(server, client, RETENTION_GET_TOOL_NAME, READ_ONLY_WORKSPACE_TOOL, async (c) => {
    const projectId = await currentProjectId(c);
    const project = (await rawFetch(c, projectPath(projectId), { method: 'GET' }) ?? {}) as Record<string, unknown>;
    return {
      project_id: projectId,
      ...Object.fromEntries(RETENTION_FIELDS.map((field) => [field, project[field] ?? null])),
    };
  }, {
    name: RETENTION_GET_TOOL_NAME,
    description: RETENTION_GET_DESCRIPTION,
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, required: [] },
  });
}
