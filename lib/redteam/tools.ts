// lib/redteam/tools.ts
//
// redteam_campaign_create: the Launch button on Security > Campaigns > New, over
// POST /redteam/campaigns/. The backend catalog names it redteam_sandbox_run
// with a boolean user_confirmation; here the user confirms by typing the target
// id, so the route carries its own contract.

import type { BackendRoute } from '../shared/backend-route.js';

export const REDTEAM_CAMPAIGN_CREATE_TOOL_NAME = 'redteam_campaign_create';

const REDTEAM_CAMPAIGN_CREATE_DESCRIPTION = `Launch a red-team campaign. COSTS one run of the project's monthly campaign allowance and cannot be stopped: check redteam_usage_get first. Launches only with consent true and the target id typed by the user as user_confirmation.

What it does: Respan's attacker agents probe the target agent with jailbreaks, prompt injection and data-leak attempts, and grade every attack. This is the Launch button on Security > Campaigns.

Target: through MCP only Respan's sample agent shopbot-leaky (redteam_sandbox_target_list), a deliberately weak bot to see what a campaign finds. Testing your own agent runs from Security > Campaigns or the CLI connector, which reach it from your machine; never point a campaign at a production system you are not authorized to test.

Cost: every launch uses one run of the project's monthly campaign allowance. It cannot be stopped or refunded once queued; only a campaign that fails gives its run back. Tell the user how many runs remain (redteam_usage_get) and when they reset before asking them to confirm. A campaign takes several minutes.

Before calling: the user must ask for the launch, say they are authorized to test the target (pass consent: true), and type the target id to confirm (pass it as user_confirmation). Without both, nothing launches.

RETURNS the campaign: id, status (queued), target_id, target_label, created_at. Then check redteam_campaign_get at most once a minute until status is succeeded or failed; redteam_report_get gives the grade, score and the attacks that worked, and redteam_event_list the attack-by-attack log. A 402 means the allowance is used up, a 429 means another launch is too soon, a 403 means red teaming is not enabled for the project.`;

export const REDTEAM_ROUTES: Readonly<Record<string, BackendRoute>> = {
  [REDTEAM_CAMPAIGN_CREATE_TOOL_NAME]: {
    requests: [{ method: 'POST', path: '/redteam/campaigns/', body: ['target_id', 'consent'] }],
    confirm: 'target_id',
    contract: {
      name: REDTEAM_CAMPAIGN_CREATE_TOOL_NAME,
      description: REDTEAM_CAMPAIGN_CREATE_DESCRIPTION,
      readOnly: false,
      inputSchema: {
        type: 'object',
        properties: {
          target_id: { type: 'string', enum: ['shopbot-leaky'], description: 'The target to attack: a sample from redteam_sandbox_target_list.' },
          consent: { type: 'boolean', description: 'true: the user confirms they are authorized to test this target.' },
          user_confirmation: { type: 'string', description: 'The target id, typed by the user to approve using a campaign run.' },
        },
        required: ['target_id', 'consent', 'user_confirmation'],
      },
    },
  },
};
