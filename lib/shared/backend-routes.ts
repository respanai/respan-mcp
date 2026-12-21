// lib/shared/backend-routes.ts
//
// The request each backend executor of the same name sends
// (utils/mcp/tools/*_tools.py in respan-backend), as data for
// registerRoutedTools. Fixed values the executor derives from the tool name
// are `const:` entries.

import type { BackendRoute } from './backend-route.js';
import { BACKEND_TOOLS } from './backend-tool.js';
import { WORKSPACE_ROLE, catalogContract } from '../workspace/tools.js';

// Resolved by the log list and summary views before ClickHouse; the project
// comes from the credential.
const BREAKDOWN_UNSUPPORTED_FILTERS = ['behaviors', 'topics', 'fault_domain', 'messages_smart', 'organization_id', 'unique_organization_id'];
// A JWT caller's model rows also carry the dashboard's price columns; `pricing` is the price.
const MODEL_PRICE_COLUMNS = ['input_cost', 'output_cost', 'input_price_unit', 'output_price_unit', 'cache_hit_input_cost', 'cache_creation_input_cost', 'image_output_cost', 'image_input_cost', 'audio_input_cost', 'audio_output_cost', 'cost_tiers', 'service_tier_prices', 'time_cost_schedule'];

// Destructive and credit-spending tools need user_confirmation typed by the
// user (`confirm`): these descriptions say so up front, where the catalog's
// text does not or names another value. Credit-spending runs are also
// `destructive`, so clients that auto-approve non-destructive writes still ask.
const CONFIRM_REFUSAL = 'the server refuses a mismatch and changes nothing';
const WORKFLOW_DELETE_DESCRIPTION = (kind: string, article: string, page: string) => `DESTRUCTIVE: delete ${article} ${kind} and ALL its versions for good. Any automations referencing it are invalidated. Ask the user to type the ${kind}'s exact name to confirm, and pass it as user_confirmation; the server reads the ${kind} first, and ${CONFIRM_REFUSAL}.

This is the data on the ${page} page. To stop it firing but keep it, use ${kind}_undeploy.`;
const WORKFLOW_UNDEPLOY_DESCRIPTION = (kind: string, article: string) => `DESTRUCTIVE: undeploy ${article} ${kind}: sets is_enabled false on EVERY version of the family, so it stops firing. Ask the user to type the ${kind}_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

The exact inverse of ${kind}_deploy: call it again to re-enable. It is the only way to stop ${article} ${kind} short of deleting it: ${kind}_update ignores is_enabled. Takes the FAMILY ${kind}_id (from ${kind}_list or ${kind}_get), not a version. Already-undeployed families succeed unchanged; 404 means no such family. Nothing is deleted: versions, tasks and run history all survive. RETURNS an empty success (204).`;
const AB_TEST_STOP_DESCRIPTION = `DESTRUCTIVE: end an A/B test for good (stop reason \`stopped\`); it can't be restarted. Ask the user to type the ab_test_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

No new sessions are taken and a split test sends every user back to the primary. Sessions already replaying finish and may still bill. Its results stay readable with ab_test_summary.`;
const AB_TEST_CREATE_DESCRIPTION = `COSTS CREDITS: start a session A/B test on live traffic. It starts at once and spends money until it stops at live_sampling.budget_usd or expires_at: in shadow mode every sampled session is replayed on the variant and billed to the project, users unaffected; in split mode real users in the sampled share get the variant's answers, billed as usual. Tell the user the budget_usd, expires_at and sampling_rate, then ask them to type the dataset_id (or, without one, the test's name) to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

Left without dataset_id, the test makes its own sessions dataset to collect the sampled sessions (then name is required). Only requests that send a session id take part. Returns the test; its id is the ab_test_id of the other ab_test_* tools.`;
const AB_TEST_UPDATE_DESCRIPTION = `COSTS CREDITS: change a running test, one of two ways per call. status \`running\` resumes a paused test, so it takes sessions again, their variant calls billed to the project, and \`paused\` stops taking new ones (calls and replays already under way finish and bill). live_sampling extends it: a higher budget_usd lets the variant spend more, a later expires_at keeps it spending longer. Tell the user what the change lets the test spend, then ask them to type the ab_test_id to confirm (pausing too), and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

Its rate, mode and variants never change (400): stop it and start a new test. Returns the test. To end it for good use ab_test_stop.`;
const CACHE_DELETE_DESCRIPTION = `DESTRUCTIVE: permanently delete one cached response, only after the user asked to delete it. Pass cache_id or cache_key, and ask the user to type that same id or key to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}. Never infer a deletion from an editing request.`;
const CACHE_BULK_DELETE_DESCRIPTION = `DESTRUCTIVE: permanently delete selected caches (ids, JWT only, or cache_keys) or, with all=true, clear the project's entire cache. Pass exactly one of them. Ask the user to type 'delete_selected' for the exact selection, or 'clear_all' for all=true, and pass it as user_confirmation; ${CONFIRM_REFUSAL}. Never broaden a selected deletion into all=true.

Counts can be partial when missing or foreign rows are skipped: never claim every selected row was deleted unless the counts reconcile. Clear-all reads back the current total_count; new writes meanwhile can leave rows.`;
const LOG_LIST_DESCRIPTION = `${BACKEND_TOOLS.get('log_list')?.description ?? ''} To open an error group's logs, filter by its fingerprint: {"error_fingerprint": {"operator": "", "value": "<fingerprint from error_group_list>"}}.`;
const CUSTOM_BEHAVIOR_DELETE_DESCRIPTION = `DESTRUCTIVE: delete a custom behavior for good. Ask the user to type the behavior_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.`;
const DATASET_EVAL_RUN_DESCRIPTION = `COSTS CREDITS: score a dataset's existing outputs with behaviors and/or evaluators; no new outputs are generated. Every scored row is one scorer call per behavior or evaluator selected, and an LLM evaluator's calls are billed to the project like any LLM call. Tell the user how many rows (all of the dataset's, or unique_ids) and scorers that is, then ask them to type the dataset_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

Returns accepted tracker states; dataset_eval_run_history shows progress.`;
const DATASET_LOG_BULK_DELETE_DESCRIPTION = `DESTRUCTIVE: remove the listed rows (unique_ids, up to 1,000) from a dataset. Ask the user to type the dataset_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

Rows outside the list and the dataset itself stay. The removal runs in the background: accepted is not finished.`;
const DATASET_VERSION_CANCEL_DESCRIPTION = `DESTRUCTIVE: stop a version's run in progress; it can't be resumed. Ask the user to type the dataset_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

Queued rows are dropped and finished rows are kept; a row already calling its model still finishes and may bill. On a sessions version (an A/B test) it stops sampling for good, as ab_test_stop does.`;
const DATASET_VERSION_CREATE_DESCRIPTION = `COSTS CREDITS: run a prompt or model config over a trace dataset's rows as its next version. Every replayed row (sample_size rows, else all of them) is a call of the workflow's model, billed to the project like any LLM call. Call dataset_version_estimate first and tell the user the estimate, then ask them to type the dataset_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

Replays the rows with no tools and doesn't call the customer's endpoint. Accepted is not finished: read dataset_version_list for the run state.`;
const EVALUATOR_RUN_NOW_DESCRIPTION = `COSTS CREDITS: run an evaluator now, on a payload you supply. Its tasks run for real: evals score, notifications send, webhooks fire, and every LLM task is a model call billed to the project like any LLM call. Tell the user what it will run (evaluator_get shows its tasks), then ask them to type the evaluator_id, exactly as you will pass it, to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

evaluator_id is the FAMILY evaluator_id; append ':<version>' (an integer version number) to run that version. Without one the deployed version runs, falling back to the latest draft; a manual run does not need the evaluator deployed. RETURNS on sync completion {status: 'completed', results}. A run with async steps (wait or human tasks) returns {status: 'paused', workflow_run_id, paused_at_step}: keep that workflow_run_id, a paused run is resumed or cancelled from the UI.`;
const INBOX_RULE_DELETE_DESCRIPTION = `DESTRUCTIVE: delete an Inbox rule. Ask the user to type the rule_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.

What it already did to Inbox items stays, and their timelines still name it. To pause it instead, use inbox_rule_update with is_enabled false.`;
const NOTIFICATION_METHOD_DELETE_DESCRIPTION = `DESTRUCTIVE: delete a notification method. Automations referencing it are invalidated. Ask the user to type the notification_method_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.`;
const ROUTE_DELETE_DESCRIPTION = `DESTRUCTIVE: delete a project's route. Ask the user to type the route's exact name to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.`;
const SCHEMA_DELETE_DESCRIPTION = `DESTRUCTIVE: permanently delete a saved Schema. Prompts that already loaded it keep their own copy. Ask the user to type the schema_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.`;
const TAG_ASSIGNMENT_DELETE_DESCRIPTION = `Detach one tag from one feature object; the tag itself stays (tag_delete deletes it). Ask the user to type the tag_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}. A missing attachment returns 404.`;
const EXPORT_JOB_ID_ARG = { type: 'string', description: 'Export job id (id from export_job_list or export_job_id from export_job_create).' } as const;
const EXPORT_JOB_DELETE_DESCRIPTION = `Permanently remove an export job selected by exact ID. Requires explicit deletion intent and matching user_confirmation ID.`;
const JOIN_REQUEST_ID_ARG = { type: 'string', description: 'Access request id (id from join_request_list).' } as const;
const WORKSPACE_ARG = { type: 'string', description: 'Workspace UUID (unique_company_organization_id, from workspace_list).' } as const;
const WORKSPACE_MEMBER_ID_ARG = { type: 'string', description: 'Workspace member id (id from workspace_member_list).' } as const;
const PROJECT_ID_ARG = { type: 'string', description: 'Project id (projects[].project_id from workspace_member_list).' } as const;
const WORKSPACE_MEMBER_LIST_DESCRIPTION = `List a workspace's members and the projects each can access. \`search\` filters by email or name. Each member's \`id\` is what workspace_member_update, workspace_member_remove, workspace_project_access_update and workspace_project_access_revoke take; each entry in \`projects[]\` carries the \`project_id\` for project-access updates and revocations.`;
const WORKSPACE_MEMBER_REMOVE_DESCRIPTION = `Remove a member from the workspace: their workspace role, every project role they hold in it and their pending invitations. DANGEROUS: the member loses every project of the workspace. Ask the user to confirm the exact workspace_member_id before removing.`;
const WORKSPACE_PROJECT_ACCESS_UPDATE_DESCRIPTION = `Change an existing member's role in one project of the workspace. Take workspace_member_id (id) and project_id (projects[].project_id) from workspace_member_list, and role from workspace_role_list.`;
const WORKSPACE_PROJECT_ACCESS_REVOKE_DESCRIPTION = `Revoke an existing member's access to one project of the workspace. Ask the user to type the project_id to confirm, and pass it as user_confirmation; ${CONFIRM_REFUSAL}.`;

// Evaluator definitions (graders and custom behaviors) are one API: GET,
// POST, PATCH and DELETE /v2/evaluators, with `kind` telling a behavior from
// an LLM, code or human evaluator (a grader). A list page is
// {data, page, page_count, total}; errors are application/problem+json
// whose `detail` says what was wrong.
const EVALUATORS_PATH = '/v2/evaluators';
const EVALUATOR_PATH = `${EVALUATORS_PATH}/{grader_id}`;
const BEHAVIOR_PATH = `${EVALUATORS_PATH}/{behavior_id}`;
const BEHAVIOR_KIND = 'const:kind=behavior';
const GRADER_KINDS = 'const:kind=llm,code,human';
const GRADER_RENAMES = { type: 'kind', starred: 'is_starred', page_size: 'limit' };
/** A concurrent edit between the read and the write; the fields themselves were fine. */
const GRADER_EDIT_CONFLICT = 'Someone changed this grader between the read and this edit, so nothing was changed. Read it again with grader_get and call again.';
const GRADER_LIST_DESCRIPTION = `List the project's graders: its LLM, code and human evaluators (kind llm, code or human), each as its current draft. A grader's \`id\` is the same across versions; \`version\` is the draft's number, and \`evaluator_slug\`, \`score_value_type\`, \`llm_config\` and \`code_config\` are its saved config. Page with page and page_size; the answer is {data, page, page_count, total}. Pass id (a list) to read only those graders. To list the user-visible evaluators themselves, use evaluator_list, NOT this tool.`;
const GRADER_GET_DESCRIPTION = `Get a grader by id: its current draft with the full saved config (llm_config, code_config, score_config, passing_conditions). \`version\` is the draft's number and \`is_committed\` is false; committed versions are read with grader_version_list. Graders only: an evaluator id fails here (use evaluator_get for evaluators).`;
const GRADER_RUN_DESCRIPTION = `Test-run a grader with sample inputs. Returns the score (numerical_value, boolean_value, string_value or categorical_value), explanation, is_passed and cost; as in v1 the result is saved and shown as an evaluator row in the logs. Always run before committing to verify the grader works correctly. A bare grader_id runs the DRAFT (the uncommitted edits); pass version to run a committed version instead. inputs must include "input" and "output" with realistic sample data; optional "expected_output", "metrics" and "metadata". Structured output is supported; the server supplies the completion text for code graders.`;
const GRADER_COMMIT_DESCRIPTION = `Commit the grader's current draft as an immutable version and open the next draft. The answer is the grader as grader_get reads it afterwards: its \`version\` is the NEW draft's number, so the version just committed is one less. IMPORTANT: only commit AFTER a successful grader_run of the draft. Pass '<grader_id>:<committed version>' into evaluator_create steps[].grader_id; never pin the editable draft.`;
const GRADER_VERSION_LIST_DESCRIPTION = `List a grader's versions, newest first, each with its full saved config and version_description. \`is_committed\` true is a frozen version; false is the editable draft. Page with page and page_size; the answer is {data, page, page_count, total}.`;

export const BACKEND_ROUTES: Readonly<Record<string, BackendRoute>> = {
  // Without dataset_id, the dataset create makes the test's own sessions dataset.
  ab_test_create: { requests: [
    { method: 'POST', path: '/api/datasets/{dataset_id}/versions/', body: ['name', 'workflow', 'behavior_settings', 'live_sampling'], when: 'dataset_id' },
    { method: 'POST', path: '/api/datasets/', body: ['name', 'workflow', 'behavior_settings', 'live_sampling'] },
  ], destructive: true, confirm: 'dataset_id|name', contract: catalogContract('ab_test_create', AB_TEST_CREATE_DESCRIPTION) },
  ab_test_get: { requests: [{ method: 'GET', path: '/api/datasets/{ab_test_id}/versions/{ab_test_id}/' }] },
  ab_test_list: { requests: [{ method: 'POST', path: '/api/datasets/list/', query: ['const:is_ab_test=true', 'page', 'page_size'], body: ['filters'] }] },
  // Ends the test for good; a split test's users all go back to the primary.
  ab_test_stop: { requests: [{ method: 'PATCH', path: '/api/datasets/{ab_test_id}/run/', body: ['const:status=stopped'] }], destructive: true, confirm: 'ab_test_id', contract: catalogContract('ab_test_stop', AB_TEST_STOP_DESCRIPTION) },
  // status (pause, resume) or live_sampling (a later end, a higher budget): one per call.
  ab_test_update: { requests: [{ method: 'PATCH', path: '/api/datasets/{ab_test_id}/run/', body: ['status'], when: 'status' }, { method: 'PATCH', path: '/api/datasets/{ab_test_id}/', body: ['live_sampling'], when: 'live_sampling' }], oneWhen: true, destructive: true, confirm: 'ab_test_id', contract: catalogContract('ab_test_update', AB_TEST_UPDATE_DESCRIPTION) },
  annotation_item_get: { requests: [{ method: 'GET', path: '/api/annotation-items/{item_id}/' }] },
  annotation_item_list: { requests: [{ method: 'POST', path: '/api/annotation-items/list/', query: ['page', 'page_size', 'sort_by'], body: ['filters'] }] },
  annotation_item_update: { requests: [{ method: 'PATCH', path: '/api/annotation-items/{item_id}/', body: ['status', 'completed_at', 'assignee_id'] }] },
  annotation_queue_list: { requests: [{ method: 'POST', path: '/api/annotation-items/queue/', query: ['page', 'page_size', 'sort_by'], body: ['filters'] }] },
  annotation_queue_summary: { requests: [{ method: 'GET', path: '/api/annotation-items/queue/summary/' }] },
  // Confirmed by the key's name; never the key this connection uses.
  api_key_customer_revoke: { requests: [{ method: 'DELETE', path: '/api/keys/{key_id}/' }], destructive: true, confirm: 'record:name', isRefusingOwnKey: true },
  api_key_get: { requests: [{ method: 'GET', path: '/api/keys/{key_id}/' }] },
  api_key_list: { requests: [{ method: 'POST', path: '/api/keys/list/', query: ['page', 'page_size', 'sort_by', 'include_revoked', 'group_by'], body: ['filters'] }] },
  api_key_metadata_update: { requests: [{ method: 'PATCH', path: '/api/keys/{key_id}/', body: ['name', 'expiry_date', 'rate_limit', 'spending_limit', 'tpm_rate_limit', 'max_usage'] }] },
  api_key_usage_list: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/breakdown/', query: ['const:breakdown_by=organization_key_id', 'start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'credential_type', 'include_all_metrics', 'sort_by', 'limit', 'is_workspace_level', 'workspace'], body: ['filters'] }], unsupportedFilters: BREAKDOWN_UNSUPPORTED_FILTERS },
  automation_commit: { requests: [{ method: 'POST', path: '/api/workflows/{automation_id}/commits/', body: ['version_description'] }] },
  automation_create: { requests: [{ method: 'POST', path: '/api/workflows/', body: ['name', 'tasks', 'description', 'trigger_event_type', 'schedule_cron', 'is_starred', 'polarity', 'const:type=automations'] }] },
  automation_delete: { requests: [{ method: 'DELETE', path: '/api/workflows/{automation_id}/' }], destructive: true, confirm: 'record:name', contract: catalogContract('automation_delete', WORKFLOW_DELETE_DESCRIPTION('automation', 'an', 'Automations')) },
  automation_deploy: { requests: [{ method: 'POST', path: '/api/workflows/{automation_id}/deployments/', body: ['version'] }], destructive: true },
  automation_eval_run_history: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{automation_id}/eval-runs', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'limit', 'offset', 'const:scope=automation'] }] },
  automation_eval_score_summary: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{automation_id}/eval-scores', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'const:scope=automation'] }] },
  automation_eval_score_timeseries: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{automation_id}/eval-scores/time-series', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'version_id', 'const:scope=automation'] }] },
  automation_get: { requests: [{ method: 'GET', path: '/api/workflows/{automation_id}/', query: ['is_including_secrets', 'is_exporting'] }] },
  automation_list: { requests: [{ method: 'POST', path: '/api/workflows/list/', query: ['page', 'page_size', 'sort_by', 'group_by', 'is_including_public_workflows', 'name', 'const:type=automations'], body: ['filters'] }] },
  automation_run_history: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{automation_id}/runs/list', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'limit', 'offset'] }] },
  automation_run_timeseries: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{automation_id}/runs/summary', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'version_id'] }] },
  // Validates the draft and sends real preview deliveries; a committed-only family 404s.
  automation_test: { requests: [{ method: 'POST', path: '/api/workflows/{automation_id}/validations/' }] },
  automation_undeploy: { requests: [{ method: 'DELETE', path: '/api/workflows/{automation_id}/deployments/' }], destructive: true, confirm: 'automation_id', contract: catalogContract('automation_undeploy', WORKFLOW_UNDEPLOY_DESCRIPTION('automation', 'an')) },
  automation_update: { requests: [{ method: 'PATCH', path: '/api/workflows/{automation_id}/', body: ['name', 'tasks', 'description', 'trigger_event_type', 'schedule_cron', 'is_starred', 'polarity'] }] },
  automation_version_list: { requests: [{ method: 'GET', path: '/api/workflows/{automation_id}/versions/', query: ['page', 'page_size', 'sort_by'] }] },
  behavior_grouped: { requests: [{ method: 'POST', path: '/api/pulses/behaviors/grouped/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'scope', 'behavior', 'group_by', 'limit'] }] },
  behavior_guardrail_grouped: { requests: [{ method: 'POST', path: '/api/guardrails/analytics/grouped/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'group_by', 'limit'] }] },
  behavior_guardrail_settings_get: { requests: [{ method: 'GET', path: '/api/guardrails/behaviors/settings/' }] },
  behavior_guardrail_settings_update: { requests: [{ method: 'PATCH', path: '/api/guardrails/behaviors/settings/', body: ['guardrails'] }], destructive: true },
  behavior_guardrail_summary: { requests: [{ method: 'POST', path: '/api/guardrails/analytics/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment'] }] },
  behavior_guardrail_timeseries: { requests: [{ method: 'POST', path: '/api/guardrails/analytics/timeseries/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'granularity', 'group_by'] }] },
  behavior_guardrail_type_list: { requests: [{ method: 'GET', path: '/api/guardrails/behaviors/types/' }] },
  behavior_list: { requests: [{ method: 'GET', path: '/api/request-logs/behavior-columns/' }] },
  behavior_span_list: { requests: [{ method: 'POST', path: '/api/pulses/behaviors/logs/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'scope', 'behavior', 'page', 'page_size'] }] },
  behavior_summary: { requests: [{ method: 'POST', path: '/api/pulses/behaviors/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment'] }] },
  behavior_timeseries: { requests: [{ method: 'POST', path: '/api/pulses/behaviors/timeseries/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'scope', 'granularity', 'group_by', 'behaviors'] }] },
  behavior_verdict_update: { requests: [{ method: 'PATCH', path: '/api/request-logs/{unique_id}/behaviors/{behavior}/', body: ['prob'] }] },
  cache_bulk_delete: { requests: [{ method: 'DELETE', path: '/api/caches/bulk/', body: ['ids', 'cache_keys', 'all'] }], destructive: true, confirm: 'all|ids|cache_keys', confirmPhrases: { all: 'clear_all', ids: 'delete_selected', cache_keys: 'delete_selected' }, contract: catalogContract('cache_bulk_delete', CACHE_BULK_DELETE_DESCRIPTION) },
  cache_delete: { requests: [{ method: 'DELETE', path: '/api/cache/{cache_id}/', when: 'cache_id' }, { method: 'DELETE', path: '/api/caches/{cache_key}/', when: 'cache_key' }], oneWhen: true, destructive: true, confirm: 'cache_id|cache_key', contract: catalogContract('cache_delete', CACHE_DELETE_DESCRIPTION) },
  cache_get: { requests: [{ method: 'GET', path: '/api/cache/{cache_id}/', when: 'cache_id' }, { method: 'GET', path: '/api/caches/{cache_key}/', when: 'cache_key' }] },
  cache_list: { requests: [{ method: 'POST', path: '/api/caches/list/', query: ['page', 'page_size'], body: ['filters'] }] },
  cache_summary: { requests: [{ method: 'POST', path: '/api/caches/summary/', body: ['filters'] }] },
  cache_update: { requests: [{ method: 'PATCH', path: '/api/cache/{cache_id}/', body: ['prompt_messages', 'full_response'], when: 'cache_id' }, { method: 'PATCH', path: '/api/caches/{cache_key}/', body: ['prompt_messages', 'full_response'], when: 'cache_key' }] },
  credit_transaction_list: { requests: [{ method: 'POST', path: '/payment/credit-transactions/list/', query: ['page', 'page_size'] }] },
  credit_transaction_summary: { requests: [{ method: 'GET', path: '/payment/credit-transactions/summary/' }] },
  // One behavior description or a batch: the API takes a list either way.
  custom_behavior_analyze: { requests: [
    { method: 'POST', path: `${EVALUATORS_PATH}:analyze`, body: ['descriptions'], when: 'descriptions' },
    { method: 'POST', path: `${EVALUATORS_PATH}:analyze`, body: ['description'] },
  ], renames: { description: 'descriptions' }, lists: ['description'] },
  custom_behavior_create: { requests: [{ method: 'POST', path: EVALUATORS_PATH, body: [BEHAVIOR_KIND, 'name', 'description', 'polarity', 'is_scoring_live_traffic'] }] },
  custom_behavior_delete: { requests: [{ method: 'DELETE', path: BEHAVIOR_PATH }], destructive: true, confirm: 'behavior_id', contract: catalogContract('custom_behavior_delete', CUSTOM_BEHAVIOR_DELETE_DESCRIPTION) },
  custom_behavior_get: { requests: [{ method: 'GET', path: BEHAVIOR_PATH }] },
  custom_behavior_list: { requests: [{ method: 'GET', path: EVALUATORS_PATH, query: [BEHAVIOR_KIND, 'page', 'page_size', 'tags'] }], renames: { page_size: 'limit', tags: 'tag' }, repeated: ['tags'] },
  // The server reads the project's existing behaviors itself.
  custom_behavior_suggest: { requests: [{ method: 'POST', path: `${EVALUATORS_PATH}:suggest`, body: ['agent_description', 'max_suggestions'] }] },
  custom_behavior_update: { requests: [{ method: 'PATCH', path: BEHAVIOR_PATH, body: ['name', 'description', 'polarity', 'is_scoring_live_traffic'] }], destructive: true },
  // Sign-in (OAuth) connections only: these endpoints refuse API keys.
  custom_guardrail_create: { requests: [{ method: 'POST', path: '/api/guardrails/behaviors/custom/', body: ['name', 'description'] }] },
  custom_guardrail_get: { requests: [{ method: 'GET', path: '/api/guardrails/behaviors/custom/{guardrail_id}/' }] },
  custom_guardrail_list: { requests: [{ method: 'GET', path: '/api/guardrails/behaviors/custom/' }] },
  custom_guardrail_update: { requests: [{ method: 'PATCH', path: '/api/guardrails/behaviors/custom/{guardrail_id}/', body: ['name', 'description'] }], destructive: true },
  dataset_behavior_try: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/behaviors/try/', body: ['definition', 'row_id'] }] },
  dataset_create: { requests: [{ method: 'POST', path: '/api/datasets/', body: ['name', 'granularity', 'description', 'source_dataset_id', 'start_time', 'end_time', 'sampling', 'is_empty', 'initial_log_filters'] }] },
  dataset_delete: { requests: [{ method: 'DELETE', path: '/api/datasets/{dataset_id}/' }], destructive: true, confirm: 'record:name' },
  dataset_eval_run: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/evals/runs/', body: ['is_scoring_behaviors', 'behavior_keys', 'evaluator_workflow_ids', 'unique_ids', 'experiment_id'] }], destructive: true, confirm: 'dataset_id', contract: catalogContract('dataset_eval_run', DATASET_EVAL_RUN_DESCRIPTION) },
  dataset_eval_run_history: { requests: [{ method: 'GET', path: '/api/datasets/{dataset_id}/evals/runs/' }] },
  dataset_get: { requests: [{ method: 'GET', path: '/api/datasets/{dataset_id}/' }] },
  dataset_list: { requests: [{ method: 'POST', path: '/api/datasets/list/', query: ['page', 'page_size', 'sort_by'], body: ['filters'] }] },
  dataset_log_bulk_create: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/logs/bulk/', body: ['logs'] }] },
  dataset_log_bulk_delete: { requests: [{ method: 'DELETE', path: '/api/datasets/{dataset_id}/logs/import/', body: ['unique_ids'] }], destructive: true, confirm: 'dataset_id', contract: catalogContract('dataset_log_bulk_delete', DATASET_LOG_BULK_DELETE_DESCRIPTION) },
  dataset_log_create: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/logs/', body: ['model', 'log_type', 'input', 'variables', 'output', 'expected_output', 'metadata', 'metrics'] }] },
  dataset_log_delete: { requests: [{ method: 'DELETE', path: '/api/datasets/{dataset_id}/logs/{unique_id}/' }], destructive: true, confirm: 'unique_id' },
  dataset_log_get: { requests: [{ method: 'GET', path: '/api/datasets/{dataset_id}/logs/{unique_id}/' }] },
  dataset_log_import: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/logs/import/', body: ['start_time', 'end_time', 'filters', 'sampling_percentage'] }] },
  dataset_log_list: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/logs/list/', query: ['page', 'page_size', 'sort_by', 'include_fields'], body: ['filters'] }], preview: 'preview_length' },
  dataset_log_summary: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/logs/summary/', body: ['filters'] }] },
  dataset_log_verdict_update: { requests: [{ method: 'PATCH', path: '/api/datasets/{dataset_id}/logs/{unique_id}/behaviors/{behavior_key}/', body: ['prob'] }] },
  dataset_log_update: { requests: [{ method: 'PATCH', path: '/api/datasets/{dataset_id}/logs/{unique_id}/', body: ['input', 'output', 'expected_output', 'metadata', 'metrics', 'variables'] }] },
  dataset_version_cancel: { requests: [{ method: 'PATCH', path: '/api/datasets/{dataset_id}/run/', body: ['const:status=stopped'] }], destructive: true, confirm: 'dataset_id', contract: catalogContract('dataset_version_cancel', DATASET_VERSION_CANCEL_DESCRIPTION) },
  dataset_version_comparison_get: { requests: [{ method: 'GET', path: '/api/datasets/{dataset_id}/versions/comparison/', query: ['version_ids', 'baseline_version_id', 'row_filter', 'sort', 'page', 'page_size'] }], summaryOnly: 'is_summary_only' },
  dataset_version_create: { requests: [{ method: 'POST', path: '/api/datasets/{dataset_id}/versions/', body: ['workflow', 'name', 'behavior_settings', 'sample_size'] }], destructive: true, confirm: 'dataset_id', contract: catalogContract('dataset_version_create', DATASET_VERSION_CREATE_DESCRIPTION) },
  dataset_version_estimate: { requests: [{ method: 'GET', path: '/api/datasets/{dataset_id}/versions/estimations/', query: ['models', 'sample_size'] }] },
  dataset_version_get: { requests: [{ method: 'GET', path: '/api/datasets/{dataset_id}/versions/{version_id}/' }] },
  dataset_version_list: { requests: [{ method: 'GET', path: '/api/datasets/{dataset_id}/versions/', query: ['page', 'page_size'] }] },
  dataset_update: { requests: [{ method: 'PATCH', path: '/api/datasets/{dataset_id}/', body: ['name', 'description', 'starred', 'behavior_settings'] }] },
  deployment_usage_list: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/breakdown/', query: ['const:breakdown_by=deployment_id', 'start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'credential_type', 'include_all_metrics', 'sort_by', 'limit', 'is_workspace_level', 'workspace'], body: ['filters'] }], unsupportedFilters: BREAKDOWN_UNSUPPORTED_FILTERS },
  end_user_active_summary: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/users/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'environment', 'is_workspace_level', 'workspace'], body: ['filters'] }] },
  end_user_count: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/total-users/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'is_workspace_level', 'workspace'] }] },
  end_user_usage_list: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/breakdown/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'credential_type', 'sort_by', 'limit', 'include_all_metrics', 'const:breakdown_by=customer_identifier', 'is_workspace_level', 'workspace'], body: ['filters'] }], unsupportedFilters: BREAKDOWN_UNSUPPORTED_FILTERS },
  error_group_get: { requests: [{ method: 'POST', path: '/api/pulses/errors/{fingerprint}/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'limit', 'unique_organization_id'] }] },
  error_group_list: { requests: [{ method: 'POST', path: '/api/pulses/errors/', query: ['is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'error_code', 'provider', 'status', 'fault_domain', 'filters'] }] },
  eval_result_summary: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/eval-results/summary/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'source', 'scope', 'is_workspace_level', 'workspace'] }] },
  eval_result_timeseries: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/eval-results/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'environment', 'source', 'scope', 'is_workspace_level', 'workspace'] }] },
  evaluator_commit: { requests: [{ method: 'POST', path: '/api/workflows/{evaluator_id}/commits/', body: ['version_description'] }] },
  evaluator_delete: { requests: [{ method: 'DELETE', path: '/api/workflows/{evaluator_id}/' }], destructive: true, confirm: 'record:name', contract: catalogContract('evaluator_delete', WORKFLOW_DELETE_DESCRIPTION('evaluator', 'an', 'Evaluators')) },
  evaluator_deploy: { requests: [{ method: 'POST', path: '/api/workflows/{evaluator_id}/deployments/', body: ['version'] }], destructive: true },
  evaluator_eval_run_history: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{evaluator_id}/eval-runs', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'limit', 'offset'] }] },
  evaluator_eval_score_summary: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{evaluator_id}/eval-scores', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset'] }] },
  evaluator_eval_score_timeseries: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{evaluator_id}/eval-scores/time-series', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'version_id'] }] },
  evaluator_get: { requests: [{ method: 'GET', path: '/api/workflows/{evaluator_id}/' }] },
  evaluator_list: { requests: [{ method: 'POST', path: '/api/workflows/list/', query: ['page', 'page_size', 'sort_by', 'group_by', 'const:type=evaluators'], body: ['filters'] }] },
  evaluator_run_history: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{evaluator_id}/runs/list', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'limit', 'offset'] }] },
  // The catalog confirms by name, but the run's path has no record to read it from: the id is typed instead.
  evaluator_run_now: { requests: [{ method: 'POST', path: '/api/workflow-runs/', body: ['evaluator_id', 'payload', 'event_type'] }], renames: { evaluator_id: 'workflow_id' }, destructive: true, confirm: 'evaluator_id', contract: catalogContract('evaluator_run_now', EVALUATOR_RUN_NOW_DESCRIPTION, { user_confirmation: { type: 'string', description: 'The evaluator_id the user typed to confirm spending credits.' } }) },
  evaluator_run_timeseries: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{evaluator_id}/runs/summary', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'version_id'] }] },
  evaluator_undeploy: { requests: [{ method: 'DELETE', path: '/api/workflows/{evaluator_id}/deployments/' }], destructive: true, confirm: 'evaluator_id', contract: catalogContract('evaluator_undeploy', WORKFLOW_UNDEPLOY_DESCRIPTION('evaluator', 'an')) },
  evaluator_version_list: { requests: [{ method: 'GET', path: '/api/workflows/{evaluator_id}/versions/', query: ['page', 'page_size', 'sort_by'] }] },
  experiment_get: { requests: [{ method: 'GET', path: '/api/v2/experiments/{experiment_id}/' }] },
  experiment_histogram: { requests: [{ method: 'GET', path: '/api/v2/experiments/{experiment_id}/histogram/', query: ['evaluator_id', 'bins'] }] },
  experiment_list: { requests: [{ method: 'POST', path: '/api/v2/experiments/list/', query: ['page', 'page_size', 'sort_by', 'is_including_simulation_runs', 'name', 'created_by__email', 'dataset'], body: ['filters'] }], renames: { creator_email: 'created_by__email' } },
  experiment_log_get: { requests: [{ method: 'GET', path: '/api/v2/experiments/{experiment_id}/logs/{log_id}/' }] },
  experiment_log_list: { requests: [{ method: 'POST', path: '/api/v2/experiments/{experiment_id}/logs/list/', query: ['page', 'page_size', 'sort_by', 'start_time', 'end_time', 'detail', 'preview_length'], body: ['filters'] }] },
  experiment_log_summary: { requests: [{ method: 'POST', path: '/api/v2/experiments/{experiment_id}/logs/summary/', query: ['start_time', 'end_time'], body: ['filters'] }] },
  experiment_row_list: { requests: [{ method: 'GET', path: '/api/v2/experiments/{experiment_id}/rows/', query: ['limit'] }] },
  export_job_cancel: { requests: [{ method: 'POST', path: '/v2/export-jobs/{export_job_id}:cancel' }], destructive: true, contract: catalogContract('export_job_cancel', BACKEND_TOOLS.get('export_job_cancel')?.description ?? '', { export_job_id: EXPORT_JOB_ID_ARG }) },
  export_job_chunk_list: { requests: [{ method: 'GET', path: '/v2/export-jobs/{export_job_id}/files' }], contract: catalogContract('export_job_chunk_list', BACKEND_TOOLS.get('export_job_chunk_list')?.description ?? '', { export_job_id: EXPORT_JOB_ID_ARG }) },
  export_job_create: { requests: [{ method: 'POST', path: '/api/export-jobs/', body: ['name', 'list_type', 'export_format', 'query_params', 'post_params'] }] },
  export_job_delete: { requests: [{ method: 'DELETE', path: '/v2/export-jobs/{export_job_id}' }], destructive: true, confirm: 'export_job_id', contract: catalogContract('export_job_delete', EXPORT_JOB_DELETE_DESCRIPTION, { export_job_id: EXPORT_JOB_ID_ARG, user_confirmation: { type: 'string', description: 'Exact export job ID explicitly selected for permanent deletion.' } }) },
  export_job_get: { requests: [{ method: 'GET', path: '/v2/export-jobs/{export_job_id}' }], contract: catalogContract('export_job_get', BACKEND_TOOLS.get('export_job_get')?.description ?? '', { export_job_id: EXPORT_JOB_ID_ARG }) },
  export_job_list: { requests: [{ method: 'GET', path: '/v2/export-jobs', query: ['page', 'page_size'] }], renames: { page_size: 'limit' } },
  export_job_summary: { requests: [{ method: 'GET', path: '/api/export-jobs/summary/' }] },
  foundation_model_get: { requests: [{ method: 'GET', path: '/api/foundation-models/{model_name}/' }] },
  foundation_model_list: { requests: [{ method: 'POST', path: '/api/foundation-models/list/', query: ['page', 'page_size', 'sort_by'], body: ['filters'] }] },
  grader_commit: { requests: [{ method: 'POST', path: `${EVALUATOR_PATH}:commit`, body: ['version_description'] }], contract: catalogContract('grader_commit', GRADER_COMMIT_DESCRIPTION) },
  // `type` is the API's `kind`; the catalog's only type is code, so that is the default.
  grader_create: { requests: [{ method: 'POST', path: EVALUATORS_PATH, body: ['const:kind=code', 'type', 'name', 'score_value_type', 'description', 'evaluator_slug', 'starred', 'score_config', 'passing_conditions', 'code_config'] }], renames: GRADER_RENAMES },
  grader_delete: { requests: [{ method: 'DELETE', path: EVALUATOR_PATH }], destructive: true, confirm: 'record:name' },
  grader_get: { requests: [{ method: 'GET', path: EVALUATOR_PATH }], contract: catalogContract('grader_get', GRADER_GET_DESCRIPTION) },
  grader_list: { requests: [{ method: 'GET', path: EVALUATORS_PATH, query: [GRADER_KINDS, 'page', 'page_size', 'id'] }], renames: GRADER_RENAMES, repeated: ['id'], contract: catalogContract('grader_list', GRADER_LIST_DESCRIPTION, {
    id: { type: 'array', items: { type: 'string' }, description: 'Only these grader ids.' },
  }) },
  grader_run: { requests: [{ method: 'POST', path: `${EVALUATOR_PATH}:run`, body: ['inputs', 'generation_method', 'version'] }], contract: catalogContract('grader_run', GRADER_RUN_DESCRIPTION, {
    version: { type: 'integer', description: 'A committed version number to run in place of the draft.' },
  }) },
  // The API requires If-Match on a grader edit: the executor reads the grader's ETag first.
  grader_update: { requests: [{ method: 'PATCH', path: EVALUATOR_PATH, body: ['name', 'description', 'evaluator_slug', 'starred', 'score_config', 'passing_conditions', 'llm_config', 'code_config'] }], renames: GRADER_RENAMES, isMatchingEtag: true, nextSteps: { 412: GRADER_EDIT_CONFLICT } },
  grader_version_list: { requests: [{ method: 'GET', path: `${EVALUATOR_PATH}/versions`, query: ['page', 'page_size'] }], renames: GRADER_RENAMES, contract: catalogContract('grader_version_list', GRADER_VERSION_LIST_DESCRIPTION) },
  inbox_delivery_bulk_update: { requests: [{ method: 'POST', path: '/api/triage/deliveries/', body: ['item_ids', 'action', 'snoozed_until'] }] },
  inbox_item_get: { requests: [{ method: 'POST', path: '/api/triage/{item_id}/' }] },
  inbox_item_list: { requests: [{ method: 'POST', path: '/api/triage/', query: ['page', 'page_size'], body: ['status', 'severity', 'reason', 'assignee', 'tags', 'is_unread', 'is_archived', 'is_snoozed', 'environment'] }] },
  inbox_item_note_create: { requests: [{ method: 'POST', path: '/api/triage/{item_id}/notes/', body: ['note'] }] },
  inbox_item_update: { requests: [{ method: 'PATCH', path: '/api/triage/{item_id}/', body: ['status', 'assignee_id'] }] },
  inbox_rule_create: { requests: [{ method: 'POST', path: '/api/triage/rules/', body: ['name', 'is_enabled', 'condition_policy', 'actions'] }] },
  inbox_rule_delete: { requests: [{ method: 'DELETE', path: '/api/triage/rules/{rule_id}/' }], destructive: true, confirm: 'rule_id', contract: catalogContract('inbox_rule_delete', INBOX_RULE_DELETE_DESCRIPTION) },
  inbox_rule_get: { requests: [{ method: 'GET', path: '/api/triage/rules/{rule_id}/' }] },
  inbox_rule_list: { requests: [{ method: 'GET', path: '/api/triage/rules/' }] },
  inbox_rule_reorder: { requests: [{ method: 'POST', path: '/api/triage/rules/reorder/', body: ['rule_ids'] }] },
  inbox_rule_update: { requests: [{ method: 'PATCH', path: '/api/triage/rules/{rule_id}/', body: ['name', 'is_enabled', 'condition_policy', 'actions'] }], destructive: true },
  incident_list: { requests: [{ method: 'POST', path: '/api/pulses/incidents/', query: ['page', 'page_size', 'is_workspace_level', 'workspace'], body: ['start_time', 'end_time', 'environment', 'state', 'severity', 'fault_domain'] }] },
  integration_activate: { requests: [{ method: 'PATCH', path: '/v2/provider-keys/{integration}', body: ['const:is_active=true'] }] },
  integration_create: { requests: [{ method: 'POST', path: '/api/integrations/', body: ['name', 'provider', 'title', 'available_models', 'excluded_models', 'weight', 'is_managed', 'extra_kwargs'] }] },
  integration_deactivate: { requests: [{ method: 'PATCH', path: '/v2/provider-keys/{integration}', body: ['const:is_active=false'] }], destructive: true, confirm: 'record:name' },
  integration_delete: { requests: [{ method: 'DELETE', path: '/v2/provider-keys/{integration}' }], destructive: true, confirm: 'record:name' },
  integration_list: { requests: [{ method: 'GET', path: '/v2/provider-keys', query: ['provider', 'is_active', 'page', 'page_size'] }], renames: { page_size: 'limit' } },
  integration_summary: { requests: [{ method: 'POST', path: '/api/integrations/summary/', body: ['filters'] }] },
  integration_update: { requests: [{ method: 'PATCH', path: '/v2/provider-keys/{integration}', body: ['weight', 'title', 'available_models', 'excluded_models'] }], renames: { title: 'name' }, destructive: true },
  join_request_approve: { requests: [{ method: 'POST', path: '/v2/access-requests/{join_request_id}:approve' }], requires: WORKSPACE_ROLE.joinReview, contract: catalogContract('join_request_approve', BACKEND_TOOLS.get('join_request_approve')?.description ?? '', { join_request_id: JOIN_REQUEST_ID_ARG }) },
  join_request_deny: { requests: [{ method: 'POST', path: '/v2/access-requests/{join_request_id}:deny' }], requires: WORKSPACE_ROLE.joinReview, contract: catalogContract('join_request_deny', BACKEND_TOOLS.get('join_request_deny')?.description ?? '', { join_request_id: JOIN_REQUEST_ID_ARG }) },
  join_request_list: { requests: [{ method: 'GET', path: '/v2/workspaces/{workspace}/access-requests', query: ['status', 'kind', 'page', 'page_size'], when: 'workspace' }, { method: 'GET', path: '/v2/projects/{project}/access-requests', query: ['status', 'kind', 'page', 'page_size'], when: 'project' }], oneWhen: true, renames: { page_size: 'limit' }, requires: WORKSPACE_ROLE.joinReview },
  limit_policy_get: { requests: [{ method: 'GET', path: '/api/limit-policies/{policy_id}/' }] },
  limit_policy_list: { requests: [{ method: 'GET', path: '/api/limit-policies/', query: ['sort_by', 'page', 'page_size'] }] },
  limit_policy_state_list: { requests: [{ method: 'POST', path: '/api/limit-policies/list/', query: ['sort_by', 'page', 'page_size'], body: ['filters'] }] },
  limit_policy_summary: { requests: [{ method: 'POST', path: '/api/limit-policies/summary/', body: ['filters'] }] },
  log_count: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/llm-metrics/summary/', query: ['start_time', 'end_time', 'is_workspace_level', 'workspace'] }] },
  log_get: { requests: [{ method: 'GET', path: '/clickhouse/request-logs/{span_id}/', query: ['storage_object_key', 'timestamp', 'environment', 'updated_storage_object_key', 'is_workspace_level', 'workspace'] }] },
  log_list: { requests: [{ method: 'POST', path: '/clickhouse/request-logs/', query: ['page', 'page_size', 'sort_by', 'start_time', 'end_time', 'environment', 'log_type', 'include_fields', 'is_workspace_level', 'workspace'], body: ['filters', 'behavior_columns'] }], contract: catalogContract('log_list', LOG_LIST_DESCRIPTION) },
  log_score_list: { requests: [{ method: 'GET', path: '/api/logs/{span_id}/scores/', query: ['page', 'page_size'] }] },
  log_summary: { requests: [{ method: 'POST', path: '/clickhouse/request-logs/summary/', query: ['start_time', 'end_time', 'environment', 'is_workspace_level', 'workspace'], body: ['filters', 'behavior_columns', 'topic_counts', 'behavior_granularity', 'is_including_behavior_polarity_counts'] }] },
  log_usage_summary: { requests: [{ method: 'POST', path: '/clickhouse/request-logs/summary/', query: ['start_time', 'end_time', 'is_workspace_level', 'workspace'], body: ['filters'] }] },
  metric_chart_get: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/time-series/breakdown/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'environment', 'breakdown_by', 'scope', 'is_workspace_level', 'workspace'], body: ['filters', 'metric'] }], renames: { metric: 'metrics_to_aggregate' }, lists: ['metric'] },
  metric_quantile_summary: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/quantiles/summary/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'is_workspace_level', 'workspace'], body: ['filters', 'metrics_to_aggregate'] }] },
  metric_quantile_timeseries: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/quantiles/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'environment', 'is_workspace_level', 'workspace'], body: ['filters', 'metrics_to_aggregate'] }] },
  metric_summary: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/llm-metrics/summary/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'credential_type', 'fetch_filters', 'is_workspace_level', 'workspace'], body: ['filters'] }] },
  metric_timeseries: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/llm-metrics/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'environment', 'credential_type', 'fetch_filters', 'is_workspace_level', 'workspace'], body: ['filters'] }] },
  model_list: { requests: [{ method: 'POST', path: '/api/models/list/', query: ['is_global_only', 'all', 'page', 'page_size', 'sort_by'], body: ['filters'] }], omit: MODEL_PRICE_COLUMNS },
  model_usage_list: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/breakdown/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'credential_type', 'sort_by', 'limit', 'include_all_metrics', 'const:breakdown_by=model', 'is_workspace_level', 'workspace'], body: ['filters'] }], unsupportedFilters: BREAKDOWN_UNSUPPORTED_FILTERS },
  monitor_commit: { requests: [{ method: 'POST', path: '/api/workflows/{monitor_id}/commits/', body: ['version_description'] }] },
  monitor_create: { requests: [{ method: 'POST', path: '/api/workflows/', body: ['name', 'tasks', 'description', 'trigger_event_type', 'schedule_cron', 'is_starred', 'polarity', 'const:type=monitors'] }] },
  monitor_delete: { requests: [{ method: 'DELETE', path: '/api/workflows/{monitor_id}/' }], destructive: true, confirm: 'record:name', contract: catalogContract('monitor_delete', WORKFLOW_DELETE_DESCRIPTION('monitor', 'a', 'Monitors')) },
  monitor_deploy: { requests: [{ method: 'POST', path: '/api/workflows/{monitor_id}/deployments/', body: ['version'] }], destructive: true },
  monitor_get: { requests: [{ method: 'GET', path: '/api/workflows/{monitor_id}/', query: ['is_including_secrets', 'is_exporting'] }] },
  monitor_list: { requests: [{ method: 'POST', path: '/api/workflows/list/', query: ['page', 'page_size', 'sort_by', 'group_by', 'is_including_public_workflows', 'const:type=monitors'], body: ['filters'] }] },
  monitor_run_history: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{monitor_id}/runs/list', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'limit', 'offset'] }] },
  monitor_run_timeseries: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{monitor_id}/runs/summary', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'version_id'] }] },
  monitor_test: { requests: [{ method: 'POST', path: '/api/workflows/{monitor_id}/validations/' }] },
  monitor_undeploy: { requests: [{ method: 'DELETE', path: '/api/workflows/{monitor_id}/deployments/' }], destructive: true, confirm: 'monitor_id', contract: catalogContract('monitor_undeploy', WORKFLOW_UNDEPLOY_DESCRIPTION('monitor', 'a')) },
  monitor_update: { requests: [{ method: 'PATCH', path: '/api/workflows/{monitor_id}/', body: ['name', 'tasks', 'description', 'trigger_event_type', 'schedule_cron', 'is_starred', 'polarity'] }], destructive: true },
  monitor_version_list: { requests: [{ method: 'GET', path: '/api/workflows/{monitor_id}/versions/', query: ['page', 'page_size', 'sort_by'] }] },
  notification_method_create: { requests: [{ method: 'POST', path: '/user/organization-notification-methods/', body: ['notification_type', 'notification_config'] }] },
  notification_method_delete: { requests: [{ method: 'DELETE', path: '/user/organization-notification-methods/{notification_method_id}/' }], destructive: true, confirm: 'notification_method_id', contract: catalogContract('notification_method_delete', NOTIFICATION_METHOD_DELETE_DESCRIPTION) },
  notification_method_get: { requests: [{ method: 'GET', path: '/user/organization-notification-methods/{notification_method_id}/' }] },
  notification_method_list: { requests: [{ method: 'GET', path: '/user/organization-notification-methods/', query: ['page', 'page_size'] }] },
  notification_method_update: { requests: [{ method: 'PATCH', path: '/user/organization-notification-methods/{notification_method_id}/', body: ['notification_type', 'notification_config'] }] },
  oauth_integration_get: { requests: [{ method: 'GET', path: '/api/integrations/oauth/{provider}/' }] },
  oauth_resource_list: { requests: [{ method: 'GET', path: '/api/integrations/oauth/{provider}/resources/list/', query: ['resource_type', 'search', 'page', 'page_size'] }], renames: { resource_type: 'type' } },
  org_get: { requests: [{ method: 'GET', path: '/auth/current-organization/' }] },
  org_member_list: { requests: [{ method: 'GET', path: '/user/organization-members/' }] },
  // Sign-in (OAuth) connections only: these endpoints refuse API keys. The preview saves nothing.
  pii_preview: { requests: [{ method: 'POST', path: '/api/guardrails/pii/preview/', body: ['text', 'categories', 'sensitivity'] }] },
  pii_settings_get: { requests: [{ method: 'GET', path: '/api/guardrails/pii/settings/' }] },
  pii_settings_update: { requests: [{ method: 'PATCH', path: '/api/guardrails/pii/settings/', body: ['categories', 'sensitivity', 'is_gateway_enabled', 'is_telemetry_enabled'] }], destructive: true },
  prompt_backup_list: { requests: [{ method: 'GET', path: '/api/prompts/backups/' }] },
  prompt_backup_restore: { requests: [{ method: 'POST', path: '/api/prompts/backups/', body: ['prompt_id', 'date', 'organization_id'] }], destructive: true },
  prompt_commit: { requests: [{ method: 'POST', path: '/api/prompts/{prompt_id}/commits/', body: ['description'] }] },
  prompt_create: { requests: [{ method: 'POST', path: '/api/prompts/', body: ['name', 'description'] }] },
  prompt_delete: { requests: [{ method: 'DELETE', path: '/api/prompts/{prompt_id}/' }], destructive: true, confirm: 'record:name' },
  prompt_draft_create: { requests: [{ method: 'POST', path: '/api/prompts/{prompt_id}/versions/', body: ['messages', 'description', 'model', 'temperature', 'max_tokens', 'top_p', 'frequency_penalty', 'presence_penalty', 'stream', 'variables', 'fallback_models', 'load_balance_models', 'tools', 'tool_choice', 'response_format', 'reasoning_effort', 'seed', 'thinking', 'verbosity', 'json_schema', 'is_enforcing_response_format'] }] },
  prompt_get: { requests: [{ method: 'GET', path: '/api/prompts/{prompt_id}/' }] },
  prompt_trash_restore: { requests: [{ method: 'POST', path: '/api/prompts/backups/', body: ['prompt_id'] }], destructive: true },
  prompt_update: { requests: [{ method: 'PATCH', path: '/api/prompts/{prompt_id}/', body: ['name', 'description'] }], destructive: true },
  prompt_usage_list: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/breakdown/', query: ['const:breakdown_by=prompt_id', 'start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'credential_type', 'include_all_metrics', 'sort_by', 'limit', 'is_workspace_level', 'workspace'], body: ['filters'] }], unsupportedFilters: BREAKDOWN_UNSUPPORTED_FILTERS },
  prompt_version_get: { requests: [{ method: 'GET', path: '/api/prompts/{prompt_id}/versions/{version}/' }] },
  prompt_version_list: { requests: [{ method: 'GET', path: '/api/prompts/{prompt_id}/versions/', query: ['page', 'page_size'] }] },
  provider_list: { requests: [{ method: 'GET', path: '/api/global-providers/list/', query: ['page', 'page_size'] }] },
  provider_usage_list: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/breakdown/', query: ['const:breakdown_by=provider_id', 'start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'credential_type', 'include_all_metrics', 'sort_by', 'limit', 'is_workspace_level', 'workspace'], body: ['filters'] }], unsupportedFilters: BREAKDOWN_UNSUPPORTED_FILTERS },
  redteam_campaign_get: { requests: [{ method: 'GET', path: '/redteam/campaigns/{campaign_id}/' }] },
  redteam_campaign_list: { requests: [{ method: 'GET', path: '/redteam/campaigns/', query: ['page', 'page_size'] }] },
  redteam_event_list: { requests: [{ method: 'GET', path: '/redteam/campaigns/{campaign_id}/events/', query: ['page', 'page_size'] }] },
  redteam_report_get: { requests: [{ method: 'GET', path: '/redteam/campaigns/{campaign_id}/report/' }] },
  redteam_sandbox_target_list: { requests: [{ method: 'GET', path: '/redteam/sandbox-targets/' }] },
  redteam_usage_get: { requests: [{ method: 'GET', path: '/redteam/usage/' }] },
  report_commit: { requests: [{ method: 'POST', path: '/api/workflows/{report_id}/commits/', body: ['version_description'] }] },
  report_create: { requests: [{ method: 'POST', path: '/api/workflows/', body: ['name', 'tasks', 'description', 'trigger_event_type', 'schedule_cron', 'is_starred', 'polarity', 'const:type=reports'] }] },
  report_delete: { requests: [{ method: 'DELETE', path: '/api/workflows/{report_id}/' }], destructive: true, confirm: 'record:name', contract: catalogContract('report_delete', WORKFLOW_DELETE_DESCRIPTION('report', 'a', 'Reports')) },
  report_deploy: { requests: [{ method: 'POST', path: '/api/workflows/{report_id}/deployments/', body: ['version'] }], destructive: true },
  report_get: { requests: [{ method: 'GET', path: '/api/workflows/{report_id}/', query: ['is_including_secrets', 'is_exporting'] }] },
  report_list: { requests: [{ method: 'POST', path: '/api/workflows/list/', query: ['page', 'page_size', 'sort_by', 'group_by', 'is_including_public_workflows', 'name', 'const:type=reports'], body: ['filters'] }] },
  report_run_history: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{report_id}/runs/list', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'limit', 'offset'] }] },
  report_run_timeseries: { requests: [{ method: 'GET', path: '/clickhouse/workflows/{report_id}/runs/summary', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'time_tick', 'version_id'] }] },
  report_test: { requests: [{ method: 'POST', path: '/api/workflows/{report_id}/validations/' }] },
  report_undeploy: { requests: [{ method: 'DELETE', path: '/api/workflows/{report_id}/deployments/' }], destructive: true, confirm: 'report_id', contract: catalogContract('report_undeploy', WORKFLOW_UNDEPLOY_DESCRIPTION('report', 'a')) },
  report_update: { requests: [{ method: 'PATCH', path: '/api/workflows/{report_id}/', body: ['name', 'tasks', 'description', 'trigger_event_type', 'schedule_cron', 'is_starred', 'polarity'] }] },
  report_version_list: { requests: [{ method: 'GET', path: '/api/workflows/{report_id}/versions/', query: ['page', 'page_size', 'sort_by'] }] },
  route_create: { requests: [{ method: 'POST', path: '/api/routes/', body: ['name', 'mode', 'entries'] }] },
  route_delete: { requests: [{ method: 'DELETE', path: '/api/routes/{name}/' }], destructive: true, slashed: ['name'], confirm: 'name', contract: catalogContract('route_delete', ROUTE_DELETE_DESCRIPTION) },
  route_list: { requests: [{ method: 'GET', path: '/api/routes/' }] },
  route_update: { requests: [{ method: 'PATCH', path: '/api/routes/{name}/', body: ['mode', 'entries'] }], destructive: true, slashed: ['name'] },
  saved_dashboard_create: { requests: [{ method: 'POST', path: '/api/dashboards/', body: ['name', 'description', 'visibility', 'saved_filter', 'widgets', 'default_time_range', 'default_time_tick'] }] },
  saved_dashboard_delete: { requests: [{ method: 'DELETE', path: '/api/dashboards/{dashboard_id}/' }], destructive: true, confirm: 'dashboard_id' },
  saved_dashboard_get: { requests: [{ method: 'GET', path: '/api/dashboards/{dashboard_id}/' }] },
  saved_dashboard_list: { requests: [{ method: 'GET', path: '/api/dashboards/', query: ['page', 'page_size', 'search'] }] },
  saved_dashboard_update: { requests: [{ method: 'PATCH', path: '/api/dashboards/{dashboard_id}/', body: ['name', 'description', 'visibility', 'saved_filter', 'widgets', 'default_time_range', 'default_time_tick'] }] },
  saved_view_create: { requests: [{ method: 'POST', path: '/api/saved-filters/', body: ['name', 'description', 'filters', 'view_type', 'start_time', 'end_time', 'time_range_preset', 'sort_by', 'environment', 'display_settings', 'starred', 'visibility'] }] },
  saved_view_delete: { requests: [{ method: 'DELETE', path: '/api/saved-filter/{saved_view_id}/' }], destructive: true, confirm: 'saved_view_id' },
  saved_view_get: { requests: [{ method: 'GET', path: '/api/saved-filter/{saved_view_id}/' }] },
  saved_view_list: { requests: [{ method: 'POST', path: '/api/saved-filters/list/', query: ['page', 'page_size', 'view_type'], body: ['list_filters'] }], renames: { list_filters: 'filters' } },
  saved_view_summary: { requests: [{ method: 'POST', path: '/api/saved-filters/summary/', query: ['view_type'], body: ['list_filters'] }], renames: { list_filters: 'filters' } },
  saved_view_update: { requests: [{ method: 'PATCH', path: '/api/saved-filter/{saved_view_id}/', body: ['name', 'description', 'filters', 'view_type', 'start_time', 'end_time', 'time_range_preset', 'sort_by', 'environment', 'display_settings', 'starred', 'visibility'] }] },
  schema_create: { requests: [{ method: 'POST', path: '/api/response-format-presets/', body: ['name', 'json_schema', 'is_enforcing_response_format'] }], renames: { json_schema: 'response_format_content' }, json: ['json_schema'] },
  schema_update: { requests: [{ method: 'PATCH', path: '/api/response-format-presets/{schema_id}/', body: ['name', 'json_schema', 'is_enforcing_response_format'] }], destructive: true, renames: { json_schema: 'response_format_content' }, json: ['json_schema'] },
  schema_delete: { requests: [{ method: 'DELETE', path: '/api/response-format-presets/{schema_id}/' }], destructive: true, confirm: 'schema_id', contract: catalogContract('schema_delete', SCHEMA_DELETE_DESCRIPTION) },
  schema_get: { requests: [{ method: 'GET', path: '/api/response-format-presets/{schema_id}/' }] },
  schema_list: { requests: [{ method: 'GET', path: '/api/response-format-presets/', query: ['page', 'page_size', 'sort_by'] }] },
  score_create: { requests: [{ method: 'POST', path: '/api/scores/', body: ['span_id', 'evaluator_id', 'numerical_value', 'boolean_value', 'string_value', 'categorical_value', 'dataset_id'] }], renames: { span_id: 'log_id' } },
  score_get: { requests: [{ method: 'GET', path: '/api/scores/{score_id}/', query: ['timestamp', 'environment', 'storage_object_key'] }] },
  score_list: { requests: [{ method: 'POST', path: '/api/scores/list/', query: ['page', 'page_size', 'sort_by', 'is_workspace_level', 'workspace', 'start_time', 'end_time', 'environment', 'evaluator_id', 'eval_set_id'], body: ['filters'] }] },
  storage_volume_summary: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/storage-volume/summary/', query: ['environment', 'is_workspace_level', 'workspace'] }] },
  storage_volume_timeseries: { requests: [{ method: 'POST', path: '/clickhouse/dashboard/storage-volume/', query: ['start_time', 'end_time', 'summary_type', 'date', 'timezone_offset', 'environment', 'is_workspace_level', 'workspace'] }] },
  tag_assignment_create: { requests: [{ method: 'POST', path: '/api/tag-assignments/{feature_type}/tags/{tag_id}/objects/{object_id}/' }] },
  tag_assignment_delete: { requests: [{ method: 'DELETE', path: '/api/tag-assignments/{feature_type}/tags/{tag_id}/objects/{object_id}/' }], destructive: true, confirm: 'tag_id', contract: catalogContract('tag_assignment_delete', TAG_ASSIGNMENT_DELETE_DESCRIPTION) },
  tag_assignment_list: { requests: [{ method: 'GET', path: '/api/tag-assignments/{feature_type}/objects/{object_id}/list/', query: ['page', 'page_size'] }] },
  tag_create: { requests: [{ method: 'POST', path: '/api/tags/', body: ['name', 'color', 'description'] }] },
  tag_delete: { requests: [{ method: 'DELETE', path: '/api/tags/{tag_id}/' }], destructive: true, confirm: 'tag_id' },
  tag_get: { requests: [{ method: 'GET', path: '/api/tags/{tag_id}/' }] },
  tag_list: { requests: [{ method: 'GET', path: '/api/tags/' }] },
  tag_update: { requests: [{ method: 'PATCH', path: '/api/tags/{tag_id}/', body: ['name', 'color', 'description'] }] },
  thread_get: { requests: [{ method: 'GET', path: '/clickhouse/threads/{session_identifier}/', query: ['is_workspace_level', 'workspace', 'timestamp', 'environment'] }] },
  thread_list: { requests: [{ method: 'POST', path: '/clickhouse/threads/list/', query: ['page', 'page_size', 'sort_by', 'start_time', 'end_time', 'environment', 'is_workspace_level', 'workspace'], body: ['filters'] }] },
  thread_summary: { requests: [{ method: 'POST', path: '/clickhouse/threads/summary/', query: ['start_time', 'end_time', 'environment', 'is_workspace_level', 'workspace'], body: ['filters'] }] },
  trace_get: { requests: [{ method: 'GET', path: '/api/traces/{trace_id}/', query: ['is_workspace_level', 'workspace'] }], dashedId: 'trace_id' },
  trace_list: { requests: [{ method: 'POST', path: '/api/traces/list/', query: ['page', 'page_size', 'sort_by', 'start_time', 'end_time', 'environment', 'is_workspace_level', 'workspace'], body: ['filters'] }] },
  trace_summary: { requests: [{ method: 'POST', path: '/clickhouse/traces/summary/', query: ['start_time', 'end_time', 'environment', 'is_workspace_level', 'workspace', 'group_by', 'page', 'page_size'], body: ['filters', 'topic_counts', 'behavior_columns', 'is_including_behavior_final_score'] }] },
  webhook_config_create: { requests: [{ method: 'POST', path: '/v2/webhooks', body: ['name', 'url', 'event_type', 'organization_key', 'active'] }], renames: { active: 'is_active', organization_key: 'api_key' } },
  webhook_config_get: { requests: [{ method: 'GET', path: '/v2/webhooks/{webhook_id}' }] },
  webhook_config_update: { requests: [{ method: 'PATCH', path: '/v2/webhooks/{webhook_id}', body: ['name', 'url', 'event_type', 'organization_key', 'active'] }], renames: { active: 'is_active', organization_key: 'api_key' } },
  workspace_billing_breakdown_get: { requests: [{ method: 'GET', path: '/api/workspaces/{workspace}/billing/breakdown/', query: ['start_time', 'end_time'] }], requires: WORKSPACE_ROLE.billing },
  workspace_billing_get: { requests: [{ method: 'GET', path: '/api/workspaces/{workspace}/billing/' }], requires: WORKSPACE_ROLE.billing },
  workspace_credit_transaction_list: { requests: [{ method: 'GET', path: '/api/workspaces/{workspace}/credit-transactions/list/', query: ['page', 'page_size'] }], requires: WORKSPACE_ROLE.billing },
  workspace_get: { requests: [{ method: 'GET', path: '/api/workspaces/{workspace}/' }], requires: WORKSPACE_ROLE.member },
  workspace_limit_get: { requests: [{ method: 'GET', path: '/api/workspaces/{workspace}/limits/' }], requires: WORKSPACE_ROLE.admin },
  workspace_list: { requests: [{ method: 'POST', path: '/api/workspaces/list/', query: ['page', 'page_size', 'sort_by'], body: ['filters'] }], requires: WORKSPACE_ROLE.signIn },
  workspace_member_invite: { requests: [{ method: 'POST', path: '/api/workspaces/{workspace}/members/', body: ['email', 'role', 'project_id'] }], requires: WORKSPACE_ROLE.admin },
  workspace_member_list: { requests: [{ method: 'GET', path: '/v2/workspaces/{workspace}/members', query: ['search', 'page', 'page_size'] }], renames: { page_size: 'limit' }, requires: WORKSPACE_ROLE.admin, contract: catalogContract('workspace_member_list', WORKSPACE_MEMBER_LIST_DESCRIPTION, { search: { type: 'string', description: 'Filter members by email or name.' } }) },
  workspace_member_remove: { requests: [{ method: 'DELETE', path: '/v2/workspaces/{workspace}/members/{workspace_member_id}' }], destructive: true, requires: WORKSPACE_ROLE.admin, confirm: 'workspace_member_id', contract: catalogContract('workspace_member_remove', WORKSPACE_MEMBER_REMOVE_DESCRIPTION, { workspace_member_id: WORKSPACE_MEMBER_ID_ARG }) },
  workspace_project_access_grant: { requests: [{ method: 'POST', path: '/api/workspaces/{workspace}/project-access/', body: ['email', 'project_id', 'role'] }], requires: WORKSPACE_ROLE.admin },
  workspace_project_access_revoke: {
    requests: [{ method: 'DELETE', path: '/v2/workspaces/{workspace}/members/{workspace_member_id}/projects/{project_id}' }],
    destructive: true,
    requires: WORKSPACE_ROLE.admin,
    confirm: 'project_id',
    contract: {
      name: 'workspace_project_access_revoke',
      description: WORKSPACE_PROJECT_ACCESS_REVOKE_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          workspace: WORKSPACE_ARG,
          workspace_member_id: WORKSPACE_MEMBER_ID_ARG,
          project_id: PROJECT_ID_ARG,
          user_confirmation: { type: 'string', description: 'The exact project_id, as the user typed it to confirm.' },
        },
        required: ['workspace', 'workspace_member_id', 'project_id', 'user_confirmation'],
      },
    },
  },
  workspace_project_access_update: {
    requests: [{ method: 'PATCH', path: '/v2/workspaces/{workspace}/members/{workspace_member_id}/projects/{project_id}', body: ['role'] }],
    destructive: true,
    requires: WORKSPACE_ROLE.admin,
    contract: {
      name: 'workspace_project_access_update',
      description: WORKSPACE_PROJECT_ACCESS_UPDATE_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          workspace: WORKSPACE_ARG,
          workspace_member_id: WORKSPACE_MEMBER_ID_ARG,
          project_id: PROJECT_ID_ARG,
          role: { type: 'string', description: 'New project role (role from workspace_role_list).' },
        },
        required: ['workspace', 'workspace_member_id', 'project_id', 'role'],
      },
    },
  },
  workspace_project_list: { requests: [{ method: 'POST', path: '/api/workspaces/{workspace}/projects/list/', query: ['page', 'page_size', 'sort_by'], body: ['filters'] }], requires: WORKSPACE_ROLE.member },
  workspace_subscription_list: { requests: [{ method: 'POST', path: '/api/workspaces/{workspace}/subscriptions/list/', query: ['page', 'page_size', 'sort_by'], body: ['filters'] }], requires: WORKSPACE_ROLE.billing },
};
