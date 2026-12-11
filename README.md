# DeepWiki MCP + Cloudflare Code Mode

Converts the free DeepWiki MCP server (no auth) into a Code Mode agent and
lets you A/B it against classic tool calling.

## Run
Requires Node 22+ (ai@7, @ai-sdk/anthropic@4 and wrangler need it).

    npm install
    npx wrangler secret put ANTHROPIC_API_KEY   # or .dev.vars for local
    npm run dev                                 # http://localhost:8787
    ./scripts/compare.sh                        # classic vs codemode

## Call it
    curl -X POST http://localhost:8787/agents/deep-wiki-agent/default \
      -H 'content-type: application/json' \
      -d '{"mode":"codemode","question":"What does cloudflare/agents use for MCP transport?"}'

Response: { mode, answer, ms, modelSteps, usage, toolCalls }.
In codemode, toolCalls[].input.code is the program the model wrote.

## Notes
- Check `GET .../tools` for the exact tool names; DeepWiki has renamed tools
  before (ask_question vs ask_wiki_question). Code Mode reads whatever the
  server advertises, so nothing is hardcoded.
- Set MODEL in wrangler.jsonc to any Anthropic model id you have access to.
- Worker Loader (Dynamic Workers) must be enabled on your account.
