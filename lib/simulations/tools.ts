// lib/simulations/tools.ts
//
// Simulation tools for scenario sets. A scenario set (/simulation/datasets/)
// keeps its scenarios as rows of a scenarios dataset, its
// generation_config.target_dataset_id, and each run is a version of that
// dataset. So scenarios are edited as its rows, and runs are read and compared
// with the dataset_version_* and dataset_log_list tools. The older
// /simulation/scenarios/{id}/ and /simulation/runs/{id}/ reads never see these
// scenarios or runs, so they are not served.

import type { BackendRoute } from '../shared/backend-route.js';
import { BACKEND_TOOLS, type BackendToolContract } from '../shared/backend-tool.js';
import type { JsonSchema } from '../generated/schema-to-zod.js';

/** A catalog tool's input schema, for a tool served under another name or route. */
function catalogSchema(name: string): JsonSchema {
  const schema = BACKEND_TOOLS.get(name)?.inputSchema;
  if (!schema) throw new Error(`lib/simulations/tools.ts: the catalog has no '${name}'`);
  return schema;
}

const SPEC_SCHEMA: JsonSchema = {
  ...(catalogSchema('simulation_scenario_update').properties?.spec ?? {}),
  description: 'The whole scenario. title, persona, goal and opening_message must be non-empty, and success_criteria and failure_criteria need at least one entry each; situation and interaction_style may be "". max_turns caps the conversation (1-12, default 6).',
};
const SCENARIO_SET_ID: JsonSchema = { type: 'string', description: "A scenario set's id, from simulation_scenario_set_list." };
const SCENARIO_DATASET_ID: JsonSchema = {
  type: 'string',
  description: "The scenario set's scenarios dataset: generation_config.target_dataset_id from simulation_scenario_set_get.",
};
const SCENARIO_ID: JsonSchema = { type: 'string', description: "A scenario's id, from simulation_scenario_set_get's scenarios." };
const USER_CONFIRMATION: JsonSchema = { type: 'string', description: 'The id the user typed to confirm the delete.' };
const SPEND_CONFIRMATION = (id: string): JsonSchema => ({ type: 'string', description: `The ${id} the user typed to confirm spending credits.` });

/** A catalog schema with user_confirmation added and required. */
function withConfirmation(schema: JsonSchema, id: string): JsonSchema {
  return {
    ...schema,
    properties: { ...schema.properties, user_confirmation: SPEND_CONFIRMATION(id) },
    required: [...(schema.required ?? []), 'user_confirmation'],
  };
}

const GENERATION_COST = 'Generation makes a few gpt-4.1 calls (analyze the prompt, plan, write the scenarios), billed to the project like any LLM call.';
const RUN_COST = "Per scenario it makes up to max_turns (default 6) calls of the prompt's model, as many gpt-4.1 calls for the simulated user and one gpt-4.1 judge call, all billed to the project like any LLM call: about 13 calls per scenario at the default, so 8 scenarios is about 100 calls.";

const READING_RUNS = `A run is a version of the scenario set's scenarios dataset (dataset_id = generation_config.target_dataset_id). dataset_version_get with that dataset_id and the run's id as version_id shows run_state, cost and the pass rate; dataset_version_list lists the set's runs; dataset_log_list with the run's id as dataset_id gives one row per scenario: input is the conversation (user and assistant turns), metadata holds verdict (passed or failed), explanation, evidence, failing_turn_index and end_reason; dataset_version_comparison_get with the scenarios dataset id compares two runs scenario by scenario (by default the two latest).`;

function contract(name: string, readOnly: boolean, description: string, inputSchema: JsonSchema): BackendToolContract {
  return { name, readOnly, description, inputSchema };
}

export const SIMULATION_ROUTES: Readonly<Record<string, BackendRoute>> = {
  simulation_scenario_set_list: {
    requests: [{ method: 'GET', path: '/simulation/datasets/', query: ['page', 'page_size'] }],
    contract: contract('simulation_scenario_set_list', true,
      'List the scenario sets of the current project, newest first: each with id, name, the prompt it targets, status (generating, ready or failed), scenario_count and last_version (its newest run, with run_state and score). Use simulation_scenario_set_get for one set with its scenarios.',
      catalogSchema('simulation_dataset_list')),
  },
  simulation_scenario_set_get: {
    requests: [{ method: 'GET', path: '/simulation/datasets/{dataset_id}/' }],
    contract: contract('simulation_scenario_set_get', true,
      `Read one scenario set: status (generating is not ready yet), the prompt and version it targets, generation_config.target_dataset_id (its scenarios dataset), last_version (its newest run, with run_state and score) and scenarios, each with id, title, source (how it was made: prompt, focus, trace or target when generated, manual when added by hand) and spec.\n\n${READING_RUNS}`,
      { type: 'object', properties: { dataset_id: SCENARIO_SET_ID }, required: ['dataset_id'] }),
  },
  simulation_scenario_set_create: {
    requests: [{
      method: 'POST',
      path: '/simulation/datasets/',
      body: ['prompt_id', 'prompt_version_id', 'name', 'focus', 'scenario_count', 'is_using_traces', 'trace_start_time', 'trace_end_time'],
    }],
    confirm: 'prompt_id',
    contract: contract('simulation_scenario_set_create', false,
      `COSTS CREDITS: generate a scenario set for a saved prompt. Respan writes scenario_count scenarios (1-25, default 8), each a simulated user with a persona, goal, opening message and success and failure criteria.\n\nAsk the user to type the prompt_id to confirm the spend, and pass it as user_confirmation; the server refuses a mismatch and generates nothing. ${GENERATION_COST} focus steers what the scenarios test; is_using_traces with trace_start_time and trace_end_time samples the prompt\'s real traffic. Returns the set with status generating; poll simulation_scenario_set_get until ready (usually under a minute). It does not run anything: simulation_run does.`,
      withConfirmation(catalogSchema('simulation_dataset_create'), 'prompt_id')),
  },
  simulation_scenario_set_delete: {
    requests: [{ method: 'DELETE', path: '/simulation/datasets/{dataset_id}/' }],
    destructive: true,
    confirm: 'dataset_id',
    contract: contract('simulation_scenario_set_delete', false,
      'DESTRUCTIVE: delete a scenario set with its scenarios and every run of it. A run still going is stopped. Cannot be undone. Ask the user to type the set id to confirm, and pass it as user_confirmation; the server refuses a mismatch.',
      { type: 'object', properties: { dataset_id: SCENARIO_SET_ID, user_confirmation: USER_CONFIRMATION }, required: ['dataset_id', 'user_confirmation'] }),
  },
  simulation_scenario_create: {
    requests: [{ method: 'POST', path: '/simulation/scenarios/', body: ['dataset_id', 'spec'] }],
    contract: contract('simulation_scenario_create', false,
      'Add a scenario you wrote to a ready scenario set (at most 25 per set). No model runs. Returns the scenario with its id, title, source manual and spec. The next simulation_run includes it.',
      { type: 'object', properties: { dataset_id: SCENARIO_SET_ID, spec: SPEC_SCHEMA }, required: ['dataset_id', 'spec'] }),
  },
  simulation_scenario_update: {
    requests: [{ method: 'PATCH', path: '/api/datasets/{scenario_dataset_id}/logs/{scenario_id}/', body: ['spec'] }],
    renames: { spec: 'input' },
    destructive: true,
    contract: contract('simulation_scenario_update', false,
      'Replace a scenario of a scenario set: send the whole spec, as simulation_scenario_set_get shows it, with your changes (its title is the scenario\'s title). Runs already finished keep the old scenario; the next simulation_run uses the new one.',
      {
        type: 'object',
        properties: { scenario_dataset_id: SCENARIO_DATASET_ID, scenario_id: SCENARIO_ID, spec: SPEC_SCHEMA },
        required: ['scenario_dataset_id', 'scenario_id', 'spec'],
      }),
  },
  simulation_scenario_delete: {
    requests: [{ method: 'DELETE', path: '/api/datasets/{scenario_dataset_id}/logs/{scenario_id}/' }],
    destructive: true,
    confirm: 'scenario_id',
    contract: contract('simulation_scenario_delete', false,
      'DESTRUCTIVE: delete one scenario from a scenario set. Runs already finished keep it. Cannot be undone. Ask the user to type the scenario id to confirm, and pass it as user_confirmation; the server refuses a mismatch.',
      {
        type: 'object',
        properties: { scenario_dataset_id: SCENARIO_DATASET_ID, scenario_id: SCENARIO_ID, user_confirmation: USER_CONFIRMATION },
        required: ['scenario_dataset_id', 'scenario_id', 'user_confirmation'],
      }),
  },
  simulation_run: {
    requests: [{ method: 'POST', path: '/simulation/runs/', body: ['dataset_id', 'prompt_id', 'prompt_version_id'] }],
    confirm: 'dataset_id',
    contract: contract('simulation_run', false,
      `COSTS CREDITS: run every scenario of a ready scenario set against a saved prompt. A simulated user plays each scenario against the prompt, then a judge grades the conversation against the scenario's success and failure criteria.\n\nAsk the user to type the set id to confirm the spend, and pass it as user_confirmation; the server refuses a mismatch and starts nothing. ${RUN_COST} Defaults to the set's own prompt and version; pass prompt_version_id (with prompt_id when it is another prompt's) to test another version. Returns the run: id, run_state (waiting or running, until completed, completed_with_errors, failed or stopped), source_dataset (the scenarios dataset) and rejected_rows (scenarios left out because they are incomplete).\n\n${READING_RUNS}`,
      {
        type: 'object',
        properties: {
          dataset_id: SCENARIO_SET_ID,
          prompt_id: { type: 'string', description: "A saved prompt's prompt_id. Default: the set's prompt." },
          prompt_version_id: { type: 'string', description: "A version's prompt_version_id. Default: the set's version for its own prompt, else the live version." },
          user_confirmation: SPEND_CONFIRMATION('set id'),
        },
        required: ['dataset_id', 'user_confirmation'],
      }),
  },
};
