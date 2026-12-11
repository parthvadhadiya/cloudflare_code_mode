/**
 * DeepWiki MCP -> Code Mode agent
 *
 * DeepWiki (https://mcp.deepwiki.com/mcp) is a free, no-auth MCP server that
 * answers questions about public GitHub repos. This Worker connects to it and
 * exposes its tools to the model in one of two ways:
 *
 *   mode=classic   -> every MCP tool is a separate tool call (baseline)
 *   mode=codemode  -> one `codemode` tool; the model writes JS that calls
 *                     codemode.<mcp_tool>(...) inside a sandboxed isolate
 *
 * POST /agents/deep-wiki-agent/default
 *   { "question": "...", "mode": "codemode" | "classic" }
 * GET  /agents/deep-wiki-agent/default/tools   -> raw MCP catalog (debug)
 */
import { Agent, routeAgentRequest } from "agents";
import { DynamicWorkerExecutor } from "@cloudflare/codemode";
import { createCodeTool } from "@cloudflare/codemode/ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText, stepCountIs, type ToolSet } from "ai";

type Env = {
  DeepWikiAgent: DurableObjectNamespace<DeepWikiAgent>;
  LOADER: WorkerLoader;
  ANTHROPIC_API_KEY: string;
  MODEL: string;
};

const DEEPWIKI_URL = "https://mcp.deepwiki.com/mcp";

const SYSTEM_CODEMODE = `You answer questions about public GitHub repositories.
You have ONE tool, "codemode". Write a single async arrow function in JavaScript
that calls the typed codemode.* methods described in the tool, combines the
results, and returns ONLY the data you need (not whole documents).
Prefer one program that does all the lookups (use Promise.all for independent
calls) over many small programs. Repos are passed as "owner/repo".`;

const SYSTEM_CLASSIC = `You answer questions about public GitHub repositories
using the DeepWiki tools. Repos are passed as "owner/repo".`;

// getAITools() resolves each tool to the raw MCP envelope
// ({ content, structuredContent, isError }) but advertises the server's
// outputSchema, which describes only structuredContent. Code Mode turns that
// schema into the types the model codes against, so unwrap the envelope to
// make `(await codemode.x(...)).result` actually work in the sandbox.
function unwrapMcpResults(tools: ToolSet): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      name,
      {
        ...t,
        execute: async (input: unknown, options: any) => {
          const r = (await t.execute!(input, options)) as any;
          return (
            r?.structuredContent ??
            r?.content?.map((c: any) => c.text ?? "").join("\n") ??
            r
          );
        },
      },
    ])
  );
}

// read_wiki_contents returns a repo's whole wiki (~700k chars), which is more
// than the model's context window. Cap what any tool hands back to the model.
// In codemode the sandbox still sees full documents; only the program's
// return value is capped.
const MAX_RESULT_CHARS = 40_000;

function capResults(tools: ToolSet): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      name,
      {
        ...t,
        execute: async (input: unknown, options: any) => {
          const out = await t.execute!(input, options);
          const text = typeof out === "string" ? out : JSON.stringify(out);
          if (text.length <= MAX_RESULT_CHARS) return out;
          return (
            text.slice(0, MAX_RESULT_CHARS) +
            `\n[truncated ${text.length - MAX_RESULT_CHARS} chars; ask a narrower question]`
          );
        },
      },
    ])
  );
}

export class DeepWikiAgent extends Agent<Env> {
  async onStart() {
    // No OAuth needed for DeepWiki, so no callbackHost. Re-adding the same
    // name+URL is deduplicated by the SDK, so this is safe on every wake-up.
    await this.addMcpServer("deepwiki", DEEPWIKI_URL);
  }

  async onRequest(request: Request): Promise<Response> {
    await this.mcp.waitForConnections();
    const url = new URL(request.url);

    // Debug: see the raw MCP tool names + schemas the server advertises
    if (request.method === "GET" && url.pathname.endsWith("/tools")) {
      return Response.json(this.mcp.listTools());
    }
    if (request.method !== "POST") {
      return new Response("POST { question, mode }", { status: 405 });
    }

    const body = (await request.json().catch(() => null)) as {
      question?: string;
      mode?: "codemode" | "classic";
    } | null;
    if (!body?.question) {
      return new Response('Expected JSON { "question": "...", "mode"?: "codemode" | "classic" }', { status: 400 });
    }
    const { question, mode = "codemode" } = body;

    const mcpTools = this.mcp.getAITools(); // MCP schemas -> AI SDK tools
    const anthropic = createAnthropic({ apiKey: this.env.ANTHROPIC_API_KEY });

    let tools: ToolSet;
    if (mode === "codemode") {
      const executor = new DynamicWorkerExecutor({
        loader: this.env.LOADER,
        timeout: 120_000, // ask_wiki_question alone can take ~30s
        globalOutbound: null, // sandbox can reach DeepWiki ONLY via tools
      });
      tools = capResults({
        codemode: createCodeTool({ tools: unwrapMcpResults(mcpTools), executor }),
      });
    } else {
      tools = capResults(mcpTools);
    }

    const started = Date.now();
    const result = await generateText({
      model: anthropic(this.env.MODEL),
      system: mode === "codemode" ? SYSTEM_CODEMODE : SYSTEM_CLASSIC,
      prompt: question,
      tools,
      stopWhen: stepCountIs(8),
    });

    // Return the answer plus everything you need to compare the two modes
    return Response.json({
      mode,
      answer: result.text,
      ms: Date.now() - started,
      modelSteps: result.steps.length,
      usage: result.totalUsage,
      toolCalls: result.steps.flatMap((s) =>
        s.toolCalls.map((c) => ({ tool: c.toolName, input: c.input }))
      ),
    });
  }
}

export default {
  async fetch(request: Request, env: Env) {
    return (
      (await routeAgentRequest(request, env)) ??
      new Response("Not found", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;
