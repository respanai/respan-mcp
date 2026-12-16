// lib/v2/overlay.ts
//
// Which API v2 operations the /mcp/v2 server exposes, and how. Nothing in the
// v2 spec becomes a tool on its own: every tool is listed here by its
// operationId, which is also its tool name. The flags follow the overlay the
// in-product agent uses for the same spec, so both surfaces agree on what only
// reads, what can be lost, and which answers may be large.
//
// Operations that answer with a secret (API key creation and rotation) are
// left out on purpose: a v2 answer never carries a secret otherwise.

export interface V2ToolSpec {
  operationId: string;
  /** Only a GET may be read-only; read-only tools are the whole /mcp/v2/readonly surface. */
  isReadOnly?: boolean;
  /**
   * Deletes, overwrites, deploys or cancels. DELETE, PATCH and PUT always
   * are; a POST action sets this when it does.
   */
  isDestructive?: boolean;
  /** The answer may be large (a whole trace): a bigger result budget. */
  isLargeResult?: boolean;
}

const read = (operationId: string, extra: Partial<V2ToolSpec> = {}): V2ToolSpec => (
  { operationId, isReadOnly: true, ...extra }
);
const write = (operationId: string, extra: Partial<V2ToolSpec> = {}): V2ToolSpec => (
  { operationId, ...extra }
);

export const V2_TOOL_OVERLAY: readonly V2ToolSpec[] = [
  // API keys (create and rotate answer with the key itself: not exposed)
  read('api_keys_list'), read('api_keys_retrieve'), write('api_keys_partial_update'), write('api_keys_destroy'),
  // Workspaces, their members and projects, and access requests (sign-in only;
  // plans and pass subscriptions are not exposed)
  read('workspaces_list'), read('workspaces_retrieve'), write('workspaces_partial_update'),
  read('workspaces_members_list'), read('workspaces_members_retrieve'), write('workspaces_members_partial_update'),
  write('workspaces_members_suspend', { isDestructive: true }), write('workspaces_members_unsuspend'),
  read('workspaces_projects_list'), read('access_requests_list'), read('access_requests_retrieve'),
  // Prompts and prompt versions
  read('prompts_list'), read('prompts_retrieve'), write('prompts_create'), write('prompts_partial_update'), write('prompts_destroy'),
  read('prompts_versions_list'), read('prompts_versions_retrieve'), write('prompts_versions_create'), write('prompts_versions_partial_update'),
  write('prompts_versions_destroy'), write('prompts_restore'), read('prompt_backups_retrieve'),
  write('prompts_commit'), write('prompts_deploy', { isDestructive: true }),
  // Datasets, their versions, rows and eval runs
  read('datasets_list'), read('datasets_retrieve'), write('datasets_create'),
  read('datasets_versions_list'), read('datasets_versions_retrieve'), read('datasets_rows_retrieve', { isLargeResult: true }),
  read('datasets_eval_runs_list'), read('datasets_eval_runs_retrieve'),
  // Behaviors and backfills. The drafting helpers (suggest, analyze, test,
  // score) save nothing, but they are POSTs that call a model.
  read('behaviors_list'), read('behaviors_retrieve'), write('behaviors_create'), write('behaviors_partial_update'), write('behaviors_destroy'),
  write('behaviors_suggest'), write('behaviors_analyze'), write('behaviors_test'), write('behaviors_score'),
  // Red-team campaigns. A launch spends a run of the plan's campaign allowance
  // and cannot be stopped, so a client confirms it like a destructive call.
  read('red_team_campaigns_list'), read('red_team_campaigns_retrieve', { isLargeResult: true }), read('red_team_campaigns_events_list'),
  read('red_team_sandbox_targets_list'), read('red_team_usage_retrieve'), write('red_team_campaigns_create', { isDestructive: true }),
  read('behavior_backfills_list'), read('behavior_backfills_retrieve'), write('behavior_backfills_create'),
  write('behavior_backfills_cancel', { isDestructive: true }),
  // Evaluators: behaviors and LLM, code and human graders in one API (kind
  // tells them apart). Run and score call a model and save nothing. Create and
  // edit are left out until the spec's request body carries a grader's fields:
  // today it lists only a behavior's, which the behavior tools already take.
  read('evaluators_list'), read('evaluators_retrieve'), write('evaluators_destroy'),
  read('evaluators_versions_list'), read('evaluators_versions_retrieve'), write('evaluators_commit'), write('evaluators_run'), write('evaluators_score'),
  // Provider keys (credentials are written in the dashboard; answers are masked)
  read('provider_keys_list'), read('provider_keys_retrieve'), write('provider_keys_test'),
  // Providers (the catalog's and the project's own) and routes. Provider edit
  // is left out: its body repeats the path's id, which no argument can carry twice.
  read('providers_list'), read('providers_retrieve'), write('providers_create'), write('providers_destroy'),
  read('routes_list'), read('routes_retrieve'), write('routes_create'), write('routes_partial_update'), write('routes_destroy'),
  // Models, model families and limit policies
  read('models_list'), read('models_retrieve'), read('model_families_list'),
  // Saved model setups and saved response formats
  read('llm_presets_list'), read('llm_presets_retrieve'), write('llm_presets_create'), write('llm_presets_partial_update'), write('llm_presets_destroy'),
  read('response_format_presets_list'), read('response_format_presets_retrieve'), write('response_format_presets_create'),
  write('response_format_presets_partial_update'), write('response_format_presets_destroy'),
  read('limit_policies_list'), read('limit_policies_retrieve'),
  write('limit_policies_create'),
  // Guardrails, guardrail and PII settings, and partner integrations (their
  // configs read back masked)
  read('guardrails_list'), read('guardrails_retrieve'), read('guardrail_settings_retrieve'), read('pii_settings_retrieve'),
  read('partner_integrations_list'), read('partner_integrations_retrieve'), write('partner_integrations_create'),
  write('partner_integrations_partial_update'), write('partner_integrations_destroy'),
  // Traces, sessions and topics
  read('traces_retrieve', { isLargeResult: true }), write('traces_partial_update'), write('traces_destroy'),
  // Saved views of traces and spans (sign-in only)
  read('saved_views_list'), read('saved_views_retrieve'), write('saved_views_create'), write('saved_views_partial_update'), write('saved_views_destroy'),
  read('sessions_retrieve', { isLargeResult: true }), write('sessions_partial_update'),
  read('spans_retrieve', { isLargeResult: true }),
  // Inbox items and annotation items
  read('inbox_items_list'), read('inbox_items_retrieve'), read('inbox_items_events_list'),
  read('annotation_items_list'), read('annotation_items_retrieve'), write('annotation_items_partial_update'), write('annotation_items_destroy'),
  write('annotation_items_complete'), write('annotation_items_reopen'),
  read('topics_list'), read('topics_retrieve'),
  // Tags and where they are assigned
  read('tags_list'), read('tags_retrieve'), write('tags_create'), write('tags_partial_update'), write('tags_destroy'),
  write('tags_assign'), write('tags_unassign'),
  // Errors and incidents
  read('error_groups_list'), read('error_groups_retrieve'), write('error_groups_resolve'), write('error_groups_ignore'), write('error_groups_reopen'),
  // Notification methods and webhooks (their secrets read back masked; webhook
  // create and rotate answer with the signing secret: not exposed)
  read('notification_methods_list'), read('notification_methods_retrieve'), write('notification_methods_create'),
  write('notification_methods_partial_update'), write('notification_methods_destroy'),
  read('webhooks_list'), read('webhooks_retrieve'), write('webhooks_partial_update'), write('webhooks_destroy'),
  read('incidents_list'), read('incidents_retrieve'), write('incidents_partial_update'), write('incidents_acknowledge'), write('incidents_unacknowledge'),
  // Export jobs and their files
  read('export_jobs_list'), read('export_jobs_retrieve'), read('export_jobs_files_list'), write('export_jobs_create'),
  write('export_jobs_partial_update'), write('export_jobs_destroy'), write('export_jobs_cancel', { isDestructive: true }),
  write('export_jobs_pause'), write('export_jobs_resume'),
  // TODO(RQL): POST /v2/queries (read-only in effect, but a POST: it needs an
  // explicit read-only exception here) and GET /v2/queries/schema join this
  // list once they are in the v2 spec, named by their operationIds.
];
