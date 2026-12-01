// lib/errors/tools.ts
//
// incident_get and error_group_timeseries: the Errors page's incident detail and
// error trend, over the backend's Pulse endpoints. The backend catalog has no
// tool for either, so each route carries its own contract.

import type { BackendRoute } from '../shared/backend-route.js';
import { BACKEND_TOOLS } from '../shared/backend-tool.js';
import type { JsonSchema } from '../generated/schema-to-zod.js';

const WORKSPACE_QUERY = ['is_workspace_level', 'workspace'];

/** The arguments error_group_timeseries shares with error_group_list: same names, values and backend reading. */
const ERROR_GROUP_LIST_PROPERTIES = BACKEND_TOOLS.get('error_group_list')?.inputSchema.properties ?? {};
function shared(...keys: string[]): Record<string, JsonSchema> {
  return Object.fromEntries(keys.map((key) => {
    const schema = ERROR_GROUP_LIST_PROPERTIES[key];
    if (!schema) throw new Error(`lib/errors/tools.ts: error_group_list has no '${key}' argument`);
    return [key, schema];
  }));
}

const INCIDENT_GET_DESCRIPTION = `Get ONE incident by id, with what caused it and example logs: the incident detail on the Errors page. Use after incident_list, when the user asks what an incident was, what broke during it or why.

RETURNS: incident (the incident_list fields: title, environment, fault_domain, started_at, ended_at, state, severity, peak_error_rate, baseline_error_rate, error_count, request_count, ...); contributors.items, the error groups behind it ranked by occurrences in the incident window, each with fingerprint, title, error_code, provider, model, endpoint, status, occurrence_count, percentage, first_seen_at, last_seen_at and drilldown_filters (the window and environment to pass on); affected, the providers, models, endpoints and customers hit, each value with its count, percentage, first and last seen; occurrence_preview, recent failed logs, each with unique_id; data_status (is_partial while data is still arriving).

Next: error_group_get with a contributor's fingerprint and its drilldown_filters for that group's occurrences; span_get with an occurrence's unique_id as span_id for the full request and error; span_list with filters {"error_fingerprint": {"operator": "", "value": "<fingerprint>"}} for every log of a group.`;

const ERROR_TIMESERIES_DESCRIPTION = `Count failed requests over time, one series per value of group_by: the error trend chart on the Errors page. Use for "when did this start", "is it getting worse", "since when", or errors per day, model, provider or customer.

group_by="issue" gives one series per error group: series is the group's fingerprint (as error_group_list and incident_get return it), so the rows with a fingerprint are that group's activity over time. Narrow with error_code, provider, status or fault_domain.

RETURNS: granularity, group_by and series: rows of {bucket (start of the time bucket, UTC), series (the group_by value), count}, oldest first. Buckets with no errors are left out. Counts are failed requests in the time window (default: the last 7 days). For one group's first and last seen, error_group_get returns first_seen and last_seen.

Next: the logs behind a bucket are span_list with that bucket's start_time and end_time and filters {"error_fingerprint": {"operator": "", "value": "<fingerprint>"}}; span_get with a row's unique_id as span_id shows one in full.`;

export const ERROR_ROUTES: Readonly<Record<string, BackendRoute>> = {
  incident_get: {
    requests: [{ method: 'POST', path: '/api/pulses/incidents/{incident_id}/', query: WORKSPACE_QUERY }],
    // Dashboard API paths: the description names the tools that follow them.
    omit: ['links', 'error_group_url', 'log_url'],
    contract: {
      name: 'incident_get',
      description: INCIDENT_GET_DESCRIPTION,
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          incident_id: { type: 'string', description: "An incident's id exactly as incident_list returned it." },
          ...shared('is_workspace_level', 'workspace'),
        },
        required: ['incident_id'],
      },
    },
  },
  error_group_timeseries: {
    requests: [{
      method: 'POST',
      path: '/api/pulses/errors/timeseries/',
      query: WORKSPACE_QUERY,
      body: ['start_time', 'end_time', 'environment', 'granularity', 'group_by', 'error_code', 'provider', 'status', 'fault_domain'],
    }],
    contract: {
      name: 'error_group_timeseries',
      description: ERROR_TIMESERIES_DESCRIPTION,
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          ...shared('start_time', 'end_time', 'environment'),
          granularity: { type: 'string', enum: ['minute', 'hour', 'day', 'week'], description: 'Bucket size. Default: day.' },
          group_by: {
            type: 'string',
            enum: ['error_code', 'issue', 'provider', 'model', 'customer_identifier', 'endpoint', 'status', 'fault_domain', 'deployment_name'],
            description: 'One series per value of this. Default: error_code. issue = one series per error group fingerprint.',
          },
          ...shared('error_code', 'provider', 'status', 'fault_domain', 'is_workspace_level', 'workspace'),
        },
        required: [],
      },
    },
  },
};
