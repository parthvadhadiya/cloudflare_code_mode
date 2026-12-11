#!/usr/bin/env bash
# Usage: ./scripts/compare.sh [base_url]
# Runs the same question in classic and codemode and prints token usage.
BASE="${1:-http://localhost:8787}"
EP="$BASE/agents/deep-wiki-agent/default"
Q='Compare how cloudflare/agents and modelcontextprotocol/typescript-sdk handle MCP transports. For each repo list the transports supported and the file or module where they live. Keep it under 150 words.'

echo "== Tool catalog =="
curl -s "$EP/tools" | head -c 800; echo; echo

for MODE in classic codemode; do
  echo "== $MODE =="
  curl -s -X POST "$EP" \
    -H 'content-type: application/json' \
    -d "{\"mode\":\"$MODE\",\"question\":\"$Q\"}" \
  | jq '{mode, ms, modelSteps, usage, toolCalls: [.toolCalls[] | .tool]}'
  echo
done
