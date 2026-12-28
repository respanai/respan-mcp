# Respan MCP Server

Model Context Protocol (MCP) server for [Respan](https://respan.ai) - access logs, prompts, traces, and customer data directly from your AI assistant.

## Features

- **Logs, traces, and sessions** - Query spans, traces, sessions, users, scores, behaviors, and errors with `query_run`, inspect full records with `traces_retrieve`, `spans_retrieve`, and `sessions_retrieve`, and verify ingestion with `log_create`
- **Evaluators, errors, and incidents** - Manage behaviors and LLM, code, or human graders (`evaluators_*`), guardrail and PII settings, error groups, and incidents
- **Workflows** - Manage monitors, automations, and reports, including versions, deployment, and test runs (`workflows_*`)
- **Prompts** - Create, edit, version, commit, deploy, and restore prompt versions (`prompts_*`)
- **Datasets, benchmarks, and A/B tests** - Manage datasets, versions, rows, evaluation runs, benchmarks, A/B tests, and scores
- **Project and workspace settings** - API keys, provider keys, models, routes, presets, caches, exports, webhooks, notification methods, tags, saved views, limit policies, red-team campaigns, tool connections, OAuth integrations, and account/workspace management (OAuth only for workspace and account endpoints)
- **Indexed discovery** - 12 everyday tools plus `tool_search` and `tool_run` are listed by default to keep context small while reaching the full 254-operation API v2 catalog

---

## Quick Start

### Option 1: Public HTTP (Recommended)

No installation required.

1. Get your API key from [platform.respan.ai](https://platform.respan.ai/platform/api/api-keys)

2. Add to your MCP config file:

**Cursor** (`~/.cursor/mcp.json`):
```json
{
  "mcpServers": {
    "respan": {
      "url": "https://mcp.respan.ai/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_RESPAN_API_KEY"
      }
    }
  }
}
```

**Claude Desktop** (macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):
```json
{
  "mcpServers": {
    "respan": {
      "url": "https://mcp.respan.ai/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_RESPAN_API_KEY"
      }
    }
  }
}
```

3. Restart Cursor/Claude Desktop

**Available hosted endpoints:**

- `https://mcp.respan.ai/mcp` — default Platform endpoint (API v2)
- `https://mcp.respan.ai/mcp/readonly` — Platform read-only endpoint
- `https://mcp.respan.ai/mcp/enterprise` — Enterprise endpoint (API v2)
- `https://mcp.respan.ai/mcp/enterprise/readonly` — Enterprise read-only endpoint
- `https://mcp.respan.ai/mcp/v2` and `https://mcp.respan.ai/mcp/v2/readonly` — aliases for `/mcp` and `/mcp/readonly`
- `https://mcp.respan.ai/mcp/docs` — public documentation search (`docs_search`, no authentication required)

**Read-only by default.** When you connect with OAuth (sign in through the browser instead of pasting a key), the client only gets tools that read your data. To let it create, update, deploy or delete, tick **Also allow changes** on the consent page. Calls to change tools from a read-only connection return an `insufficient_scope` error that explains how to reconnect. With an API key, the key's own permissions apply; create a key with read-only permissions for the same effect. OAuth connections made before this change keep their access until they expire.

**A URL that can never write.** `https://mcp.respan.ai/mcp/readonly` (and `/mcp/enterprise/readonly`) serves only read-only tools for every credential, OAuth or API key. A sign-in started from it grants read access only, and the consent page offers no "allow changes" option (this relies on the client sending the URL as its OAuth `resource`, or the `mcp:read` scope it advertises, as MCP clients do). Even a token that can write lists only read-only tools here. Use it when a connector must stay read-only whatever the user picks.

---

### Option 2: Local Stdio

Run the MCP server locally for personal development or offline use.

**Prerequisites:** Node.js v18+ to run the server. Developing and testing it (`npm test`, `npm run build`) needs Node.js v22.12+.

```bash
git clone https://github.com/respanai/respan-mcp.git
cd respan-mcp
npm install
npm run build
```

```json
{
  "mcpServers": {
    "respan": {
      "command": "node",
      "args": ["/absolute/path/to/respan-mcp/dist/lib/index.js"],
      "env": {
        "RESPAN_API_KEY": "YOUR_RESPAN_API_KEY"
      }
    }
  }
}
```

---

### Option 3: Private HTTP (Teams)

Deploy your own instance to Vercel for teams sharing a single deployment.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/respanai/respan-mcp&env=RESPAN_API_KEY&envDescription=Your%20Respan%20API%20key&envLink=https://platform.respan.ai/platform/api/api-keys)

Set `RESPAN_API_KEY` in Vercel Dashboard > Settings > Environment Variables.

Share this config with your team:
```json
{
  "mcpServers": {
    "respan": {
      "url": "https://your-project.vercel.app/mcp"
    }
  }
}
```

---

## Tools

The server serves **254 Respan API v2 operations** compiled from the OpenAPI v2
spec into `lib/generated/v2-tools.json` (113 read-only, 28 sign-in/OAuth-only),
each named by its OpenAPI `operationId` (for example `prompts_list`,
`traces_retrieve`, `workflows_deploy`, `evaluators_create`). It also registers
five tools outside the v2 spec:

- `query_run` and `query_schema_get` — run one read-only SQL `SELECT` over spans, traces, sessions, users, scores, behaviors, and errors (call `query_schema_get` first for tables, fields, and functions).
- `log_create` — API-key-only setup check that sends one labeled sample log (`model: "respan-sample"`, `cost: 0`, `metadata: { respan_sample: "setup_check" }`) and polls for up to 30 seconds until it is stored.
- `project_list` and `project_switch` — list and change the active project for OAuth / `respan login` sessions.

Every registered tool carries `_meta["respan/category"]` (its folded group, or
else the first word of its name) for discovery metadata.

**Projects and workspaces.** With an OAuth or `respan login` session, tools act
in the active project (`project_list` shows it, `project_switch` changes it),
and non-workspace tools plus `query_run` accept an optional `in_project`
argument (a `project_id` from `project_list`) to run one call in another
project without changing the active project. An API key is bound to its single
project and has no `in_project` argument. Workspace and account endpoints
(`me_retrieve`, `project_retrieve`, `projects_*`, `workspaces_*`,
`billing_status_retrieve`, `access_requests_*`, `saved_views_*`) require a
sign-in session.

**Search and run (indexed discovery).** By default, `tools/list` returns 14
tools: 12 everyday tools (`query_run`, `query_schema_get`, `traces_retrieve`,
`spans_retrieve`, `sessions_retrieve`, `prompts_list`, `evaluators_list`,
`error_groups_list`, `incidents_list`, `project_list`, `project_switch`,
`log_create`) plus `tool_search` and `tool_run`.

- `tool_search` ranks the remaining tools by resource and action words (with customer synonyms and stop words) and returns up to 10 matches: full description, `inputSchema`, and `readOnly` for the top 3, and a one-line summary (up to 120 characters) for the rest. Passing `select:<name>` (or comma-separated `select:a,b`) returns a tool's full description, schema, and annotations.
- 18 second-line groups are folded (`caches`, `dashboards`, `export_jobs`, `webhooks`, `notification_methods`, `limit_policies`, `annotation_items`, `tags`, `saved_views`, `scores`, `red_team`, `response_format_presets`, `llm_presets`, `inbox_rules`, `tool_connections`, `oauth_integrations`, `benchmarks`, `ab_tests`): plain searches skip them unless the keywords name the group or `include_folded=true`.
- `tool_run(name, arguments)` runs any discovered tool. Listed or not, every registered tool can also be called directly by name.
- To list every tool at connect, send `Respan-Tool-List: all`, list specific tools in `Respan-Enabled-Tools` (comma-separated), or set `RESPAN_MCP_LIST_ALL=1` (stdio).

**Legacy v1 tool name hints.** Retired v1 tool names (such as `span_list`,
`trace_get`, `monitor_list`, `prompt_update`, or `org_switch`) are no longer
registered. Calling one returns a `tool_replaced` error with a hint pointing
to its API v2 `operationId`, `query_run`, or `tool_search`
(`lib/v2/legacy-hints.ts`).

**Direct API v2 contracts and result budgets.** Each v2 tool sends the HTTP
request defined by its OpenAPI operation and returns the API's JSON body (or
its `application/problem+json` error) unchanged, appending `ETag:` or
`Location:` lines when those response headers are present.

- API v2 results are capped at 30,000 characters by default and 200,000 characters for large-result tools (`traces_retrieve`, `sessions_retrieve`, `spans_retrieve`, `datasets_rows_retrieve`, `red_team_campaigns_retrieve`). A list page over budget drops trailing rows and clears `next_cursor` so no rows are skipped; any other oversized response returns an error suggesting narrowing query parameters (`limit`, `cursor`, `page`, `expand`).
- `query_run` uses a 40,000-character budget that shortens row string values while preserving `next_cursor` and the executed SQL.

**Optimistic concurrency (`if_match`).** The 42 operations whose OpenAPI spec
declares an `If-Match` header accept an `if_match` argument (8 required, 34
optional). Pass the `ETag` returned by the previous read; a stale ETag fails
with the API's `412` error.

**Secret safety.** Operations that answer with a secret (API key creation and
rotation, webhook creation and rotation) are omitted from `lib/v2/overlay.ts`.
Credentials in API v2 responses read back masked by the API itself, so
responses pass through without client-side key stripping.

**Read-only enforcement.** Only `GET` operations (plus `query_run`,
`query_schema_get`, `project_list`, and `tool_search`) are annotated read-only
(`readOnlyHint: true`). On OAuth connections without **Also allow changes**, or
on `/mcp/readonly`, `/mcp/enterprise/readonly`, and `/mcp/v2/readonly`, all
write tools are removed from the server. Calling a hidden write tool directly
or via `tool_run` returns an `insufficient_scope` error explaining how to
reconnect with write access or use the non-`/readonly` URL.

---

## Project Structure

```
respan-mcp/
├── api/                          # HTTP entry points (Vercel), OAuth and metadata routes
├── lib/
│   ├── index.ts                  # Stdio entry point (local mode)
│   ├── generated/
│   │   ├── v2-tools.json         # Compiled API v2 tool catalog (254 operations)
│   │   └── schema-to-zod.ts      # JSON Schema to Zod converter
│   ├── v2/
│   │   ├── tools.ts              # V2 server creation, tool registration, HTTP execution
│   │   ├── overlay.ts            # Allowlist of exposed API v2 operations and flags
│   │   ├── compile.ts            # OpenAPI v2 -> V2ToolContract compiler
│   │   └── legacy-hints.ts       # Retired v1 tool name -> tool_replaced hints
│   ├── shared/
│   │   ├── mcp-handler.ts        # createServer and the hosted HTTP handler
│   │   ├── client.ts             # Auth helpers, X-Respan-Project-Id, rawFetch
│   │   ├── backend-tool.ts       # in_project argument and text/title helpers
│   │   ├── backend-url.ts        # Allowed backend URL validation
│   │   ├── oauth.ts              # OAuth helpers
│   │   ├── telemetry.ts          # Structured JSON stdout logging for hosted routes
│   │   ├── tool-catalog.ts       # _meta["respan/category"] metadata
│   │   ├── tool-index.ts         # tool_search, tool_run, eager list, folded groups
│   │   ├── tool-policy.ts        # Annotations, titles, read-only removal
│   │   └── tool-result.ts        # Read-only annotations, JSON result budgeting
│   ├── production/
│   │   └── query.ts              # query_run, query_schema_get
│   ├── logs/
│   │   └── create.ts             # log_create (API-key setup check)
│   ├── account/
│   │   └── projects.ts           # project_list, project_switch
│   ├── docs/                     # /mcp/docs documentation search server
│   └── oauth/                    # OAuth 2.1 broker and Redis/Upstash session stores
├── scripts/
│   ├── emit-v2-tools.ts          # Compiles lib/generated/v2-tools.json from OpenAPI v2
│   ├── oauth-dev-server.ts       # Local OAuth broker harness
│   └── verify-oauth-local.ts     # Automated local OAuth verification probe
├── vercel.json                   # Vercel config (rewrites, headers, function timeouts)
└── package.json
```

### Syncing with API v2

`lib/generated/v2-tools.json` is compiled from the Respan API v2 OpenAPI spec
(`GET /v2/openapi.json`) and the explicit allowlist in `lib/v2/overlay.ts`.
To refresh it from a local spec file or URL:

```bash
npm run v2:emit -- --spec <path to openapi.json | URL>
```

To verify that the committed catalog matches a spec without writing it:

```bash
npm run v2:check -- --spec <path to openapi.json | URL>
```

When `--spec` is an HTTP(S) URL and `RESPAN_API_KEY` is set, the script sends
it as a Bearer token. Any `operationId` in `lib/v2/overlay.ts` that is missing
from the spec fails compilation.

### Telemetry

The hosted endpoints (`/mcp`, `/mcp/readonly`, `/mcp/v2`, `/mcp/v2/readonly`, `/mcp/enterprise`, `/mcp/enterprise/readonly`, and `/mcp/docs`) write one JSON line to stdout for each of these events. On Vercel the lines land in the runtime logs (`lib/shared/telemetry.ts`).

| `event` | When | Main fields |
|---|---|---|
| `mcp.tool_call` | Every well-formed `tools/call`, including calls whose arguments fail the tool's input schema and calls to a tool this server does not have (a request the SDK rejects as malformed JSON-RPC, such as non-object `arguments`, is not a tool call and is not logged) | `tool`, `category` (the tool's `respan/category`; absent for a tool this server does not have), `status` (`ok`, `tool_error`, `exception`, `invalid_arguments`, `unknown_tool`), `latency_ms`, `result_chars`, `arg_keys` (the names the client sent), `http_status`, `error_class` |
| `mcp.session_init` | An `initialize` the server completed | `client_name`, `client_version`, `requested_protocol_version` |

Every line also carries `v`, `ts`, `commit`, `realm`, `auth_kind` (`oauth`, `jwt`, `api_key`, `env`, `none`), `user_agent`, `protocol_version`, and, when there is a bearer, `session_key`. The `session_key` is the first 12 hex characters of a SHA-256 of the bearer under a fixed telemetry prefix, so the stateless calls made with one credential can be grouped together but the key cannot be matched against the token hashes the OAuth session store keeps. It changes when an OAuth or JWT token is refreshed, and `/mcp/docs`, which takes no credential, logs none. One request writes at most 50 `mcp.tool_call` lines, and name lists are capped at 32 entries.

Argument values, tool results and credentials are never logged. stdio is not instrumented, because there stdout carries the protocol and the process runs on the user's machine.

---

## Enterprise Configuration

For custom API endpoints, set the `RESPAN_API_BASE_URL` environment variable:

**Stdio mode:**
```json
{
  "mcpServers": {
    "respan": {
      "command": "node",
      "args": ["/path/to/respan-mcp/dist/lib/index.js"],
      "env": {
        "RESPAN_API_KEY": "YOUR_API_KEY",
        "RESPAN_API_BASE_URL": "https://your-endpoint.example.com/api"
      }
    }
  }
}
```

**Private deployment:** Set `RESPAN_API_BASE_URL` in Vercel environment variables.

---

## Local Development

```bash
npm run build        # Compile TypeScript
npm run stdio        # Build and run in stdio mode
npm run check        # Type-check the source, tests and scripts, then run the tests
```

CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm run check` and
`npm run build` on every pull request. Vercel deploys main to Production on
merge without running tests, so a red check means the change is not ready to
merge.

`tests/tool-surface.test.ts` checks every tool clients see:
- the tool name;
- the description length (Claude Code truncates past 2,048 characters);
- that the input schema compiles;
- the tool names, the total `tools/list` size (up to 10% growth is allowed)
  and which tools lack a title (a new tool must have one), against
  `tests/fixtures/tool-surface.baseline.json`.

If you add, remove or rename tools, or grow the list past the allowance, the
check fails: run `npm run surface:update` and commit the new baseline with the
change, so the name and size diff show up in review.

### Local OAuth broker

The repository includes a Vercel-independent HTTP harness for the public OAuth
and MCP routes. It uses the existing local backend and Redis services; it does
not start, restart, or clear either service.

Create a gitignored `.env.local`:

```dotenv
OAUTH_SECRET=<locally-generated-random-secret-of-at-least-32-characters>
OAUTH_SESSION_STORE=redis
REDIS_URL=redis://127.0.0.1:6379/15
MCP_REDIS_KEY_PREFIX=respan-mcp:local:
MCP_PUBLIC_BASE_URL=http://127.0.0.1:3100
MCP_ACCESS_TOKEN_TTL_SECONDS=60
RESPAN_API_BASE_URL=http://127.0.0.1:8000/api
RESPAN_ENTERPRISE_API_BASE_URL=http://127.0.0.1:8000/api

# Used only by the complete local verification probe:
OAUTH_TEST_EMAIL=<local-test-account-email>
OAUTH_TEST_PASSWORD=<local-test-account-password>
# Required by the platform probe's API-key compatibility check.
OAUTH_TEST_API_KEY=<local-test-api-key>
# Optional; defaults to platform. Also accepts enterprise.
OAUTH_TEST_REALM=platform
```

To exercise the same Upstash REST adapter used by Vercel, replace the local
Redis settings with:

```dotenv
OAUTH_SESSION_STORE=upstash
UPSTASH_REDIS_REST_URL=<upstash-rest-url>
UPSTASH_REDIS_REST_TOKEN=<upstash-rest-token>
```

Keep the local key prefix distinct from Preview and Production. The probe
always replaces it with a unique per-run prefix and deletes only those keys.

For manual browser testing, run the local service:

```bash
npm run dev:oauth
```

The automated verification command launches its own isolated broker harness,
so run it without a separate `dev:oauth` process:

```bash
npm run verify:oauth:local
```

To exercise the same lifecycle through the enterprise resource and backend,
run:

```bash
OAUTH_TEST_REALM=enterprise npm run verify:oauth:local
```

To verify that refresh rotation does not extend an absolute refresh-session
deadline, run the probe with a short local lifetime:

```bash
OAUTH_VERIFY_REFRESH_EXPIRY=true \
MCP_REFRESH_SESSION_TTL_SECONDS=180 \
npm run verify:oauth:local
```

The probe rotates the refresh token after the access token expires, waits until
three minutes from the original session issuance, and then requires
`invalid_grant` from the latest refresh token. This setting is for local
verification only.

The probe starts its own isolated harness on `127.0.0.1:3100`, uses a unique
Redis key prefix, prints only step status and duration, and removes only keys
under that unique prefix. Do not run `dev:oauth` simultaneously on the same
port. Google login requires separately configured local backend credentials;
the deterministic automated suite covers the broker behavior without them.

Hosted OAuth client registrations accept HTTPS callbacks and HTTP callbacks
bound to loopback — the literal addresses `127.0.0.1` and `[::1]`, or the
hostname `localhost`, which is what Claude Code and the MCP Inspector register.
The hostname match is exact, so `localhost.attacker.example` and
`sub.localhost` are not loopback. Other HTTP hosts, executable URL schemes,
credentials, fragments, duplicate callbacks, and oversized callback lists are
rejected.

Vercel deployments require Upstash rather than the in-memory store. Production
public and backend URLs must use HTTPS, and OAuth secrets and Redis credentials
must be configured only through the deployment secret manager.

For the complete Preview and Production setup, environment-variable matrix,
Vercel service configuration, verification gate, monitoring, and rollback
procedure, see [Public MCP OAuth Broker: Vercel Deployment Runbook](docs/vercel-oauth-deployment.md).

Automated checks:

```bash
npm run check
TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test -- --run tests/redis-store.integration.test.ts
npm run build
git diff --check
```

---

## Documentation

Full documentation at [docs.respan.ai/documentation/resources/mcp](https://docs.respan.ai/documentation/resources/mcp)

## License

MIT
