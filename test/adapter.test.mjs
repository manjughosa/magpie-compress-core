// test/adapter.test.mjs — 原生协议容器必须映射到同一套文本段。
import { check } from "./helpers.mjs"
import { conversationView } from "../adapter.js"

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
}
