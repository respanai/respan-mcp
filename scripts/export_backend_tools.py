#!/usr/bin/env python3
"""Export the backend's customer tool catalog to lib/generated/backend-tools.json.

The in-product agent's tools are defined in respan-backend
(utils/mcp/tools/*, exposed to customers through
utils.mcp.tool_bridge.register_tools). This copies each tool's name,
description and input schema verbatim, so the tools this server implements on
top of them describe themselves exactly as the agent's do. Only the contract
is exported; the HTTP calls are written by hand in lib/.

Run from a backend checkout with its virtualenv:

    cd <respan-backend>
    ./.venv/bin/python <respan-mcp>/scripts/export_backend_tools.py \
        --out <respan-mcp>/lib/generated/backend-tools.json

The tool registry never touches Django's database or settings, but two of its
imports pull in modules that do, so they are stubbed for this export instead of
configuring a full Django environment.
"""

import json
import os
import re
import sys
import types

sys.path.insert(0, os.getcwd())

_psycogreen = types.ModuleType("psycogreen")
_psycogreen_gevent = types.ModuleType("psycogreen.gevent")
_psycogreen_gevent.patch_psycopg = lambda: None
sys.modules["psycogreen"] = _psycogreen
sys.modules["psycogreen.gevent"] = _psycogreen_gevent
_exceptions = types.ModuleType("utils.exceptions")
_exceptions.extract_http_error_detail = lambda *args, **kwargs: ""
sys.modules["utils.exceptions"] = _exceptions

from utils.mcp.tools.core import TOOL_ACTIVITY_PARAM_KEY  # noqa: E402
from utils.mcp.tool_bridge import (  # noqa: E402
    AGENT_READ_ONLY_TOOLS,
    AGENT_SAFE_DOMAINS,
    AGENT_SAFE_EXCLUDED_TOOL_NAMES,
    register_tools,
)

OUT_PATH = "lib/generated/backend-tools.json"
if "--out" in sys.argv:
    OUT_PATH = sys.argv[sys.argv.index("--out") + 1]

# The agent-only activity label: it drives an in-product UI affordance and is
# never sent upstream.
ACTIVITY = TOOL_ACTIVITY_PARAM_KEY

# Descriptions are written for an internal registry. This repository and the
# endpoint it serves are public, so sentences naming internal paths or
# staff-only behavior are dropped, and the export fails if any survive.
INTERNAL_PATTERNS = (
    re.compile(r"\b[\w.-]+/[\w./-]*\.(?:md|py)\b"),
    re.compile(r"superadmin", re.IGNORECASE),
    re.compile(r"\bstaff[- _]only\b", re.IGNORECASE),
)
# Tools of the deleted admin MCP server (respan-backend #14375) whose views
# still scope a customer to their own project or workspace (membership and role
# checked server-side). Their definitions no longer exist in the backend, so the
# previous export's entries are carried forward verbatim. name -> read-only.
ADMIN_CUSTOMER_TOOLS = {
    "workspace_get": True,
    "workspace_list": True,
    "workspace_member_list": True,
    "workspace_project_list": True,
    "workspace_billing_get": True,
    "workspace_billing_breakdown_get": True,
    "workspace_credit_transaction_list": True,
    "workspace_limit_get": True,
    "workspace_subscription_list": True,
    "workspace_member_invite": False,
    "workspace_member_remove": False,
    "workspace_project_access_grant": False,
    "workspace_project_access_update": False,
    "workspace_project_access_revoke": False,
    "workspace_update": False,
    "join_request_list": True,
    "join_request_approve": False,
    "join_request_deny": False,
    "limit_policy_delete": False,
    "integration_create": False,
    "integration_update": False,
    "integration_activate": False,
    "integration_deactivate": False,
    "integration_delete": False,
    "foundation_model_get": True,
    "foundation_model_list": True,
    "behavior_guardrail_settings_update": False,
    "behavior_verdict_update": False,
}
# The agent loads tools on demand through tool_search; no client of this
# server has it, so instructions to call it cannot be followed here.
DANGLING_PATTERNS = (re.compile(r"\btool_search\b"),)

# Prices are `pricing` out; no description names a price column.
PRICE_COLUMN_EXAMPLES = re.compile(r", 'input_cost'(?=\))")

# The in-product agent's executor turns these tools' responses into a chart
# the chat draws; this server returns the endpoint's response as it is. Each
# sentence about the drawn chart is replaced by one about that response, and
# the export fails when a sentence is no longer found, so a reworded backend
# description is never exported half-rewritten.
CHAT_CHART_REWRITES = {
    "metric_chart_get": (
        (
            re.compile(r"Get one metric over time as a chart\."),
            "Get one metric over time, one series per model, API key, user or deployment.",
        ),
        (
            re.compile(r"Response data is a chart payload .*? renders as a real chart\."),
            'Response is {"<metric>": [{"date_group": <bucket start, ISO>, "<series>": <value|null>, ...}]}: '
            "one row per time bucket, one key per series.",
        ),
        (re.compile(r"The numbers are already shown to the user: [^.]*\."), ""),
        (re.compile(r"A null y is a bucket"), "A null is a bucket"),
        (re.compile(r"Long windows are downsampled and only the largest series are kept\."), ""),
    ),
}


def rewrite_chat_chart(name, text):
    for pattern, replacement in CHAT_CHART_REWRITES.get(name, ()):
        if not pattern.search(text):
            raise SystemExit(f"refusing to export, {name}: chart sentence not found: {pattern.pattern}")
        text = pattern.sub(replacement, text)
    return text


def scrub(text):
    if not text:
        return text
    sentences = re.split(r"(?<=[.!?])\s+|\n", text)
    kept = [
        sentence
        for sentence in sentences
        if not any(p.search(sentence) for p in INTERNAL_PATTERNS + DANGLING_PATTERNS)
    ]
    cleaned = " ".join(sentence.strip() for sentence in kept if sentence.strip())
    cleaned = PRICE_COLUMN_EXAMPLES.sub("", cleaned)
    return re.sub(r"\s{2,}", " ", cleaned).strip()


def scrub_schema(node):
    if isinstance(node, dict):
        return {
            key: scrub(value) if key == "description" and isinstance(value, str) else scrub_schema(value)
            for key, value in node.items()
        }
    if isinstance(node, list):
        return [scrub_schema(item) for item in node]
    return node


tools, _ = register_tools(sorted(AGENT_SAFE_DOMAINS, key=str), client=None)
exported = []
for tool in sorted(tools, key=lambda t: t["function"]["name"]):
    function = tool["function"]
    # Tools the customer-facing agent never loads (legacy Experiments' writes).
    if function["name"] in AGENT_SAFE_EXCLUDED_TOOL_NAMES:
        continue
    schema = json.loads(json.dumps(function["parameters"]))
    schema.get("properties", {}).pop(ACTIVITY, None)
    if ACTIVITY in schema.get("required", []):
        schema["required"] = [key for key in schema["required"] if key != ACTIVITY]
    exported.append(
        {
            "name": function["name"],
            "description": scrub(rewrite_chat_chart(function["name"], function["description"])),
            "inputSchema": scrub_schema(schema),
            "readOnly": function["name"] in AGENT_READ_ONLY_TOOLS,
        }
    )

registered = {tool["name"] for tool in exported}
try:
    with open(OUT_PATH) as handle:
        previous = {tool["name"]: tool for tool in json.load(handle)["tools"]}
except FileNotFoundError:
    previous = {}
missing = sorted(name for name in ADMIN_CUSTOMER_TOOLS if name not in registered and name not in previous)
if missing:
    raise SystemExit("refusing to export, no previous entry to carry forward: " + ", ".join(missing))
for name, read_only in ADMIN_CUSTOMER_TOOLS.items():
    if name not in registered:
        exported.append({**previous[name], "readOnly": read_only})
exported.sort(key=lambda tool: tool["name"])

blob = json.dumps({"tools": exported}, indent=1, ensure_ascii=False)
offenders = sorted({m.group(0) for p in INTERNAL_PATTERNS for m in p.finditer(blob)})
if offenders:
    raise SystemExit("refusing to export, internal references present: " + ", ".join(offenders))

with open(OUT_PATH, "w") as handle:
    handle.write(blob + "\n")
print(f"exported {len(exported)} tools ({sum(t['readOnly'] for t in exported)} read-only) to {OUT_PATH}")
