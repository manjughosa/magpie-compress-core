// test/adapter.test.mjs — 原生协议容器必须映射到同一套文本段。
import { check, ctxFor } from "./helpers.mjs"
import { conversationView, splitToolEnvelope } from "../adapter.js"
import { apply as applyIonizer } from "../engines/ionizer.js"
import { runPipeline } from "../pipeline.js"

export const name = "adapter"

export function run() {
  const body = {
    contents: [
      { role: "user", parts: [{ text: "run the tool" }] },
      { role: "model", parts: [{ functionCall: { name: "bash", args: { command: "node a.js" } } }] },
      {
        role: "user",
        parts: [{
          functionResponse: {
            name: "bash",
            response: {
              output: "first tool output",
              result: "second tool output",
              nested: { content: "third tool output" },
              exitCode: 0,
            },
          },
        }],
      },
    ],
  }
  const view = conversationView(body, "gemini")
  const tools = view.segments.filter(s => s.toolOutput)
  check("A-01 Gemini functionResponse 的字符串字段都进入工具段",
    tools.map(s => s.text).join("|") === "first tool output|second tool output|third tool output")
  check("A-02 Gemini 工具段角色与消息下标正确",
    tools.every(s => s.role === "tool" && s.index === 2))
  tools[0].set("rewritten")
  check("A-03 Gemini 工具段写回原 response 字段",
    body.contents[2].parts[0].functionResponse.response.output === "rewritten")
  check("A-04 functionCall 参数不冒充工具结果",
    view.segments.every(s => !s.text.includes("node a.js")))
  check("A-05 Gemini 普通文本仍按原角色提取",
    view.segments.some(s => s.role === "user" && !s.toolOutput && s.text === "run the tool"))

  const codexTrunc =
    "Chunk ID: 173310\nWall time: 0.7s\nProcess exited with code 0\nOriginal token count: 5460\nOutput:\n" +
    "Warning: truncated output (original token count: 5460)\nTotal output lines: 1\n\n" +
    JSON.stringify(Array.from({ length: 220 }, (_, i) => ({ id: i, kind: "ev", msg: `payload_${i}` })))
  const codexEnv = splitToolEnvelope(codexTrunc)
  check("A-06 splitToolEnvelope 剥离 Codex 截断头",
    !!codexEnv && codexEnv.payload.startsWith("[{") && codexEnv.prefix.includes("Total output lines: 1"))
  const codexBody = { input: [{ type: "function_call_output", call_id: "c1", output: codexTrunc }] }
  check("A-07 Codex 截断头大数组命中 ionizer 且保留前缀",
    applyIonizer(codexBody, ctxFor("responses"), {}) === true &&
    codexBody.input[0].output.startsWith("Chunk ID: 173310") &&
    codexBody.input[0].output.includes("Total output lines: 1"))

  const agyNumJson = "Command exited with code 0.\n\nCommand output:\n" +
    JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ orderId: `ORD-${i}`, warehouse: "SH-01", tier: "std", status: "ok" })), null, 2)
      .split("\n").map((line, idx) => `${idx + 1}: ${line}`).join("\n") + "\n"
  const agyJsonBody = { contents: [{ role: "user", parts: [{ functionResponse: { name: "run_command", response: { output: agyNumJson } } }] }] }
  const agyJsonAfter = structuredClone(agyJsonBody)
  const agyJsonRec = runPipeline(agyJsonAfter, ctxFor("gemini"), { strategies: { headroom: true } }, agyJsonBody)
  check("A-08 Agy 带行号 JSON 数组命中 headroom 且通过 round-trip",
    agyJsonRec.failOpen === 0 &&
    agyJsonRec.roundTripsPassed === 1 &&
    agyJsonAfter.contents[0].parts[0].functionResponse.response.output.includes("```gcf-generic"))

  const nonSeq = splitToolEnvelope("Showing lines 1-2 of 2\n1: first\n3: third\n")
  check("A-09 非连续行号不误剥离", !!nonSeq && nonSeq.payload.startsWith("1: first"))
}
