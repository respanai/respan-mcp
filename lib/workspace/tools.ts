// lib/workspace/tools.ts
//
// Workspace tools the backend catalog lacks: the role catalog, a member's
// role change, and the Domains page (claim and verify a domain, the role an
// approved domain joiner gets). workspace_update also takes domain_join_role,
// so the Data security and Domains pages are covered by one update tool.
// Every route here, and every workspace route in backend-routes.ts, names who
// may call it in `requires`: its description says so and a refusal repeats it.

import type { BackendRoute } from '../shared/backend-route.js';
import { BACKEND_TOOLS, type BackendToolContract } from '../shared/backend-tool.js';
import type { JsonSchema } from '../generated/schema-to-zod.js';

/** Who may call each workspace tool. Workspace endpoints take a sign-in only. */
export const WORKSPACE_ROLE = {
  signIn: 'an OAuth sign-in (API keys are refused)',
  member: 'an OAuth sign-in by a member of the workspace (API keys are refused)',
  admin: 'an OAuth sign-in by a workspace admin or owner (API keys are refused)',
  billing: 'an OAuth sign-in by a workspace admin, owner or Billing member (API keys are refused)',
  joinReview: 'a project admin or owner (with project) or a workspace admin (with workspace, OAuth sign-in)',
  projectMember: 'any member of the current project',
  projectAdmin: 'a project admin or owner; binding the verified domain to the workspace also needs a workspace admin (OAuth sign-in)',
} as const;

const WORKSPACE_ARG = {
  type: 'string',
  description: 'Workspace UUID (unique_company_organization_id, from workspace_list)',
} as const;

const WORKSPACE_ROLE_LIST_DESCRIPTION = `List the roles a member can hold: the role picker on Workspace > Members. Use it before workspace_member_invite, workspace_member_update or workspace_project_access_grant to pick a valid role.

RETURNS per role: role (the value the other tools take), label, description, scopes (workspace and/or project: where the role can be held), is_assignable (false for owner, which is transferred, never assigned) and area_access (each product area with manage, view, per_project or no_access).`;

const WORKSPACE_MEMBER_UPDATE_DESCRIPTION = `Change one member's workspace role. Take workspace_member_id (id) from workspace_member_list and the role from workspace_role_list (a role whose scopes include workspace). Project roles are changed with workspace_project_access_update instead.

Refused: a member at or above your own level, the owner, demoting the last workspace admin, and on a free plan any role other than admin or guest.

RETURNS the member: id, email, role.`;

const WORKSPACE_DOMAIN_LIST_DESCRIPTION = `List the current project's claimed email domains and their verification status: the Domains page. A verified domain lets people with that email ask to join the workspace; workspace_get shows the domain bound to the workspace and domain_join_role.

RETURNS per domain: id (what workspace_domain_verify takes), domain, status (pending, verified, failed or expired), txt_record (the DNS TXT value to publish on the domain's apex), created_at, expires_at, verified_at, last_checked_at.`;

const WORKSPACE_DOMAIN_CREATE_DESCRIPTION = `Claim an email domain for the current project, the first step of the Domains page. Claim only a domain the customer owns, never a public mail domain such as gmail.com.

The answer's txt_record is the DNS TXT value the customer publishes on the domain's apex (@); then call workspace_domain_verify.

RETURNS the claim: id, domain, status (pending), txt_record, expires_at.`;

const WORKSPACE_DOMAIN_VERIFY_DESCRIPTION = `Look up a claimed domain's DNS TXT record now, after the customer published txt_record. A match verifies the domain and, for a workspace admin, binds it to the workspace. Returns 200 with the claim's new \`status\` and a \`message\` whether the check passed or failed.

RETURNS the claim with its new status and a message.`;

const WORKSPACE_UPDATE_DESCRIPTION = `Change a workspace's settings: General (name), Data security (logs_retention_period_in_days, is_mfa_required) and Domains (domain_join_role). Send only the fields to change.

A shorter retention window deletes older logs for good. So any call with logs_retention_period_in_days needs user_confirmation: ask the user to type the new value (the number of days, or null), and pass it; the server refuses a mismatch and changes nothing. Turning on is_mfa_required is refused unless the caller has MFA set up, so they cannot lock themselves out. Plans and payment are never changed through this server.

RETURNS the workspace.`;

/** A catalog contract with its own description, `extra` arguments added or replaced. */
export function catalogContract(source: string, description: string, extra: Record<string, JsonSchema> = {}): BackendToolContract {
  const contract = BACKEND_TOOLS.get(source);
  if (!contract) throw new Error(`catalogContract: '${source}' is not in lib/generated/backend-tools.json`);
  return {
    ...contract,
    description,
    inputSchema: { ...contract.inputSchema, properties: { ...contract.inputSchema.properties, ...extra } },
  };
}

const MEMBER_PATH = '/v2/workspaces/{workspace}/members/{workspace_member_id}';
const VERIFICATIONS_PATH = '/v2/domain-verifications';

export const WORKSPACE_ROUTES: Readonly<Record<string, BackendRoute>> = {
  workspace_role_list: {
    requests: [{ method: 'GET', path: '/api/workspaces/roles/' }],
    requires: WORKSPACE_ROLE.signIn,
    contract: {
      name: 'workspace_role_list',
      description: WORKSPACE_ROLE_LIST_DESCRIPTION,
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
  },
  workspace_member_update: {
    requests: [{ method: 'PATCH', path: MEMBER_PATH, body: ['role'] }],
    destructive: true,
    requires: WORKSPACE_ROLE.admin,
    contract: {
      name: 'workspace_member_update',
      description: WORKSPACE_MEMBER_UPDATE_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          workspace: WORKSPACE_ARG,
          workspace_member_id: { type: 'string', description: 'Workspace member id (id from workspace_member_list).' },
          role: { type: 'string', description: 'New workspace role (role from workspace_role_list), e.g. admin, member, developer, billing or guest.' },
        },
        required: ['workspace', 'workspace_member_id', 'role'],
      },
    },
  },
  workspace_domain_list: {
    requests: [{ method: 'GET', path: VERIFICATIONS_PATH, query: ['page', 'page_size'] }],
    renames: { page_size: 'limit' },
    requires: WORKSPACE_ROLE.projectMember,
    contract: {
      name: 'workspace_domain_list',
      description: WORKSPACE_DOMAIN_LIST_DESCRIPTION,
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          page: { type: 'integer', description: 'Page number, 1-based.' },
          page_size: { type: 'integer', description: 'Rows per page.' },
        },
        required: [],
      },
    },
  },
  workspace_domain_create: {
    requests: [{ method: 'POST', path: VERIFICATIONS_PATH, body: ['domain'] }],
    requires: WORKSPACE_ROLE.projectAdmin,
    contract: {
      name: 'workspace_domain_create',
      description: WORKSPACE_DOMAIN_CREATE_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: { domain: { type: 'string', description: 'The email domain to claim, e.g. acme.com.' } },
        required: ['domain'],
      },
    },
  },
  workspace_domain_verify: {
    requests: [{ method: 'POST', path: `${VERIFICATIONS_PATH}/{domain_id}:verify`, body: [] }],
    // A DNS miss is a 400 carrying the claim and a message; the arguments were right.
    nextSteps: { 400: 'The TXT record was not found yet. Ask the user to publish txt_record on the domain (DNS can take a while), then call workspace_domain_verify again with the same domain_id.' },
    requires: WORKSPACE_ROLE.projectAdmin,
    contract: {
      name: 'workspace_domain_verify',
      description: WORKSPACE_DOMAIN_VERIFY_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: { domain_id: { type: 'string', description: 'The claim id (id from workspace_domain_list).' } },
        required: ['domain_id'],
      },
    },
  },
  workspace_update: {
    requests: [{ method: 'PATCH', path: '/api/workspaces/{workspace}/', body: ['name', 'logs_retention_period_in_days', 'is_mfa_required', 'domain_join_role'] }],
    destructive: true,
    requires: WORKSPACE_ROLE.admin,
    // Shortening retention deletes logs, so a retention change is typed back by the user.
    confirm: 'logs_retention_period_in_days',
    isConfirmingOnlyWhenGiven: true,
    contract: catalogContract('workspace_update', WORKSPACE_UPDATE_DESCRIPTION, {
      domain_join_role: { type: 'string', enum: ['member', 'guest'], description: 'The role a person approved through the verified domain joins as: member or guest.' },
      user_confirmation: { type: 'string', description: 'Needed with logs_retention_period_in_days: the new value as the user typed it (days, or null).' },
    }),
  },
};
