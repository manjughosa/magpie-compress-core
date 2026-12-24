// Issue #5: current input must not be replaced with a CCR pointer by default.
// Exercise the real engine and pipeline with synthetic Markdown tables only.
import { check } from "./helpers.mjs"
import { conversationView } from "../adapter.js"
import { applyCcr, configSchema, hashContent, makeStore, retrieveBlock } from "../engines/ccr/index.js"
import { runPipeline, DEFAULT_STRATEGIES } from "../pipeline.js"

export const name = "ccr-current-turn"

const table = (tag) => `| ${tag} | Description |\n| --- | --- |\n` +
  Array.from({ length: 100 }, (_, i) => `| ${i} | ${tag} synthetic table row, keep every cell intact |`).join("\n")
const OLD = table("old")
const CURRENT = table("current")
const TOOL = { name: "omniroute_ccr_retrieve" }
const messages = (protocol, entries) => {
  if (protocol === "gemini") return {
    tools: [TOOL],
    contents: entries.map(([role, text]) => ({ role: role === "assistant" ? "model" : role, parts: [{ text }] })),
  }
  const array = entries.map(([role, text]) => ({ role, content: protocol === "chat" ? text : [
    { type: protocol === "responses" ? (role === "assistant" ? "output_text" : "input_text") : "text", text },
  ] }))
  return { tools: [TOOL], [protocol === "responses" ? "input" : "messages"]: array }
}
const userTexts = (body, protocol) => conversationView(body, protocol).segments
  .filter(s => s.role === "user" && !s.toolOutput).map(s => s.text)
const ccrOnly = (cfg = {}, preserve = {}) => ({
  strategies: Object.fromEntries(Object.keys(DEFAULT_STRATEGIES).map(id => [id, id === "ccr" ? { enabled: true, ...cfg } : false])),
  preserve,
})

export async function run() {
  check("CT-01 schema defaults current-turn protection on", configSchema.find(f => f.key === "preserveCurrentTurn")?.defaultValue === true)
  for (const protocol of ["chat", "anthropic", "responses", "gemini"]) {
    const opts = { protocol }
    const body = messages(protocol, [["user", CURRENT]])
    const before = JSON.stringify(body)
    const store = makeStore()
    const untouched = applyCcr(body, {}, { ...opts, store })
    check(`CT-02 ${protocol}: first request table stays byte-for-byte intact`, !untouched.compressed && JSON.stringify(body) === before)
    check(`CT-02 ${protocol}: protected input never enters the store`, store.entries.size === 0)

    const forced = messages(protocol, [["user", CURRENT]])
    const full = applyCcr(forced, { preserveCurrentTurn: false }, opts)
    check(`CT-03 ${protocol}: explicit false restores folding`, full.compressed && full.map?.[hashContent(CURRENT)] === CURRENT)

    const explicit = messages(protocol, [["user", CURRENT]])
    const explicitResult = applyCcr(explicit, { preserveCurrentTurn: true, minChars: 100, minBlockBytes: 0 }, opts)
    check(`CT-04 ${protocol}: explicit true beats lowered thresholds`, !explicitResult.compressed && userTexts(explicit, protocol)[0] === CURRENT)

    const history = messages(protocol, [["user", OLD], ["assistant", "ack"], ["user", CURRENT]])
    const result = applyCcr(history, {}, opts)
    check(`CT-05 ${protocol}: old history still folds`, result.compressed && result.replacedCount === 1 && userTexts(history, protocol)[0].includes("[CCR retrieve hash="))
    check(`CT-05 ${protocol}: current table survives beside compressed history`, userTexts(history, protocol)[1] === CURRENT)
    check(`CT-05 ${protocol}: only the historical original is mapped`, result.map?.[hashContent(OLD)] === OLD && !Object.hasOwn(result.map || {}, hashContent(CURRENT)))
    check(`CT-05 ${protocol}: compressed history remains retrievable`, result.store && retrieveBlock(result.store, hashContent(OLD)) === OLD)

    const next = messages(protocol, [["user", OLD], ["assistant", "ack"], ["user", CURRENT], ["assistant", "done"], ["user", "continue"]])
    const nextResult = applyCcr(next, {}, opts)
    check(`CT-06 ${protocol}: input folds after becoming history`, nextResult.compressed && nextResult.map?.[hashContent(CURRENT)] === CURRENT)
    check(`CT-06 ${protocol}: older compressed prefix stays unchanged`, userTexts(next, protocol)[0] === userTexts(history, protocol)[0])

    const pipelineBody = messages(protocol, [["user", OLD], ["assistant", "ack"], ["user", CURRENT]])
    const ctx = { protocol, state: {} }
    const record = runPipeline(pipelineBody, ctx, ccrOnly())
    check(`CT-07 ${protocol}: pipeline forwards default protection and validates history`, userTexts(pipelineBody, protocol)[1] === CURRENT && record.roundTripsChecked === 1 && record.roundTripsPassed === 1 && record.failOpen === 0)
    const optOut = messages(protocol, [["user", CURRENT]])
    const optOutRecord = runPipeline(optOut, { protocol, state: {} }, ccrOnly({ preserveCurrentTurn: false }))
    check(`CT-08 ${protocol}: pipeline forwards explicit false`, optOutRecord.strategies.find(s => s.id === "ccr").status === "hit")

    const recent = messages(protocol, [["user", "make a table"], ["assistant", OLD], ["user", CURRENT]])
    const recentBefore = JSON.stringify(recent)
    const recentRecord = runPipeline(recent, { protocol, state: {} }, ccrOnly({}, { lastTurns: 2 }))
    check(`CT-09 ${protocol}: global protection coexists and preserves the previous answer`, JSON.stringify(recent) === recentBefore && recentRecord.failOpen === 0)
  }

  // Content blocks in one message share an index: protect all blocks, not just one.
  const blocks = {
    tools: [TOOL],
    messages: [
      { role: "user", content: [{ type: "text", text: OLD }] },
      { role: "assistant", content: [{ type: "text", text: "ack" }] },
      { role: "user", content: [{ type: "text", text: CURRENT }, { type: "text", text: table("second") }] },
    ],
  }
  const currentBlocks = JSON.stringify(blocks.messages[2])
  const blocksResult = applyCcr(blocks, {}, { protocol: "anthropic" })
  check("CT-10 all content blocks in the current message stay intact", blocksResult.compressed && JSON.stringify(blocks.messages[2]) === currentBlocks)

  const noGate = messages("chat", [["user", CURRENT]])
  delete noGate.tools
  const noGateBefore = JSON.stringify(noGate)
  const noGateResult = applyCcr(noGate, { requireRetrieveTool: false }, { protocol: "chat" })
  check("CT-11 disabling the retrieval gate does not disable current-turn protection", !noGateResult.compressed && JSON.stringify(noGate) === noGateBefore)

  const summary = "Deferred tool namespaces:\n- mcp__magpie: Tools of ccr-retrieve, magpie-memory"
  const search = { type: "tool_search", execution: "client" }
  const clipped = "Deferred tool namespaces:\n- mcp__magpie: Tools of ccr-retrieve, magpie-artifacts (Pages (reports, charts), other (more…"
  const router = { name: "call_mcp_tool", parameters: { type: "object", properties: {
    ServerName: { type: "string" }, ToolName: { type: "string" }, Arguments: { type: "object" },
  } } }
  const finder = { name: "magpie__find_tools", description: "Tools of ccr-retrieve, other.\n- ccr-retrieve: Tools: omniroute_ccr_retrieve (Read text)." }
  const caller = { name: "magpie__call_tool", parameters: { properties: { name: { type: "string" }, arguments: { type: "object" } } } }
  const dispatch = fn => ({ type: "function", function: fn })
  for (const [agent, protocol, tools, declaration, mode] of [
    ["codex", "responses", [search], summary, "deferred"],
    ["codex", "responses", [search], clipped, "deferred"],
    ["codex", "responses", [search], clipped.replace("…", "..."), "deferred"],
    ["codex", "responses", [search], clipped + " tool description", "deferred"],
    ["codex", "responses", [search], clipped.replace("ccr-retrieve,", "ccr-retrieve ("), "none"],
    ["codex", "responses", [{ type: "tool_search", execution: "server" }], clipped + " tool description", "none"],
    ["codex", "responses", [], clipped, "none"],
    ["codex", "responses", [search], clipped.replace("ccr-retrieve,", "ccr-retrieve.status,"), "none"],
    ["codex", "responses", [search], clipped.replace("ccr-retrieve,", "other (ccr-retrieve,"), "none"],
    ["codex", "responses", [search], clipped + "\nRemoved deferred tool namespaces:\n- mcp__magpie", "none"],
    ["codex", "responses", [search], clipped + "\n... 3 additional namespaces omitted.", "none"],
    ["codex", "responses", [TOOL], "system", "direct"],
    ["claude", "anthropic", [], "Deferred tools:\nmcp__magpie__ccr_retrieve__omniroute_ccr_retrieve", "deferred"],
    ["agy", "gemini", [{ functionDeclarations: [router] }], "<mcp_servers>\n# magpie\nLazy:\nccr-retrieve__omniroute_ccr_retrieve\n</mcp_servers>", "deferred"],
    ["agy", "gemini", [{ functionDeclarations: [router] }], "<mcp_servers>\n# other\nLazy:\nccr-retrieve__omniroute_ccr_retrieve\n</mcp_servers>", "none"],
    ["agy", "gemini", [{ functionDeclarations: [router] }], "<mcp_servers>\n# magpie\nLazy:\nomniroute_ccr_retrieve\n</mcp_servers>", "none"],
    ["dsh", "chat", [dispatch(finder), dispatch(caller)], "system", "indirect"],
    ["dsh", "chat", [dispatch(finder)], "system", "none"],
    ["dsh", "chat", [dispatch(finder), dispatch({ ...caller, name: "other__call_tool" })], "system", "none"],
    ["dsh", "chat", [dispatch(finder), dispatch({ ...caller, parameters: {} })], "system", "none"],
    ["dsh", "chat", [dispatch({ ...finder, description: "Tools of other." }), dispatch(caller)], "system", "none"],
    ["codex", "responses", [search], summary + "\nRemoved deferred tool namespaces:\n- mcp__magpie", "none"],
    ["codex", "responses", [search], "system", "none"],
  ]) {
    const body = messages(protocol, [["user", OLD], ["assistant", "ack"], ["user", CURRENT + summary]])
    body.tools = tools
    if (protocol === "responses") {
      body.instructions = "Keep exactly.\n\n\nKeep exactly."
      body.input.unshift({ role: "developer", content: [{ type: "input_text", text: declaration }] })
    } else if (protocol === "gemini") body.systemInstruction = { parts: [{ text: declaration }] }
    else if (protocol === "anthropic") body.system = declaration
    else body.messages.unshift({ role: "system", content: declaration })
    const before = JSON.stringify(body)
    const systems = () => conversationView(body, protocol).segments.filter(seg => seg.role === "system").map(seg => seg.text)
    const protectedText = JSON.stringify(systems())
    const store = makeStore()
    const report = runPipeline(body, { agent, protocol, ccrStore: store }, ccrOnly({}, { system: true }))
    const row = report.strategies.find(entry => entry.id === "ccr")
    const label = `CT-12 ${agent} ${mode}`
    check(`${label} recognizes original declarations`, row.retrieval === mode && !report.failOpen)
    check(`${label} preserves system and current turn`, !report.preserved.rolledBack &&
      JSON.stringify(systems()) === protectedText && userTexts(body, protocol).at(-1) === CURRENT + summary)
    if (mode === "none") {
      check(`${label} no invented tool`, row.reason === "no_retrieve_tool" && JSON.stringify(body) === before && !store.entries.size)
    } else {
      const folded = userTexts(body, protocol)[0]
      check(`${label} usable reference`, report.savedBytes > 0 && folded.includes(hashContent(OLD)) &&
        folded.includes("omniroute_ccr_retrieve") && retrieveBlock(store, hashContent(OLD)) === OLD)
    }
  }
}
