// lib/shared/register-tools.ts
//
// Every tool the respan server registers, shared by the stdio and HTTP entry
// points. Backend-catalog tools are routed (lib/shared/backend-routes.ts);
// the rest have no backend executor of their own.

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthenticatedClient } from './client.js';
import { PUBLIC_TOOL_NAMES, registerRoutedTools } from './backend-route.js';
import { BACKEND_ROUTES } from './backend-routes.js';
import { registerProjectTools } from '../account/projects.js';
import { registerFilterSchemaTools } from '../production/filter-schema.js';
import { registerQueryTools } from '../production/query.js';
import { registerAbTestSummary } from '../ab-tests/summary.js';
import { registerPromptTools } from '../prompts/tools.js';
import { ERROR_ROUTES } from '../errors/tools.js';
import { SIMULATION_ROUTES } from '../simulations/tools.js';
import { REDTEAM_ROUTES } from '../redteam/tools.js';
import { registerLogCreateTool } from '../logs/create.js';
import { RETENTION_GET_TOOL_NAME, SETTINGS_ROUTES, registerRetentionTool } from '../settings/tools.js';
import { WORKSPACE_ROUTES } from '../workspace/tools.js';

/** Tools registered outside the route table, and the index's own tools. */
const UNROUTED_TOOL_NAMES = ['ab_test_summary', 'span_filter_schema_get', 'query_run', 'query_schema_get', 'prompt_run', 'prompt_deploy', 'prompt_version_update', 'prompt_list', 'log_create', RETENTION_GET_TOOL_NAME, 'project_list', 'project_switch', 'tool_search', 'tool_run'];

/** Every name this server can serve; tool descriptions may only point at these. */
export const PUBLISHED_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...Object.keys(BACKEND_ROUTES).map((name) => PUBLIC_TOOL_NAMES[name] ?? name),
  ...Object.keys(ERROR_ROUTES),
  ...Object.keys(REDTEAM_ROUTES),
  ...Object.keys(SETTINGS_ROUTES),
  ...Object.keys(SIMULATION_ROUTES),
  ...Object.keys(WORKSPACE_ROUTES),
  ...UNROUTED_TOOL_NAMES,
]);

export function registerRespanTools(server: McpServer, client: AuthenticatedClient | null): void {
  registerRoutedTools(server, client, BACKEND_ROUTES, PUBLISHED_TOOL_NAMES);
  registerRoutedTools(server, client, ERROR_ROUTES, PUBLISHED_TOOL_NAMES);
  registerRoutedTools(server, client, REDTEAM_ROUTES, PUBLISHED_TOOL_NAMES);
  registerRoutedTools(server, client, SETTINGS_ROUTES, PUBLISHED_TOOL_NAMES);
  registerRoutedTools(server, client, SIMULATION_ROUTES, PUBLISHED_TOOL_NAMES);
  registerRoutedTools(server, client, WORKSPACE_ROUTES, PUBLISHED_TOOL_NAMES);
  registerFilterSchemaTools(server, client);
  registerQueryTools(server, client);
  registerProjectTools(server, client);
  registerAbTestSummary(server, client);
  registerPromptTools(server, client);
  registerLogCreateTool(server, client);
  registerRetentionTool(server, client);
}
