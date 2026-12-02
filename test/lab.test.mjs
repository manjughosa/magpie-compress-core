import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import vm from "node:vm"
import { conversationText, MAX_LAB_BYTES, runLab } from "../lab.js"

export const name = "lab"

const bodies = {
  chat: { model: "lab", messages: [{ role: "user", content: "a  \n\n\nb" }] },
  anthropic: { model: "lab", messages: [{ role: "user", content: [{ type: "text", text: "a  \n\n\nb" }] }] },
  responses: { model: "lab", input: [{ role: "user", content: [{ type: "input_text", text: "a  \n\n\nb" }] }] },
  gemini: { model: "lab", contents: [{ role: "user", parts: [{ text: "a  \n\n\nb" }] }] },
}

async function rejects(promise, pattern) {
  await assert.rejects(promise, error => error instanceof Error && pattern.test(error.message))
}

export async function run() {
  const text = await runLab({ id: "lab-text-001", mode: "text", input: "a  \n\n\nb", protocol: "chat", strategy: "lite" }, {
    strategies: Object.fromEntries(["lite", "ccr", "headroom"].map(id => [id, true])),
    preserveSystemPrompt: false,
  })
  assert.equal(text.ok, true)
  assert.equal(text.error, null)
  assert.equal(text.strategy, "lite")
  assert.deepEqual(text.before, { model: "lab", messages: [{ role: "user", content: "a  \n\n\nb" }] })
  assert.equal(text.after.messages[0].content, "a\n\nb")
  assert.equal(text.beforeText.includes("[user]"), true)
  assert.equal(text.afterText.includes("a\n\nb"), true)
  assert.equal(Object.hasOwn(text.after, "__magpieCompressCore"), false)
  assert.ok(text.report)
  assert.equal(text.report.protocol, "chat")
  assert.equal(text.report.strategies.filter(item => item.enabled).length, 1)
  assert.equal(text.report.strategies.find(item => item.enabled).id, "lite")

  for (const protocol of Object.keys(bodies)) {
    const result = await runLab({ id: `lab-${protocol}-001`, mode: "json", input: JSON.stringify(bodies[protocol]), protocol, strategy: "lite" })
    assert.equal(result.ok, true, protocol)
    assert.equal(result.protocol, protocol)
    if (protocol === "chat") assert.notEqual(result.afterText, result.beforeText, protocol)
    else assert.equal(typeof result.afterText, "string")
    assert.equal(result.report.strategies.filter(item => item.enabled).length, 1)
    assert.equal(result.report.strategies.find(item => item.enabled).id, "lite")
  }

  const rendered = conversationText({ messages: [
    { role: "user", content: "question" },
    { role: "tool", tool_call_id: "call-1", content: "result" },
  ] }, "chat")
  assert.match(rendered, /\[#1\] \[user\] question/)
  assert.match(rendered, /\[#2\] \[tool\] \[tool\] result/)
  assert.equal(conversationText({}, "unknown"), "")

  await rejects(runLab({ id: "lab-bad-json", mode: "json", input: "{", protocol: "chat", strategy: "lite" }), /JSON/)
  await rejects(runLab({ id: "lab-json-array", mode: "json", input: "[]", protocol: "chat", strategy: "lite" }), /对象/)
  await rejects(runLab({ id: "lab-bad-strategy", mode: "text", input: "x", protocol: "chat", strategy: "missing" }), /策略/)
  await rejects(runLab({ id: "lab-bad-protocol", mode: "text", input: "x", protocol: "other", strategy: "lite" }), /protocol/)
  await rejects(runLab({ id: "lab-too-large", mode: "text", input: "界".repeat(MAX_LAB_BYTES), protocol: "chat", strategy: "lite" }), /字节/)

  for (const protocol of ["anthropic", "responses", "gemini"]) {
    const r = await runLab({ id: `lab-text-${protocol}`, mode: "text", input: "a  \n\n\nb", protocol, strategy: "lite" })
    assert.equal(r.ok, true, protocol)
    assert.equal(r.protocol, protocol)
    assert.equal(r.afterText.includes("a\n\nb"), true, protocol)
  }

  const omniChat = await runLab({ id: "lab-omni-chat", mode: "text", input: "hello", protocol: "chat", strategy: "omniglyph" })
  assert.equal(omniChat.record.reason, "image_protocol_unsupported")
  const omniAnthropic = await runLab({ id: "lab-omni-anthropic", mode: "text", input: "hello", protocol: "anthropic", strategy: "omniglyph" })
  assert.equal(omniAnthropic.record.reason, "image_model_unsupported")

  const root = join(dirname(fileURLToPath(import.meta.url)), "..")
  const bundleSrc = readFileSync(join(root, "page", "lab-engine.bundle.js"), "utf8")
  const sandbox = { console, TextEncoder, TextDecoder, URL, Uint8Array }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(bundleSrc, sandbox)
  const Lab = sandbox.CompressLab

  const bOmniChat = await Lab.run("hello", "omniglyph", {}, "text", "chat")
  assert.equal(bOmniChat.reason, "image_protocol_unsupported")
  assert.equal(bOmniChat.reasonText, "当前协议不支持此图像策略。")

  const bOmniAnthropic = await Lab.run("hello", "omniglyph", {}, "text", "anthropic")
  assert.equal(bOmniAnthropic.reason, "image_model_unsupported")
  assert.equal(bOmniAnthropic.reasonText, "当前模型不在图像策略支持范围。")

  const bCcr = await Lab.run("hello", "ccr", {}, "text", "chat")
  assert.equal(bCcr.reason, "no_retrieve_tool")
  assert.equal(bCcr.reasonText, "未识别到取回契约，请检查 MCP 配置和工具声明。")

  const bCodexChat = await Lab.run("hello", "codex-responses", {}, "text", "chat")
  assert.equal(bCodexChat.reason, "protocol_not_responses")
  const bCodexResp = await Lab.run("hello", "codex-responses", {}, "text", "responses")
  assert.equal(bCodexResp.reason, "no_eligible_response_item")
}

// Guarded against bun: under `bun test` argv[1] is this file, so an unguarded
// self-run would execute the suite once at load and again from ci.test.mjs.
if (typeof Bun === "undefined" && process.argv[1] === fileURLToPath(import.meta.url)) await run()
