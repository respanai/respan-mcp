// lib/production/query.ts
//
// The SQL editor's query, read-only: query_run sends one SELECT to
// POST /api/query/ and query_schema_get reads what a query can name from
// GET /api/query/schema/. The backend checks the query against its catalog and
// scopes it to the caller's project, so nothing here reads or rewrites SQL.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AuthenticatedClient } from "../shared/client.js";
import { inProject, rawFetch, requireClient } from "../shared/client.js";
import { PROJECT_ARGUMENT, withProjectArgument } from "../shared/backend-tool.js";
import { READ_ONLY_WORKSPACE_TOOL, budgetedJson, textResult, truncateStrings } from "../shared/tool-result.js";

const QUERY_PATH = "/api/query/";
const QUERY_SCHEMA_PATH = "/api/query/schema/";
/** The backend's page size cap (QueryRequestSerializer). */
const MAX_PAGE_SIZE = 1000;
const QUERY_BUDGET = { maxChars: 40_000, stringCaps: [2_000, 500, 200] };

export const QUERY_RUN_TOOL_NAME = "query_run";
export const QUERY_SCHEMA_GET_TOOL_NAME = "query_schema_get";

const QUERY_RUN_DESCRIPTION = `Run one read-only SQL query on this project's data, as the SQL editor does: one SELECT over spans, traces, sessions, users, scores, behaviors and errors. Use it for a question the summary and list tools cannot answer, e.g. a custom group-by or a join; call query_schema_get first for the tables, fields and functions.

The time window is start_time and end_time (default: the backend's), not a WHERE on time; every other filter, environment included, goes in the query's own WHERE. Only SELECT is accepted, and the project comes from your credential.

Returns columns (name, type), rows (arrays in column order), next_cursor (pass it as cursor, with the same query, for the next page) and the SQL that ran. A query error returns its code, detail, line and column.`;

const QUERY_SCHEMA_GET_DESCRIPTION = `List what a query_run query can name: every table (spans, traces, sessions, users, scores, behaviors, errors and more) with its fields, types and time field, the functions, the aggregates and the special calls (bucket, date_trunc, top). The same for every project. Call it before writing a query_run query.`;

const workspaceArgs = {
  is_workspace_level: z.boolean().optional().describe("With workspace: query every project of that workspace (OAuth)."),
  workspace: z.string().optional().describe("Workspace UUID (unique_company_organization_id)."),
};

/**
 * The result in the budget, shortening only the row values: next_cursor and
 * the SQL must come back whole, or the next page cannot be fetched.
 */
export function fitQueryResult(result: unknown): string {
  if (!result || typeof result !== "object" || !Array.isArray((result as { rows?: unknown }).rows)) {
    return budgetedJson(result, QUERY_BUDGET);
  }
  const { rows, ...rest } = result as { rows: unknown[] } & Record<string, unknown>;
  let text = JSON.stringify(result);
  for (const cap of QUERY_BUDGET.stringCaps) {
    if (text.length <= QUERY_BUDGET.maxChars) break;
    text = JSON.stringify({ ...rest, rows: truncateStrings(rows, cap) });
  }
  return text;
}

export function registerQueryTools(server: McpServer, client: AuthenticatedClient | null) {
  server.registerTool(
    QUERY_RUN_TOOL_NAME,
    {
      title: "Query run",
      description: QUERY_RUN_DESCRIPTION,
      inputSchema: withProjectArgument(client, {
        query: z.string().min(1).describe("One SELECT, e.g. SELECT model, count() AS requests FROM spans GROUP BY model."),
        start_time: z.string().optional().describe("ISO 8601. Rows at or after this time."),
        end_time: z.string().optional().describe("ISO 8601. Rows before this time; after start_time."),
        timezone: z.string().optional().describe("IANA zone for bucket and date_trunc. Default UTC."),
        page_size: z.number().int().min(1).max(MAX_PAGE_SIZE).optional().describe("Rows per page. Default 100."),
        cursor: z.string().optional().describe("next_cursor of the previous page, with the same query."),
        ...workspaceArgs,
      }),
      annotations: READ_ONLY_WORKSPACE_TOOL,
    },
    async (args) => {
      const { is_workspace_level, workspace, [PROJECT_ARGUMENT]: projectId, ...body } = args;
      const result = await rawFetch(inProject(requireClient(client), projectId), QUERY_PATH, {
        method: "POST",
        query: { is_workspace_level, workspace },
        body,
      });
      return textResult(fitQueryResult(result));
    },
  );

  server.registerTool(
    QUERY_SCHEMA_GET_TOOL_NAME,
    {
      title: "Query schema get",
      description: QUERY_SCHEMA_GET_DESCRIPTION,
      inputSchema: {},
      annotations: READ_ONLY_WORKSPACE_TOOL,
    },
    async () => textResult(JSON.stringify(await rawFetch(requireClient(client), QUERY_SCHEMA_PATH, { method: "GET" }))),
  );
}
