// adapter.js — protocol-aware text segment extraction/rewrite for magpie gateway
// middleware. A "segment" is one editable text unit inside a request body.
// Engines never touch body shapes; they only see ordered segments.
//
// Segment: { text, role, toolOutput, index, set(next) }
//   role:       "system" | "user" | "assistant" | "tool" | "unknown"
//   toolOutput: true when the segment carries a tool/function result
//   index:      position of the owning message inside its conversation array
//               (system-level segments get -1)
//   set(next):  writes the (possibly compressed) text back in place
//   replaceContent?(blocks): replaces an Anthropic user-text segment with content blocks
//
// Supported ctx.protocol values: "chat" | "responses" | "anthropic" | "gemini".
// Unknown protocols yield an empty view so engines no-op.

function stripSequentialLineNumbers(payload) {
  if (typeof payload !== "string") return payload
  const hasTrailingNewline = payload.endsWith("\n")
  const normalized = payload.replace(/\r\n/g, "\n")
  const rawLines = normalized.split("\n")
  if (hasTrailingNewline && rawLines[rawLines.length - 1] === "") rawLines.pop()
  if (rawLines.length < 2) return payload
  const stripped = []
  let prev = null
  for (const line of rawLines) {
    const m = line.match(/^(\d+):(?: (.*)|())$/)
    if (!m) return payload
    const num = Number(m[1])
    if (prev !== null && num !== prev + 1) return payload
    prev = num
    stripped.push(m[2] ?? "")
  }
  return stripped.join("\n") + (hasTrailingNewline ? "\n" : "")
}

export function splitToolEnvelope(text) {
  if (typeof text !== "string") return null
  const codex = text.match(
    /^(Chunk ID: [^\n]+\r?\n(?:[^\n]*\r?\n)*?Output:\r?\n(?:Warning: truncated output[^\n]*\r?\n)?(?:Total output lines: \d+\r?\n(?:\r?\n)?)?)([\s\S]+)$/
  )
  if (codex) return { prefix: codex[1], payload: codex[2] }
  const agy = text.match(/^(Command exited with code \d+\.\r?\n\r?\nCommand output:\r?\n)([\s\S]+)$/)
  if (agy) return { prefix: agy[1], payload: stripSequentialLineNumbers(agy[2]) }
  const agyRead = text.match(/^(Showing lines \d+-\d+ of \d+\r?\n)([\s\S]+)$/)
  if (agyRead) return { prefix: agyRead[1], payload: stripSequentialLineNumbers(agyRead[2]) }
  return null
}

export function conversationView(body, protocol) {
  if (!body || typeof body !== "object") return null
  const segments = []
  if (protocol === "chat") chatSegments(body, segments)
  else if (protocol === "responses") responsesSegments(body, segments)
  else if (protocol === "anthropic") anthropicSegments(body, segments)
  else if (protocol === "gemini") geminiSegments(body, segments)
  else return null
  return { protocol, body, segments }
}

function push(segments, holder, key, role, toolOutput, index, replaceContent) {
  const text = holder[key]
  if (typeof text !== "string" || text.length === 0) return
  segments.push({
    text,
    role,
    toolOutput,
    index,
    replaceContent,
    set(next) {
      if (typeof next === "string" && next !== holder[key]) holder[key] = next
    },
  })
}

function normRole(role) {
  if (role === "system" || role === "developer") return "system"
  if (role === "user") return "user"
  if (role === "assistant" || role === "model") return "assistant"
  if (role === "tool" || role === "function") return "tool"
  return "unknown"
}

// ---- chat: OpenAI Chat Completions ----
// body.messages: [{role, content: string | [{type:"text", text} | ...]}]
function chatSegments(body, segments) {
  const msgs = body.messages
  if (!Array.isArray(msgs)) return
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    if (!m || typeof m !== "object") continue
    const role = normRole(m.role)
    const isTool = role === "tool"
    if (typeof m.content === "string") {
      push(segments, m, "content", role, isTool, i, role === "user" && !isTool ? blocks => {
        if (Array.isArray(blocks)) m.content = blocks
      } : undefined)
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part && typeof part === "object" && part.type === "text" && typeof part.text === "string") {
          push(segments, part, "text", role, isTool, i, role === "user" && !isTool ? blocks => {
            const at = m.content.indexOf(part)
            if (at < 0 || !Array.isArray(blocks)) return
            const replacements = blocks.map(block => ({ ...block }))
            m.content.splice(at, 1, ...replacements)
          } : undefined)
        }
      }
    }
  }
}

// ---- responses: OpenAI Responses API ----
// body.instructions?: string
// body.input: [{type:"message", role, content:[{type:"input_text"|"output_text", text}]}
//              | {role, content: string | parts}                       (loose message item)
//              | {type:"function_call_output", output: string}]
function responsesSegments(body, segments) {
  if (typeof body.instructions === "string") {
    push(segments, body, "instructions", "system", false, -1)
  }
  const items = body.input
  if (!Array.isArray(items)) return
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (!it || typeof it !== "object") continue
    if (it.type === "function_call_output" && typeof it.output === "string") {
      push(segments, it, "output", "tool", true, i)
      continue
    }
    // message items: explicit type "message" or loose {role, content}
    if (it.type !== undefined && it.type !== "message") continue
    const role = normRole(it.role)
    if (typeof it.content === "string") {
      push(segments, it, "content", role, false, i, role === "user" ? blocks => {
        if (Array.isArray(blocks)) it.content = blocks
      } : undefined)
    } else if (Array.isArray(it.content)) {
      for (const part of it.content) {
        if (
          part &&
          typeof part === "object" &&
          (part.type === "input_text" || part.type === "output_text" || part.type === "text") &&
          typeof part.text === "string"
        ) {
          push(segments, part, "text", role, false, i, role === "user" ? blocks => {
            const at = it.content.indexOf(part)
            if (at < 0 || !Array.isArray(blocks)) return
            const replacements = blocks.map(block => ({ ...block }))
            it.content.splice(at, 1, ...replacements)
          } : undefined)
        }
      }
    }
  }
}

// ---- anthropic: Claude Messages ----
// body.system?: string | [{type:"text", text}]
// body.messages: [{role:"user"|"assistant", content: string | blocks}]
//   text block:       {type:"text", text}
//   tool_result block:{type:"tool_result", content: string | [{type:"text", text}]}
function anthropicSegments(body, segments) {
  if (typeof body.system === "string") {
    push(segments, body, "system", "system", false, -1)
  } else if (Array.isArray(body.system)) {
    for (const part of body.system) {
      if (part && typeof part === "object" && part.type === "text" && typeof part.text === "string") {
        push(segments, part, "text", "system", false, -1)
      }
    }
  }
  const msgs = body.messages
  if (!Array.isArray(msgs)) return
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]
    if (!m || typeof m !== "object") continue
    const role = normRole(m.role)
    if (typeof m.content === "string") {
      push(segments, m, "content", role, false, i, role === "user" ? blocks => {
        if (Array.isArray(blocks)) m.content = blocks
      } : undefined)
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!part || typeof part !== "object") continue
        if (part.type === "text" && typeof part.text === "string") {
          push(segments, part, "text", role, false, i, role === "user" ? blocks => {
            const at = m.content.indexOf(part)
            if (at < 0 || !Array.isArray(blocks)) return
            const replacements = blocks.map(block => ({ ...block }))
            if (part.cache_control && replacements.length) replacements[replacements.length - 1].cache_control = part.cache_control
            m.content.splice(at, 1, ...replacements)
          } : undefined)
        } else if (part.type === "tool_result") {
          if (typeof part.content === "string") {
            push(segments, part, "content", "tool", true, i)
          } else if (Array.isArray(part.content)) {
            for (const sub of part.content) {
              if (sub && typeof sub === "object" && sub.type === "text" && typeof sub.text === "string") {
                push(segments, sub, "text", "tool", true, i)
              }
            }
          }
        }
      }
    }
  }
}

// ---- gemini: Google Generative AI ----
// body.systemInstruction?: {parts:[{text}]}
// body.contents: [{role:"user"|"model", parts:[{text} | {functionResponse}]}]
//   functionResponse.response: 任意 Struct；其中的字符串叶子都是 toolOutput 段
function pushGeminiResponseSegments(response, segments, index) {
  if (!response || typeof response !== "object") return
  // FunctionResponse.response 是调用方自定义的 Struct；output/result/content 等字段均可。
  for (const [key, value] of Object.entries(response)) {
    if (typeof value === "string") push(segments, response, key, "tool", true, index)
    else if (value && typeof value === "object") pushGeminiResponseSegments(value, segments, index)
  }
}

function geminiSegments(body, segments) {
  if (body.systemInstruction && typeof body.systemInstruction === "object" && Array.isArray(body.systemInstruction.parts)) {
    for (const part of body.systemInstruction.parts) {
      if (part && typeof part === "object" && typeof part.text === "string") {
        push(segments, part, "text", "system", false, -1)
      }
    }
  }
  const contents = body.contents
  if (!Array.isArray(contents)) return
  for (let i = 0; i < contents.length; i++) {
    const c = contents[i]
    if (!c || typeof c !== "object" || !Array.isArray(c.parts)) continue
    const role = normRole(c.role)
    for (const part of c.parts) {
      if (part && typeof part === "object" && typeof part.text === "string") {
        push(segments, part, "text", role, false, i, role === "user" ? blocks => {
          const at = c.parts.indexOf(part)
          if (at < 0 || !Array.isArray(blocks)) return
          const replacements = blocks.map(block => ({ ...block }))
          c.parts.splice(at, 1, ...replacements)
        } : undefined)
      } else if (part && typeof part === "object" && part.functionResponse && typeof part.functionResponse === "object") {
        pushGeminiResponseSegments(part.functionResponse.response, segments, i)
      }
    }
  }
}
