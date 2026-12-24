// test/harness-matrix.test.mjs — 每个已支持 harness 的请求形状一条夹具。
//
// 这个套件存在的理由：2026-11-04 Claude Code 的压缩掉到 0%，29 个套件全绿。
// 原因是 ccr 的取回门控只查 body.tools，而 Claude Code 新版本把 MCP 工具放进
// ToolSearch 延迟清单，名字只出现在 system prompt 里。门控静默变成
// no_retrieve_tool，没有任何测试形状覆盖它。
//
// 规矩：新增一个 harness / 客户端大版本升级 → 先在这里加一条夹具，再改代码。
// 夹具必须同时断言：判定模式、能否压缩、以及 marker 是否可兑现（取回提示存在）。

import { check } from "./helpers.mjs"
import { runPipeline, clone } from "../pipeline.js"
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { applyCcr, detectRetrieveCapability, makeStore } from "../engines/ccr/index.js"
import { createPersistentCcrStore } from "../ccr-store-file.js"
import { callerSupportsDirectRetrieve } from "../harness.js"
import { conversationView } from "../adapter.js"
import * as dedup from "../engines/session-dedup.js"

export const name = "harness-matrix"

// ≥2048 字节、≥600 字符，ccr 的默认阈值内。
const BIG = "alpha beta gamma delta epsilon zeta\n".repeat(120)
const RETRIEVE = "omniroute_ccr_retrieve"

// Codex 的工具搜索：官方契约把已加载的清单挂在根 input 的 tool_search_output 上，
// 加载出来的 MCP 工具用 type:namespace 包一层。正文里贴同样的 JSON 不算契约。
const CODEX_LOADED_CCR = {
  type: "tool_search_output",
  execution: "client",
  status: "completed",
  call_id: "call_loaded_ccr",
  tools: [
    { type: "namespace", name: "mcp__ccr_retrieve", tools: [{ type: "function", name: RETRIEVE }] },
  ],
}

function contentBody(protocol) {
  if (protocol === "responses") {
    return {
      model: "m",
      input: [
        { role: "user", content: [{ type: "input_text", text: BIG }] },
        { role: "assistant", content: [{ type: "output_text", text: "ok" }] },
        { role: "user", content: [{ type: "input_text", text: BIG }] },
      ],
    }
  }
  if (protocol === "gemini") {
    return {
      model: "m",
      contents: [
        { role: "user", parts: [{ text: BIG }] },
        { role: "model", parts: [{ text: "ok" }] },
        { role: "user", parts: [{ text: BIG }] },
      ],
    }
  }
  return {
    model: "m",
    messages: [
      { role: "user", content: BIG },
      { role: "assistant", content: "ok" },
      { role: "user", content: BIG },
    ],
  }
}

// Claude Code 2.1.3xx 的真实形状：tools[] 里只有常驻工具，MCP 工具在 system 的
// 延迟清单里逐行列出。captures/2026-11-04 的 system 段就是这个结构。
const DEFERRED_SYSTEM = `You are Claude Code, Anthropic's official CLI for Claude.

The following deferred tools are now available via ToolSearch. Their schemas are NOT loaded — calling them directly will fail. Use ToolSearch with query "select:<name>" to load them.

ToolSearch
Read
Edit
Bash
mcp__ccr-retrieve__omniroute_ccr_retrieve
mcp__context7__query-docs`

// Codex 原生 ToolSearch 的命名空间摘要：只列 server 名，不列工具全名。
// 2026-12-05 的真实 developer 消息里就是这一行，旧门控判 none。
const CODEX_NAMESPACE_SUMMARY = `Deferred tool namespaces:
- mcp__artifact_session: Use this first-party JavaScript tool for persistent spreadsheet and presentation authoring.
- mcp__magpie: Tools of ccr-retrieve, exa (Web search and code search built for agents), rea (REA provides reverse-engineering tools for local artifacts).
- mcp__node_repl: Use \`js\` for \`node_repl\` execution with persistent, redeclarable top-level bindings.`

const CODEX_QUALIFIED_RETRIEVE = "mcp__magpie__ccr_retrieve__omniroute_ccr_retrieve"
const CODEX_STANDALONE_SUMMARY = "Deferred tool namespaces:\n- mcp__ccr_retrieve"
const CODEX_STANDALONE_RETRIEVE = "mcp__ccr_retrieve__omniroute_ccr_retrieve"

function codexSummaryBody(text, role = "developer") {
  const body = contentBody("responses")
  body.input.unshift({ type: "message", role, content: [{ type: "input_text", text }] })
  return body
}

function codexStandaloneBody(text = CODEX_STANDALONE_SUMMARY, role = "developer") {
  const body = codexSummaryBody(text, role)
  body.tools = [{ type: "tool_search", execution: "client" }]
  return body
}

function codexStandaloneIncrementalBody(role = "developer") {
  const body = codexSummaryBody(CODEX_STANDALONE_SUMMARY)
  body.input.unshift({
    type: "additional_tools", role,
    tools: [{ type: "namespace", name: "mcp__fixtures", tools: [{ type: "function", name: "health" }] }],
  })
  return body
}

function codexEagerIncrementalBody(role = "developer") {
  const body = contentBody("responses")
  body.input.unshift({
    type: "additional_tools", role,
    tools: [{ type: "namespace", name: "mcp__ccr_retrieve", tools: [{ type: "function", name: RETRIEVE }] }],
  })
  return body
}

// Synthetic lazy-MCP contract: installed Antigravity exposes call_mcp_tool and
// caches this schema under mcp/ccr-retrieve/; live captures currently omit it.
const ANTIGRAVITY_SYSTEM = `<mcp_servers>
## context7
- query_docs
## ccr-retrieve
- omniroute_ccr_retrieve
</mcp_servers>`
// Real agy CLI 2026-11-26 system contract: single-# server headings, Eager/Lazy
// groups, bare tool names; call_mcp_tool schema has Arguments without type:object.
const AGY_LIVE_SYSTEM = `<mcp_servers>
Each MCP server has a directory \`<appDataDir>\\mcp\\<serverName>\` containing tool schemas.
The following MCP servers and their available tools are listed below, following this format:
\`\`\`
# <serverName>
Eager:
<toolName>
Lazy:
<toolName>
\`\`\`
# bilibili
Lazy:
bilibili_search
bilibili_video_info
# ccr-retrieve
Lazy:
omniroute_ccr_retrieve
# chrome-devtools
Lazy:
click
close_page
# context7
Lazy:
resolve-library-id
query-docs
</mcp_servers>`
const AGY_LIVE_CALLER = {
  name: "call_mcp_tool",
  description: "Call a lazy-loaded MCP tool. Read the tool's schema file to understand the tool's arguments and usage.",
  parameters: { $schema: "https://json-schema.org/draft/2020-12/schema", properties: { ServerName: { type: "string", description: "Name of the MCP server." }, ToolName: { type: "string", description: "Name of the tool to call." }, Arguments: { description: "Arguments to pass to the tool." } }, additionalProperties: false, type: "object", required: ["ServerName", "ToolName", "Arguments"] },
}
const AGY_LIVE_GEMINI_JSON_SCHEMA_CALLER = {
  name: "call_mcp_tool",
  description: "Call a lazy-loaded MCP tool. Read the tool's schema file to understand the tool's arguments and usage.",
  parametersJsonSchema: { $schema: "https://json-schema.org/draft/2020-12/schema", properties: { ServerName: { type: "string", description: "Name of the MCP server." }, ToolName: { type: "string", description: "Name of the tool to call." }, Arguments: { description: "Arguments to pass to the tool." } }, additionalProperties: false, type: "object", required: ["ServerName", "ToolName", "Arguments"] },
}
const AGY_LIVE_GEMINI_UPPERCASE_CALLER = {
  name: "call_mcp_tool",
  description: "Call a lazy-loaded MCP tool.",
  parameters: { type: "OBJECT", properties: { ServerName: { type: "STRING" }, ToolName: { type: "STRING" }, Arguments: { type: "OBJECT" } }, required: ["ServerName", "ToolName", "Arguments"] },
}
const AGY_BAD_ARGS_JSON_SCHEMA_CALLER = {
  name: "call_mcp_tool",
  parametersJsonSchema: { type: "object", properties: { ServerName: { type: "string" }, ToolName: { type: "string" }, Arguments: { type: "string" } }, required: ["ServerName", "ToolName", "Arguments"] },
}
function agyLiveContract(text = AGY_LIVE_SYSTEM, tools = [AGY_LIVE_CALLER]) {
  const body = contentBody("chat")
  body.messages.unshift({ role: "system", content: text })
  body.tools = tools
  return body
}
const MCP_CALLER = {
  type: "function",
  function: {
    name: "call_mcp_tool",
    parameters: { type: "object", properties: { ServerName: { type: "string" }, ToolName: { type: "string" }, Arguments: { type: "object" } }, required: ["ServerName", "ToolName", "Arguments"] },
  },
}
function agyGeminiContract(text = AGY_LIVE_SYSTEM, tools = [{ functionDeclarations: [AGY_LIVE_CALLER] }]) {
  return {
    ...contentBody("gemini"),
    systemInstruction: { parts: [{ text: "You are Antigravity, a powerful agentic AI assistant designed by the Google Deepmind team." }, { text }] },
    tools,
  }
}
function antigravityContract(text = ANTIGRAVITY_SYSTEM, role = "system", tools = [MCP_CALLER]) {
  const body = contentBody("chat")
  body.messages.unshift({ role, content: text })
  body.tools = tools
  return body
}

function fixture(name, body, agent, expected, protocol, expectedTool) {
  return { name, body, agent, expected, protocol, expectedTool }
}

const FIXTURES = [
  fixture("codex Responses Lite advertises CCR in additional_tools",
    codexEagerIncrementalBody(), "codex", "direct", "responses", CODEX_STANDALONE_RETRIEVE),
  fixture("codex ignores a user-role additional_tools item",
    codexEagerIncrementalBody("user"), "codex", "none", "responses"),
  fixture("codex ignores another client's additional_tools item",
    codexEagerIncrementalBody(), "Bun", "none", "responses"),
  fixture("codex cannot call a declared tool when tool_choice is none",
    { ...codexEagerIncrementalBody(), tools: CODEX_LOADED_CCR.tools, tool_choice: "none" },
    "codex", "none", "responses"),
  fixture("anthropic cannot call a deferred tool when tool_choice is none",
    { ...contentBody("anthropic"), system: DEFERRED_SYSTEM, tool_choice: { type: "none" } },
    "claude", "none", "anthropic"),
  fixture("codex cannot call CCR when a different function is forced",
    { ...contentBody("responses"), tools: CODEX_LOADED_CCR.tools, tool_choice: { type: "function", name: "unrelated" } },
    "codex", "none", "responses"),
  fixture("codex cannot call CCR through a restricted MCP server",
    { ...contentBody("responses"), tools: [{ type: "mcp", server_label: "ccr-retrieve", allowed_tools: ["unrelated"] }] },
    "codex", "none", "responses"),
  fixture("gemini NONE blocks function calls even when the CCR schema is present",
    { ...agyGeminiContract(), toolConfig: { functionCallingConfig: { mode: "NONE" } } },
    "agy", "none", "gemini"),
  fixture(
    "claude-direct (tools[].name)",
    {
      ...contentBody("anthropic"),
      tools: [{ name: "mcp__ccr-retrieve__omniroute_ccr_retrieve" }],
    },
    "claude",
    "direct",
    "anthropic"
  ),
  fixture(
    "claude-deferred (ToolSearch 清单)",
    {
      ...contentBody("anthropic"),
      system: DEFERRED_SYSTEM,
      tools: [{ name: "ToolSearch" }, { name: "Read" }, { name: "Edit" }, { name: "Bash" }],
    },
    "claude",
    "deferred",
    "anthropic"
  ),
  fixture(
    "claude-deferred, system 是 [{type:text}] 块",
    {
      ...contentBody("anthropic"),
      system: [{ type: "text", text: "You are Claude Code." }, { type: "text", text: DEFERRED_SYSTEM }],
      tools: [{ name: "ToolSearch" }],
    },
    "claude",
    "deferred",
    "anthropic"
  ),
  fixture(
    "omp (chat function.name=eval)",
    { ...contentBody("chat"), tools: [{ type: "function", function: { name: "eval" } }] },
    "omp",
    "indirect",
    "chat"
  ),
  fixture(
    "pi (chat function.name=eval)",
    { ...contentBody("chat"), tools: [{ type: "function", function: { name: "eval" } }] },
    "pi",
    "indirect",
    "chat"
  ),
  fixture(
    "opencode (execute)",
    { ...contentBody("chat"), tools: [{ type: "function", function: { name: "execute" } }] },
    "opencode",
    "indirect",
    "chat"
  ),
  fixture(
    "codex (shell tool without declared retrieve)",
    { ...contentBody("responses"), tools: [{ type: "function", name: "exec_command" }] },
    "codex",
    "none",
    "responses"
  ),
  fixture(
    "codex (responses type:mcp server_label)",
    { ...contentBody("responses"), tools: [{ type: "mcp", server_label: "ccr-retrieve" }] },
    "codex",
    "direct",
    "responses"
  ),
  fixture(
    "Copilot/OpenAI (单下划线命名空间)",
    {
      ...contentBody("chat"),
      tools: [{ type: "function", function: { name: "mcp__ccr-retrieve_omniroute_ccr_retrieve" } }],
    },
    "OpenAI",
    "direct",
    "chat"
  ),
  fixture(
    "连字符命名空间",
    {
      ...contentBody("chat"),
      tools: [{ type: "function", function: { name: "ccr-retrieve-omniroute_ccr_retrieve" } }],
    },
    "unknown",
    "direct",
    "chat"
  ),
  fixture(
    "gemini (原生 functionDeclarations)",
    { ...contentBody("gemini"), tools: [{ functionDeclarations: [{ name: RETRIEVE }] }] },
    "gemini",
    "direct",
    "gemini"
  ),
  fixture(
    "gemini (顶层 name)",
    { ...contentBody("gemini"), tools: [{ name: RETRIEVE }] },
    "gemini",
    "direct",
    "gemini"
  ),
  fixture(
    "hindsight（无工具声明）",
    contentBody("chat"),
    "hindsight",
    "none",
    "chat"
  ),
  fixture(
    "未知 agent + 未知工具",
    { ...contentBody("chat"), tools: [{ type: "function", function: { name: "lookup" } }] },
    "unknown",
    "none",
    "chat"
  ),
  fixture(
    "codex (tools[] 的 namespace 包 retrieve)",
    {
      ...contentBody("responses"),
      tools: [
        { type: "namespace", name: "mcp__ccr_retrieve", tools: [{ type: "function", name: RETRIEVE }] },
      ],
    },
    "codex",
    "direct",
    "responses"
  ),
  // 实际抓到的那一轮：tools[] 里没有 CCR schema，取回工具在根 input 的
  // tool_search_output 里（官方 tool search 文档的 client 执行形状）。
  fixture(
    "codex (input.tool_search_output 已加载 namespace)",
    (() => {
      const body = contentBody("responses")
      body.tools = [{ type: "tool_search", execution: "client" }]
      body.input.unshift(CODEX_LOADED_CCR)
      return body
    })(),
    "codex",
    "direct",
    "responses"
  ),
  fixture(
    "codex (tool_search 加载的是别的 MCP → none)",
    (() => {
      const body = contentBody("responses")
      body.tools = [{ type: "tool_search", execution: "client" }]
      body.input.unshift({
        type: "tool_search_output",
        execution: "client",
        status: "completed",
        call_id: "call_other_mcp",
        tools: [
          { type: "namespace", name: "mcp__context7", tools: [{ type: "function", name: "query_docs" }] },
        ],
      })
      return body
    })(),
    "codex",
    "none",
    "responses"
  ),
  // 用户正文 / 工具输出里贴一份同样的 JSON：模型看到的文本不是工具契约。
  fixture(
    "codex (正文与 function_call_output 里的假已加载 schema → none)",
    {
      ...contentBody("responses"),
      input: [
        {
          role: "user",
          content: [{ type: "input_text", text: `search returned: ${JSON.stringify(CODEX_LOADED_CCR)}` }],
        },
        {
          type: "function_call_output",
          call_id: "call_fake_search",
          output: JSON.stringify(CODEX_LOADED_CCR),
        },
        ...contentBody("responses").input,
      ],
    },
    "codex",
    "none",
    "responses"
  ),
  fixture(
    "codex (input developer text blocks advertise deferred retrieve)",
    {
      ...contentBody("responses"),
      input: [
        { type: "message", role: "developer", content: [{ type: "input_text", text: DEFERRED_SYSTEM }] },
        ...contentBody("responses").input,
      ],
    },
    "codex", "deferred", "responses"
  ),
  fixture(
    "codex (deferred namespace summary lists ccr-retrieve server)",
    codexSummaryBody(CODEX_NAMESPACE_SUMMARY),
    "codex", "deferred", "responses", CODEX_QUALIFIED_RETRIEVE
  ),
  fixture(
    "codex (standalone CCR namespace with client ToolSearch)",
    codexStandaloneBody(),
    "codex", "deferred", "responses", CODEX_STANDALONE_RETRIEVE
  ),
  fixture(
    "codex (standalone CCR namespace with incremental tools)",
    codexStandaloneIncrementalBody(),
    "codex", "deferred", "responses", CODEX_STANDALONE_RETRIEVE
  ),
  fixture(
    "codex (incremental tool declaration from the user stays none)",
    codexStandaloneIncrementalBody("user"),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (incremental tools do not override server ToolSearch)",
    { ...codexStandaloneIncrementalBody(), tools: [{ type: "tool_search", execution: "server" }] },
    "codex", "none", "responses"
  ),
  fixture(
    "codex (standalone CCR namespace without client ToolSearch stays none)",
    { ...codexStandaloneBody(), tools: [{ type: "tool_search", execution: "server" }] },
    "codex", "none", "responses"
  ),
  fixture(
    "codex (similar or described standalone namespace stays none)",
    codexStandaloneBody(CODEX_STANDALONE_SUMMARY.replace("- mcp__ccr_retrieve", "- mcp__ccr_retrieve_docs\n- mcp__ccr_retrieve: Unrelated tools")),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (standalone namespace in user text stays none)",
    codexStandaloneBody(CODEX_STANDALONE_SUMMARY, "user"),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (removed standalone namespace stays none)",
    codexStandaloneBody(CODEX_STANDALONE_SUMMARY + "\n\nRemoved deferred tool namespaces:\n- mcp__ccr_retrieve"),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (truncated standalone summary stays none)",
    codexStandaloneBody(CODEX_STANDALONE_SUMMARY + "\n... 2 additional namespaces omitted."),
    "codex", "none", "responses"
  ),
  fixture(
    "t3code (standalone Codex namespace stays none)",
    codexStandaloneBody(),
    "t3code", "none", "responses"
  ),
  fixture(
    "codex (deferred namespace summary without ccr-retrieve stays none)",
    codexSummaryBody(CODEX_NAMESPACE_SUMMARY.replace("Tools of ccr-retrieve, exa", "Tools of exa")),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (CCR server follows a description with commas)",
    codexSummaryBody("Deferred tool namespaces:\n- mcp__magpie: Tools of exa (Search (web, code), index), ccr-retrieve"),
    "codex", "deferred", "responses", CODEX_QUALIFIED_RETRIEVE
  ),
  fixture(
    "codex (similar server name stays none)",
    codexSummaryBody("Deferred tool namespaces:\n- mcp__magpie: Tools of ccr-retrieve.status (Health)"),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (CCR mentioned in a different server description stays none)",
    codexSummaryBody("Deferred tool namespaces:\n- mcp__magpie: Tools of exa (Indexes docs, ccr-retrieve, and notes)"),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (namespace row outside the section stays none)",
    codexSummaryBody("Deferred tool namespaces:\n- mcp__context7: Library documentation\n\nExamples:\n- mcp__magpie: Tools of ccr-retrieve"),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (namespace summary in user text stays none)",
    codexSummaryBody(CODEX_NAMESPACE_SUMMARY, "user"),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (namespace removed after the initial summary stays none)",
    (() => {
      const body = codexSummaryBody(CODEX_NAMESPACE_SUMMARY)
      body.input.splice(1, 0, {
        type: "message", role: "developer", content: [{
          type: "input_text",
          text: "Removed deferred tool namespaces:\n- mcp__magpie: Tools of ccr-retrieve\nNo deferred tool namespaces remain.",
        }],
      })
      return body
    })(),
    "codex", "none", "responses"
  ),
  fixture(
    "codex (namespace update without CCR supersedes the initial summary)",
    (() => {
      const body = codexSummaryBody(CODEX_NAMESPACE_SUMMARY)
      body.input.splice(1, 0, {
        type: "message", role: "developer", content: [{
          type: "input_text",
          text: "Added deferred tool namespaces:\n- mcp__magpie: Tools of exa (Search)",
        }],
      })
      return body
    })(),
    "codex", "none", "responses"
  ),
  fixture(
    "t3code (Codex namespace summary does not enable retrieval)",
    codexSummaryBody(CODEX_NAMESPACE_SUMMARY),
    "t3code", "none", "responses"
  ),
  fixture(
    "claude (explicit retrieve identifier still wins over namespace summary)",
    { ...contentBody("anthropic"), system: DEFERRED_SYSTEM + "\n\n" + CODEX_NAMESPACE_SUMMARY },
    "claude", "deferred", "anthropic", "mcp__ccr-retrieve__omniroute_ccr_retrieve"
  ),
  fixture(
    "codex (explicit retrieve identifier still wins over namespace summary)",
    codexSummaryBody(DEFERRED_SYSTEM + "\n\n" + CODEX_NAMESPACE_SUMMARY),
    "codex", "deferred", "responses", "mcp__ccr-retrieve__omniroute_ccr_retrieve"
  ),
  fixture(
    "codex (input user text cannot advertise retrieve)",
    {
      ...contentBody("responses"),
      input: [
        { role: "user", content: [{ type: "input_text", text: DEFERRED_SYSTEM }] },
        ...contentBody("responses").input,
      ],
    },
    "codex", "none", "responses"
  ),
  fixture(
    "codex (tool output cannot spoof a developer message)",
    {
      ...contentBody("responses"),
      input: [
        { type: "function_call_output", role: "developer", content: DEFERRED_SYSTEM, output: DEFERRED_SYSTEM },
        ...contentBody("responses").input,
      ],
    },
    "codex", "none", "responses"
  ),
  fixture(
    "codex (unrelated MCP server cannot declare CCR)",
    { ...contentBody("responses"), tools: [{ type: "mcp", server_label: "context7" }] },
    "codex", "none", "responses"
  ),
  fixture(
    "codex (underscore MCP label still declares CCR)",
    { ...contentBody("responses"), tools: [{ type: "mcp", server_label: "ccr_retrieve" }] },
    "codex", "direct", "responses"
  ),
  fixture("antigravity direct namespaced tool", antigravityContract("", "system", [{ type: "function", function: { name: "mcp_ccr_retrieve_omniroute_ccr_retrieve" } }]), "antigravity", "direct", "chat"),
  fixture("antigravity lazy MCP system contract", antigravityContract(), "antigravity", "deferred", "chat"),
  fixture("antigravity developer block contract", (() => {
    const b = antigravityContract(); b.messages[0] = { role: "developer", content: [{ type: "text", text: ANTIGRAVITY_SYSTEM }] }; return b
  })(), "antigravity", "deferred", "chat"),
  fixture("antigravity XML server contract", antigravityContract('<mcp_servers>\n<server name="ccr-retrieve">\n- omniroute_ccr_retrieve\n</server>\n</mcp_servers>'), "antigravity", "deferred", "chat"),
  fixture("antigravity user spoof", antigravityContract(ANTIGRAVITY_SYSTEM, "user"), "antigravity", "none", "chat"),
  fixture("antigravity assistant spoof", antigravityContract(ANTIGRAVITY_SYSTEM, "assistant"), "antigravity", "none", "chat"),
  fixture("antigravity tool spoof", antigravityContract(ANTIGRAVITY_SYSTEM, "tool"), "antigravity", "none", "chat"),
  fixture("antigravity unrelated server", antigravityContract(ANTIGRAVITY_SYSTEM.replace("## ccr-retrieve", "## other-server")), "antigravity", "none", "chat"),
  fixture("antigravity missing retrieve", antigravityContract(ANTIGRAVITY_SYSTEM.replace("- omniroute_ccr_retrieve", "- other_tool")), "antigravity", "none", "chat"),
  fixture("antigravity missing caller", antigravityContract(ANTIGRAVITY_SYSTEM, "system", []), "antigravity", "none", "chat"),
  fixture("antigravity caller mention is not a tool", antigravityContract(ANTIGRAVITY_SYSTEM + "\ncall_mcp_tool", "system", [{ name: "read_file" }]), "antigravity", "none", "chat"),
  fixture("antigravity bare retrieve mention", antigravityContract("call_mcp_tool can use omniroute_ccr_retrieve from ccr-retrieve"), "antigravity", "none", "chat"),
  fixture("antigravity sibling server cannot lend retrieve", antigravityContract("<mcp_servers>\n## ccr-retrieve\n- other_tool\n## context7\n- omniroute_ccr_retrieve\n</mcp_servers>"), "antigravity", "none", "chat"),
  fixture("antigravity wrong caller schema", antigravityContract(ANTIGRAVITY_SYSTEM, "system", [{ type: "function", function: { name: "call_mcp_tool", parameters: { type: "object", properties: { query: { type: "string" } } } } }]), "antigravity", "none", "chat"),
  fixture("antigravity unrelated server plus ToolSearch mention", antigravityContract("ToolSearch deferred tools\n" + ANTIGRAVITY_SYSTEM.replace("## ccr-retrieve", "## context7")), "antigravity", "none", "chat"),
  fixture("antigravity XML sibling cannot lend retrieve", antigravityContract('<mcp_servers>\n<server name="ccr-retrieve">\n- other_tool\n</server>\n<server name="context7">\n- omniroute_ccr_retrieve\n</server>\n</mcp_servers>'), "antigravity", "none", "chat"),
  fixture("antigravity nested fake XML server", antigravityContract('<mcp_servers><server name="context7"><server name="ccr-retrieve">\n- omniroute_ccr_retrieve\n</server></server></mcp_servers>'), "antigravity", "none", "chat"),
  fixture("antigravity heading inside unrelated XML", antigravityContract('<mcp_servers><server name="context7">\n## ccr-retrieve\n- omniroute_ccr_retrieve\n</server></mcp_servers>'), "antigravity", "none", "chat"),
  fixture("agy live single-# Lazy contract", agyLiveContract(), "agy", "deferred", "chat"),
  fixture("agy live contract labeled antigravity", agyLiveContract(), "antigravity", "deferred", "chat"),
  fixture("agy live missing retrieve", agyLiveContract(AGY_LIVE_SYSTEM.replace("omniroute_ccr_retrieve", "other_tool")), "agy", "none", "chat"),
  fixture("agy live retrieve under sibling server", agyLiveContract(AGY_LIVE_SYSTEM.replace("# ccr-retrieve\nLazy:\nomniroute_ccr_retrieve\n", "").replace("resolve-library-id", "omniroute_ccr_retrieve")), "agy", "none", "chat"),
  fixture("agy live eager retrieve also counts", agyLiveContract(AGY_LIVE_SYSTEM.replace("# ccr-retrieve\nLazy:", "# ccr-retrieve\nEager:")), "agy", "deferred", "chat"),
  // 2026-11-26 实机：agy 走 gemini 协议，契约在 systemInstruction，工具在 tools[].functionDeclarations。
  fixture("agy live gemini systemInstruction contract", agyGeminiContract(), "agy", "deferred", "gemini"),
  fixture("agy live gemini parametersJsonSchema contract (1.5.25)", agyGeminiContract(AGY_LIVE_SYSTEM, [{ functionDeclarations: [AGY_LIVE_GEMINI_JSON_SCHEMA_CALLER] }]), "agy", "deferred", "gemini"),
  fixture("agy live gemini uppercase proto schema contract", agyGeminiContract(AGY_LIVE_SYSTEM, [{ functionDeclarations: [AGY_LIVE_GEMINI_UPPERCASE_CALLER] }]), "agy", "deferred", "gemini"),
  fixture("agy gemini parametersJsonSchema rejects non-object Arguments", agyGeminiContract(AGY_LIVE_SYSTEM, [{ functionDeclarations: [AGY_BAD_ARGS_JSON_SCHEMA_CALLER] }]), "agy", "none", "gemini"),
  fixture("agy live gemini contract labeled antigravity", agyGeminiContract(), "antigravity", "deferred", "gemini"),
  fixture("agy gemini missing retrieve", agyGeminiContract(AGY_LIVE_SYSTEM.replace("omniroute_ccr_retrieve", "other_tool")), "agy", "none", "gemini"),
  fixture("agy gemini missing caller", agyGeminiContract(AGY_LIVE_SYSTEM, []), "agy", "none", "gemini"),
  fixture("agy gemini retrieve under sibling server", agyGeminiContract(AGY_LIVE_SYSTEM.replace("# ccr-retrieve\nLazy:\nomniroute_ccr_retrieve\n", "").replace("resolve-library-id", "omniroute_ccr_retrieve")), "agy", "none", "gemini"),
  fixture("agy gemini user contents cannot advertise retrieve", { ...agyGeminiContract("", []), contents: [{ role: "user", parts: [{ text: AGY_LIVE_SYSTEM }] }, ...contentBody("gemini").contents] }, "agy", "none", "gemini"),
]


async function verifyAllHarnessStdio(cases, shared) {
  const dir = mkdtempSync(join(tmpdir(), "ccr-harness-stdio-"))
  const file = join(dir, "store.json")
  const persisted = createPersistentCcrStore(file)
  await persisted.ready
  for (const [key, entry] of shared.entries) persisted.get().entries.set(key, entry)
  persisted.persist()
  check("H-10 全 harness 原文落盘", await persisted.flushNow())

  const server = fileURLToPath(new URL("../mcp/ccr-retrieve-server.mjs", import.meta.url))
  const child = spawn(process.execPath, [server, file], { stdio: ["pipe", "pipe", "pipe"] })
  const lines = createInterface({ input: child.stdout, terminal: false })
  let nextId = 1
  let activeError = null
  child.stdin.on("error", (error) => { if (activeError) activeError(error) })
  async function rpc(method, params) {
    const id = nextId++
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => finish(new Error("stdio timeout")), 5000)
      function finish(error, value) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        lines.off("line", onLine)
        child.off("error", onError)
        child.off("exit", onExit)
        if (activeError === finish) activeError = null
        if (error) reject(error)
        else resolve(value)
      }
      function onLine(line) {
        let message
        try { message = JSON.parse(line) } catch { return }
        if (message.id === id) finish(null, message)
      }
      function onError(error) { finish(error) }
      function onExit(code) { finish(new Error("stdio exit " + code)) }
      lines.on("line", onLine)
      child.once("error", onError)
      child.once("exit", onExit)
      activeError = finish
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n", (error) => {
        if (error) onError(error)
      })
    })
  }
  try {
    const init = await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {} })
    check("H-10 stdio initialize", init.result?.capabilities?.tools !== undefined)
    const list = await rpc("tools/list")
    check("H-10 stdio tools/list", list.result?.tools?.[0]?.name === "omniroute_ccr_retrieve")
    for (const item of cases) {
      const entries = Object.entries(item.map || {})
      check("H-10 " + item.name + " 原文映射非空", entries.length > 0)
      for (const [hash, original] of entries) {
        const out = await rpc("tools/call", {
          name: "omniroute_ccr_retrieve", arguments: { hash, mode: "full" },
        })
        check("H-10 " + item.name + " stdio 原文逐字一致",
          out.result?.isError === false && out.result.content?.[0]?.text === original)
      }
    }
  } finally {
    lines.close()
    child.kill()
  }
}

export async function run() {
  // ── H-01 判定矩阵 ────────────────────────────────────────────────────────
  for (const f of FIXTURES) {
    const got = detectRetrieveCapability(f.body, f.agent)
    check(`H-01 ${f.name} → ${f.expected}`, got.mode === f.expected, `got ${got.mode}`)
    if (f.expectedTool) {
      check(`H-01 ${f.name} toolName`, got.toolName === f.expectedTool, `got ${got.toolName}`)
    }
  }

  // ── H-02 延迟清单必须逐行出现，正文里的提及不算能力 ─────────────────────
  {
    const body = {
      ...contentBody("anthropic"),
      system: "You are Claude Code.\n\nThe following deferred tools are now available via ToolSearch.",
      tools: [{ name: "ToolSearch" }, { name: "Read" }],
      messages: [
        { role: "user", content: `please call mcp__ccr-retrieve__omniroute_ccr_retrieve` },
        { role: "user", content: BIG },
      ],
    }
    check("H-02 只在正文提到工具名 → none", detectRetrieveCapability(body, "claude").mode === "none")
  }
  {
    const body = {
      ...contentBody("anthropic"),
      system: DEFERRED_SYSTEM.replace(/mcp__ccr-retrieve__omniroute_ccr_retrieve\n/, ""),
      tools: [{ name: "ToolSearch" }],
    }
    check("H-02 清单里没有 retrieve → none", detectRetrieveCapability(body, "claude").mode === "none")
  }
  {
    const body = {
      ...contentBody("anthropic"),
      system: DEFERRED_SYSTEM,
      tools: [{ name: "Read" }], // 没有 ToolSearch，但清单本身已经说明可延迟加载
    }
    check("H-02 清单存在即可达（不依赖 tools[] 里有 ToolSearch）", detectRetrieveCapability(body, "claude").mode === "deferred")
  }

  // H-02b 延迟清单放在 system/developer 消息的 content 块数组里也要认：
  // 只认显式文本块（text / input_text），user 消息里的同一份清单不算能力。
  {
    const arraySystemBody = {
      model: "m",
      messages: [
        { role: "system", content: [{ type: "text", text: DEFERRED_SYSTEM }] },
        { role: "user", content: BIG },
        { role: "assistant", content: "ok" },
        { role: "user", content: BIG },
      ],
    }
    check(
      "H-02b 清单在 system 消息的块数组里 → deferred",
      detectRetrieveCapability(arraySystemBody, "claude").mode === "deferred"
    )
    const arrayHit = applyCcr(arraySystemBody, {}, { protocol: "chat", agent: "claude" })
    check("H-02b 块数组清单真的压得动", arrayHit.compressed === true, `gate=${arrayHit.gateReason || "-"}`)
    check("H-02b retrievalMode=deferred", arrayHit.retrievalMode === "deferred", arrayHit.retrievalMode)

    const arrayDeveloperBody = {
      model: "m",
      messages: [
        { role: "developer", content: [{ type: "text", text: DEFERRED_SYSTEM }] },
        { role: "user", content: BIG },
        { role: "assistant", content: "ok" },
        { role: "user", content: BIG },
      ],
    }
    check(
      "H-02b 清单在 developer 消息的块数组里 → deferred",
      detectRetrieveCapability(arrayDeveloperBody, "claude").mode === "deferred"
    )

    const arrayUserBody = {
      model: "m",
      messages: [
        { role: "user", content: [{ type: "text", text: DEFERRED_SYSTEM }] },
        { role: "user", content: BIG },
        { role: "assistant", content: "ok" },
        { role: "user", content: BIG },
      ],
    }
    check(
      "H-02b 同一份清单只在 user 消息的块数组里 → none",
      detectRetrieveCapability(arrayUserBody, "claude").mode === "none"
    )
    const arrayUserMiss = applyCcr(arrayUserBody, {}, { protocol: "chat", agent: "claude" })
    check(
      "H-02b user 数组清单不压（no_retrieve_tool）",
      arrayUserMiss.compressed === false && arrayUserMiss.gateReason === "no_retrieve_tool"
    )

    const arrayOtherBlockBody = {
      model: "m",
      messages: [
        { role: "system", content: [{ type: "tool_result", text: DEFERRED_SYSTEM }] },
        { role: "user", content: BIG },
        { role: "assistant", content: "ok" },
        { role: "user", content: BIG },
      ],
    }
    check(
      "H-02b 非文本块不算契约文本 → none",
      detectRetrieveCapability(arrayOtherBlockBody, "claude").mode === "none"
    )
  }

  // ── H-03 每个可达形状都必须真的压得动，并写出可兑现的 marker ─────────────
  const shared = makeStore()
  const retrievalCases = []
  for (const f of FIXTURES) {
    if (f.expected === "none") {
      // 不可达形状必须失败关闭：不压，理由如实上报（正文里的假 schema 也不例外）。
      const untouched = clone(f.body)
      const skipped = applyCcr(untouched, {}, { protocol: f.protocol, agent: f.agent })
      check(`H-03 ${f.name} 不改正文与工具契约`, JSON.stringify(untouched) === JSON.stringify(f.body))
      check(
        `H-03 ${f.name} 不可达形状 fail-closed`,
        skipped.compressed === false && skipped.gateReason === "no_retrieve_tool",
        `${skipped.compressed}/${skipped.gateReason || "-"}`
      )
      continue
    }
    const body = clone(f.body)
    const beforeText = JSON.stringify(body)
    const r = applyCcr(body, {}, { protocol: f.protocol, agent: f.agent, store: shared })
    check(`H-03 ${f.name} 命中`, r.compressed === true, `gate=${r.gateReason || "-"}`)
    const currentUser = conversationView(body, f.protocol).segments.filter(s => s.role === "user" && !s.toolOutput).at(-1)
    check(`H-03 ${f.name} 当前输入逐字保留`, currentUser?.text === BIG && r.replacedCount === 1)
    check(`H-03 ${f.name} retrievalMode=${f.expected}`, r.retrievalMode === f.expected, r.retrievalMode)
    check(`H-03 ${f.name} 省字节 > 0`, JSON.stringify(body).length < beforeText.length)
    // marker 只有配上取回说明才可兑现（responses 落在 instructions，anthropic 落在 system）。
    check(`H-03 ${f.name} marker 可兑现`, JSON.stringify(body).includes("[CCR protocol]"))
    if (f.expectedTool) {
      const instruction = f.protocol === "responses" ? body.instructions : body.system
      const hint = f.expected === "direct"
        ? "call `" + f.expectedTool + "`"
        : "use ToolSearch to load the `" + f.expectedTool + "` tool"
      check(`H-03 ${f.name} 取回说明使用正确工具名`, instruction?.includes(hint))
    }
    if ((f.agent === "antigravity" || f.agent === "agy") && f.expected === "deferred" && f.name.includes("live")) {
      // gemini 落在 systemInstruction，chat 落在 messages 的 system。
      const injected = f.protocol === "gemini"
        ? (body.systemInstruction?.parts || []).map(p => p.text).join("\n")
        : (body.messages || []).filter(m => m.role === "system").map(m => String(m.content)).join("\n")
      check(`H-03 ${f.name} 使用真实 MCP 调用器参数`, injected.includes("call_mcp_tool") && injected.includes('ServerName "ccr-retrieve"') && injected.includes('ToolName "omniroute_ccr_retrieve"') && injected.includes("Arguments { hash }") && !injected.includes("ToolSearch"), injected.slice(-200))
    }
    retrievalCases.push({ name: f.name, map: r.map })
  }

  // H-10 不只判 gate：全部可达 harness 都经真实 stdio MCP 取回本次原文。
  await verifyAllHarnessStdio(retrievalCases, shared)

  // ── H-04 延迟路径的协议说明必须教模型用 ToolSearch，且点名真实工具 ──────
  {
    const body = {
      ...clone(contentBody("anthropic")),
      system: `${DEFERRED_SYSTEM}\n\nThe following deferred tools are now available via ToolSearch.`,
      tools: [{ name: "ToolSearch" }],
    }
    const r = applyCcr(body, {}, { protocol: "anthropic", agent: "claude" })
    check("H-04 延迟路径压缩成功", r.compressed === true)
    const systemText = Array.isArray(body.system)
      ? body.system.map((p) => p.text || "").join("\n")
      : String(body.system || "")
    check("H-04 协议说明提到 ToolSearch", /ToolSearch/i.test(systemText), "no instruction injected")
    check("H-04 协议说明点名 mcp__ccr-retrieve__omniroute_ccr_retrieve", systemText.includes("mcp__ccr-retrieve__omniroute_ccr_retrieve"))
  }

  // ── H-05 两个引擎必须共用同一份判定（防再次各抄一份） ───────────────────
  check(
    "H-05 ccr 与 session-dedup 的 callerSupportsCcrRetrieve 是同一个函数",
    dedup.callerSupportsCcrRetrieve === callerSupportsDirectRetrieve
  )
  for (const f of FIXTURES) {
    const direct = callerSupportsDirectRetrieve(f.body)
    check(
      `H-05 ${f.name} 两个引擎的直接判定一致`,
      dedup.callerSupportsCcrRetrieve(f.body) === direct
    )
  }

  // The experimental fuzzy pass shares the gate and must preserve text on a rejected summary.
  {
    const first = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango"
    const second = first.replace("kilo", "kiloX")
    const options = { fuzzy: { enabled: true, minJaccard: 0.7 } }
    const makeBody = (text) => {
      const body = codexSummaryBody(text)
      body.input[1].content[0].text = first
      body.input[3].content[0].text = second
      return body
    }
    const supported = makeBody(CODEX_NAMESPACE_SUMMARY)
    const supportedCtx = { agent: "codex", protocol: "responses", state: {} }
    check("H-05 Codex 摘要可让 fuzzy 写入可还原原文",
      dedup.apply(supported, supportedCtx, options) &&
      supportedCtx.state.sessionDedup?.fuzzyCount === 1 &&
      Object.values(supportedCtx.state.sessionDedup.map).includes(second))

    const unrelated = makeBody("Deferred tool namespaces:\n- mcp__magpie: Tools of ccr-retrieve.status (Health)")
    for (const [body, agent] of [[unrelated, "codex"], [makeBody(CODEX_NAMESPACE_SUMMARY), "t3code"]]) {
      const original = JSON.stringify(body)
      check(`H-05 ${agent} 无取回能力时 fuzzy 保留原文`,
        !dedup.apply(body, { agent, protocol: "responses", state: {} }, options) &&
        JSON.stringify(body) === original)
    }
  }

  // ── H-06 管线端到端：claude-deferred 必须真的压 ──────────────────────────
  {
    const body = clone(FIXTURES.find(f => f.agent === "claude" && f.protocol === "anthropic" && f.expected === "deferred").body)
    const before = clone(body)
    const rec = runPipeline(
      body,
      { protocol: "anthropic", agent: "claude", state: {} },
      { strategies: { ccr: true, "session-dedup": false, lite: false, headroom: false } },
      before
    )
    const ccr = rec.strategies.find((s) => s.id === "ccr")
    check("H-06 claude-deferred 管线命中", ccr.status === "hit", `${ccr.status}/${ccr.reason}`)
    check("H-06 遥测带 retrieval=deferred", ccr.retrieval === "deferred", String(ccr.retrieval))
    check("H-06 省字节 > 0", rec.savedBytes > 0, String(rec.savedBytes))
  }

  // ── H-07 不可达时仍然压缩 = 有损，必须继续跳过 ──────────────────────────
  {
    const body = clone(FIXTURES.find(f => f.name.startsWith("hindsight")).body)
    const r = applyCcr(body, {}, { protocol: "chat", agent: "hindsight" })
    check("H-07 不可达 → 不压", r.compressed === false)
    check("H-07 reason=no_retrieve_tool", r.gateReason === "no_retrieve_tool", String(r.gateReason))
  }

  // ── H-09 门控通过但没有可压内容：取回模式仍要如实上报 ───────────────────
  {
    const body = { model: "m", tools: [{ type: "function", function: { name: "eval" } }], messages: [{ role: "user", content: "short" }] }
    const r = applyCcr(body, {}, { protocol: "chat", agent: "pi" })
    check("H-09 gate 通过但无内容 → 不压", r.compressed === false && !r.gateReason)
    check("H-09 retrievalMode 保留 indirect", r.retrievalMode === "indirect", r.retrievalMode)
  }

  // ── H-08 畸形契约或仅有 namespace 名不能提供取回能力 ───────────────────
  for (const bad of [
    null, undefined, {}, { tools: "x" }, { tools: [null, 1, "x"] }, { system: 42 },
    { system: [{ type: "tool_result", text: DEFERRED_SYSTEM }] },
    { tools: [{ type: "namespace", name: RETRIEVE, tools: [] }] },
    { tools: [{ type: "namespace", tools: [null, 1, "x"] }] },
    { input: [{ type: "tool_search_output", tools: "x" }] },
    { input: [{ type: "tool_search_output", tools: [{ type: "namespace", tools: null }] }] },
  ]) {
    check(
      `H-08 不提供取回能力：${JSON.stringify(bad)}`,
      detectRetrieveCapability(bad, "claude").mode === "none" &&
        dedup.callerSupportsCcrRetrieve(bad) === false
    )
  }
}
