// lib/shared/tool-aliases.ts
//
// Tools carry the backend's names. Old names in tools/call, tool_run and
// Respan-Enabled-Tools are translated at the transport boundary, and so are
// old argument names (ARGUMENT_ALIASES).

/** Old tool name → current tool name. */
export const TOOL_ALIASES: Readonly<Record<string, string>> = {
  // Names before the backend's naming grammar (product names of #37).
  // Project terms: a project was an organization.
  org_list: "project_list",
  org_switch: "project_switch",
  org_get: "project_get",
  org_member_list: "project_member_list",
  workspace_switch: "project_switch",
  workspace_current: "project_get",
  metrics_summary: "metric_summary",
  metrics_timeseries: "metric_chart_get",
  error_timeseries: "metric_chart_get",
  metrics_grouped: "model_usage_list",
  user_usage_list: "end_user_usage_list",
  behavior_records: "behavior_span_list",
  behavior_settings_get: "project_get",
  guardrail_summary: "behavior_guardrail_summary",
  guardrail_timeseries: "behavior_guardrail_timeseries",
  guardrail_grouped: "behavior_guardrail_grouped",
  guardrail_list: "behavior_guardrail_settings_get",
  // The backend's project-settings copies of the guardrail tools: same endpoints.
  guardrail_settings_get: "behavior_guardrail_settings_get",
  guardrail_settings_update: "behavior_guardrail_settings_update",
  guardrail_type_list: "behavior_guardrail_type_list",
  log_filter_schema: "span_filter_schema_get",
  monitor_alert_list: "monitor_run_history",
  monitor_alert_timeseries: "monitor_run_timeseries",
  notification_destination_list: "notification_method_list",
  notification_destination_get: "notification_method_get",
  prompt_draft_init: "prompt_draft_create",
  prompt_draft_update: "prompt_version_update",
  // Product terms: a thread is a session, a log is a span.
  thread_list: "session_list",
  thread_get: "session_get",
  thread_summary: "session_summary",
  log_list: "span_list",
  log_get: "span_get",
  log_summary: "span_summary",
  log_count: "span_count",
  log_score_list: "span_score_list",
  log_filter_schema_get: "span_filter_schema_get",
  // Project settings: one tool per action (same endpoints).
  limit_policy_config_get: "limit_policy_get",
  limit_policy_config_create: "limit_policy_create",
  limit_policy_config_update: "limit_policy_update",
  limit_policy_config_delete: "limit_policy_delete",
  webhook_list: "webhook_config_list",
  export_list: "export_job_list",
  // A simulation dataset is a scenario set.
  simulation_dataset_list: "simulation_scenario_set_list",
  simulation_dataset_get: "simulation_scenario_set_get",
  simulation_dataset_create: "simulation_scenario_set_create",
  simulation_dataset_delete: "simulation_scenario_set_delete",
  // A simulation run's per-scenario report and conversations are the rows of
  // its dataset version: dataset_log_list with the run id as dataset_id.
  simulation_report_get: "dataset_log_list",
  simulation_event_list: "dataset_log_list",
  // The backend catalog's name for the red-team launch.
  redteam_sandbox_run: "redteam_campaign_create",
  // Older names.
  list_logs: "span_list",
  get_log_detail: "span_get",
  list_traces: "trace_list",
  get_trace_tree: "trace_get",
  list_prompts: "prompt_list",
  get_prompt_detail: "prompt_get",
  create_prompt: "prompt_create",
  update_prompt: "prompt_update",
  list_prompt_versions: "prompt_version_list",
  get_prompt_version_detail: "prompt_version_get",
  create_prompt_version: "prompt_draft_create",
  update_prompt_version: "prompt_version_update",
  deploy_prompt_version: "prompt_deploy",
  create_monitor_workflow: "monitor_create",
  list_organizations: "project_list",
  switch_organization: "project_switch",
  search_docs: "docs_search",
  pulse_behaviors_summary: "behavior_summary",
  behavior_spans_list: "behavior_span_list",
  pulse_error_groups_list: "error_group_list",
  pulse_error_group_get: "error_group_get",
  pulse_incidents_list: "incident_list",
  // The dashboard tools before the backend's naming grammar (respan-backend #9646).
  dashboard_llm_metrics_summary: "metric_summary",
  dashboard_llm_metrics_over_time: "metric_timeseries",
  dashboard_metric_chart: "metric_chart_get",
  dashboard_quantiles_summary: "metric_quantile_summary",
  dashboard_quantiles_over_time: "metric_quantile_timeseries",
  dashboard_top_models: "model_usage_list",
  dashboard_top_providers: "provider_usage_list",
  dashboard_top_prompts: "prompt_usage_list",
  dashboard_top_deployments: "deployment_usage_list",
  api_key_rank_by_usage: "api_key_usage_list",
  end_user_rank_by_usage: "end_user_usage_list",
  dashboard_active_users: "end_user_active_summary",
  dashboard_total_users: "end_user_count",
  dashboard_storage_volume_summary: "storage_volume_summary",
  dashboard_storage_volume_over_time: "storage_volume_timeseries",
  dashboard_eval_results_summary: "eval_result_summary",
  dashboard_eval_results_over_time: "eval_result_timeseries",
  monitor_runs_time_series: "monitor_run_timeseries",
  prompt_versions_list: "prompt_version_list",
};

/**
 * Old argument names, per tool → the public name that replaced them. One
 * name per id: `span_id` (one LLM call or step), `trace_id`, `session_identifier`;
 * booleans take `is_` (`is_including_behavior_polarity_counts`).
 * Deprecated: kept so saved prompts keep working, and logged when used.
 */
export const ARGUMENT_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  span_get: { unique_id: "span_id" },
  span_summary: { behavior_polarity_counts: "is_including_behavior_polarity_counts" },
  span_score_list: { log_id: "span_id" },
  score_create: { log_id: "span_id" },
  session_get: { session_id: "session_identifier", thread_identifier: "session_identifier", thread_id: "session_identifier" },
  webhook_config_list: { is_active: "active" },
  // simulation_report_get and simulation_event_list took the run id.
  dataset_log_list: { run_id: "dataset_id" },
};

const SCENARIO_SET_TARGET = "generation_config.target_dataset_id from simulation_scenario_set_get";

/**
 * Tools no longer served whose callers need other arguments, so no alias
 * fits: a call gets this message as a tool error instead of "unknown tool".
 */
export const RETIRED_TOOLS: Readonly<Record<string, string>> = {
  simulation_run_get: `simulation_run_get was replaced by dataset_version_get: pass the scenario set's scenarios dataset (${SCENARIO_SET_TARGET}) as dataset_id and the run id as version_id.`,
  simulation_run_history: `simulation_run_history was replaced by dataset_version_list: pass the scenario set's scenarios dataset (${SCENARIO_SET_TARGET}) as dataset_id, not the set id.`,
  simulation_scenario_get: "simulation_scenario_get was replaced by simulation_scenario_set_get: its scenarios list each scenario's id, title, source and spec.",
};

/** Old-shape arguments of a current tool: the tool, and what it lacks. */
const OLD_SCENARIO_CALL = (tool: string, rest: string) =>
  `${tool} now takes scenario_dataset_id (${SCENARIO_SET_TARGET}) and scenario_id${rest}. Nothing was changed.`;

/**
 * A tool error for a call to a current tool with the arguments it took
 * before, when they cannot be mapped. Undefined otherwise.
 */
export function oldArgumentsMessage(tool: string, args: unknown): string | undefined {
  const given = args && typeof args === "object" ? args as Record<string, unknown> : {};
  // Before #77 these took a /simulation/scenarios/ id alone, which cannot be
  // traced back to its scenarios dataset.
  if (given.scenario_dataset_id !== undefined) return undefined;
  if (tool === "simulation_scenario_update") {
    return OLD_SCENARIO_CALL(tool, ", with the whole spec (title is spec.title). is_enabled and order no longer exist: remove a scenario with simulation_scenario_delete");
  }
  if (tool === "simulation_scenario_delete") return OLD_SCENARIO_CALL(tool, ", with user_confirmation (the scenario id the user typed)");
  return undefined;
}

/** The deprecated argument names `args` uses for `tool` (a current name). */
export function deprecatedArguments(tool: string, args: unknown): string[] {
  const aliases = ARGUMENT_ALIASES[tool];
  if (!aliases || !args || typeof args !== "object") return [];
  return Object.keys(aliases).filter((old) => old in (args as Record<string, unknown>));
}

/**
 * Moves each deprecated argument of `args` to its public name, unless the
 * caller also sent the public name, which wins. Returns the old names moved.
 */
export function rewriteArguments(tool: string, args: Record<string, unknown>): string[] {
  const moved = deprecatedArguments(tool, args);
  for (const old of moved) {
    const current = ARGUMENT_ALIASES[tool][old];
    if (args[current] === undefined) args[current] = args[old];
    delete args[old];
  }
  return moved;
}

/** The current name for `name`, which may be an old one. */
export function resolveToolName(name: string): string {
  return TOOL_ALIASES[name] ?? name;
}

/**
 * Rewrites old tool and argument names in a JSON-RPC request body (one message
 * or a batch) so `tools/call` reaches the renamed tool with its current
 * arguments. Returns the old tool names it rewrote.
 */
export function rewriteToolCallNames(body: unknown): string[] {
  const rewritten: string[] = [];
  const messages = Array.isArray(body) ? body : [body];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    if (method !== "tools/call" || !params || typeof params.name !== "string") continue;
    const current = resolveToolName(params.name);
    if (current !== params.name) {
      rewritten.push(params.name);
      params.name = current;
    }
    const args = (params as { arguments?: unknown }).arguments;
    if (args && typeof args === "object") rewriteArguments(current, args as Record<string, unknown>);
  }
  return rewritten;
}
