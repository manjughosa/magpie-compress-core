// harness.js — 唯一的“调用方能否取回 CCR 原文”判定。
//
// 为什么要有这个文件：这个判定原先在 engines/ccr/index.js 和
// engines/session-dedup.js 里各抄了一份。2026-11-02 修 MCP 单下划线、11-03 修连字符，
// 两次都得同时改两处；只改一处就会“这个 harness 好了、那个又坏了”。判定还只认
// body.tools 的精确形状，客户端一升级（把 MCP 工具改成 ToolSearch 延迟加载）就静默
// 变成 no_retrieve_tool，测试全绿、线上 0 命中。现在只有这一份实现，两个引擎都从
// 这里 import，test/harness-matrix.test.mjs 逐 harness 钉死形状。
//
// 判定顺序：直接声明 → 代码工具间接可达 → 延迟工具（ToolSearch 列表）→ 不可达。
// 三条都只读工具契约（tools[] / tool_search_output.tools / system / instructions），
// 不扫描用户对话或普通工具返回正文：提到工具名不代表能调用。

export const CCR_RETRIEVE_TOOL_NAME = "omniroute_ccr_retrieve"

/** MCP 网关会加命名空间前缀，历史上出现过的分隔符都在这里。 */
export const CCR_RETRIEVE_TOOL_NAME_SEPARATORS = ["__", "_", ".", "/", ":", "-"]

/** 精确名或分隔符边界上的尾段匹配。 */
export function matchesRetrieveToolName(name) {
  if (typeof name !== "string") return false
  if (name === CCR_RETRIEVE_TOOL_NAME) return true
  return CCR_RETRIEVE_TOOL_NAME_SEPARATORS.some((sep) =>
    name.endsWith(`${sep}${CCR_RETRIEVE_TOOL_NAME}`)
  )
}

// 兼容旧名字：引擎和测试都曾导出 matchesCcrRetrieveToolName。
export const matchesCcrRetrieveToolName = matchesRetrieveToolName

/** 从任意协议的 tool 条目里取出名字（anthropic / chat / responses）。 */
function toolNames(tool) {
  const out = []
  if (!tool || typeof tool !== "object") return out
  if (tool.type === "namespace") {
    if (Array.isArray(tool.tools)) {
      for (const nested of tool.tools) out.push(...toolNames(nested))
    }
    return out
  }
  if (Array.isArray(tool.functionDeclarations)) {
    for (const declaration of tool.functionDeclarations) out.push(...toolNames(declaration))
  }
  if (typeof tool.name === "string") out.push(tool.name)
  if (tool.function && typeof tool.function.name === "string") out.push(tool.function.name)
  // Responses API：{ type: "mcp", server_label: "ccr-retrieve" } 不写全名。
  const allowList = tool.allowed_tools?.tool_names ?? tool.allowed_tools
  if (tool.type === "mcp" && ["ccr-retrieve", "ccr_retrieve"].includes(tool.server_label) &&
      (allowList == null || (Array.isArray(allowList) && allowList.includes(CCR_RETRIEVE_TOOL_NAME)))) {
    out.push(`mcp__${tool.server_label}__${CCR_RETRIEVE_TOOL_NAME}`)
  }
  return out
}

/** 当前 tools[] 或 Responses 已加载的工具定义里是否声明了 retrieve。 */
export function callerSupportsDirectRetrieve(body) {
  const tools = body && body["tools"]
  if (Array.isArray(tools) && tools.some((tool) => toolNames(tool).some(matchesRetrieveToolName))) return true
  const input = body && body["input"]
  return Array.isArray(input) && input.some((item) =>
    item?.type === "tool_search_output" && Array.isArray(item.tools) &&
    item.tools.some((tool) => toolNames(tool).some(matchesRetrieveToolName))
  )
}

// 兼容旧名字。
export const callerSupportsCcrRetrieve = callerSupportsDirectRetrieve

// Responses Lite advertises eager functions in the leading private
// additional_tools item. It is separate from the deferred namespace summary.
function codexEagerRetrieve(body) {
  const item = Array.isArray(body?.input) ? body.input[0] : null
  if (item?.type !== "additional_tools" || item.role !== "developer" || !Array.isArray(item.tools)) return null
  for (const namespace of item.tools) {
    if (namespace?.type !== "namespace" || !Array.isArray(namespace.tools)) continue
    const name = namespace.tools.find(tool => tool?.type === "function" && matchesRetrieveToolName(tool.name))?.name
    if (!name) continue
    if (namespace.name === "functions") return name
    if (typeof namespace.name === "string" && /^mcp__[\w.-]+$/.test(namespace.name)) return `${namespace.name}__${name}`
  }
  return null
}

function permitsRetrieve(body) {
  const choice = body?.tool_choice
  const forced = choice?.function?.name ?? choice?.name
  if (choice === "none" || choice?.type === "none") return false
  if (forced && !matchesRetrieveToolName(forced)) return false
  if (choice?.type === "allowed_tools" &&
      !(Array.isArray(choice.tools) && choice.tools.some(tool => toolNames(tool).some(matchesRetrieveToolName)))) return false
  const gemini = body?.toolConfig?.functionCallingConfig ?? body?.tool_config?.function_calling_config
  return typeof gemini?.mode !== "string" || gemini.mode.toUpperCase() !== "NONE"
}

/** 各 agent 的 code tool 调用提示词。 */
export const INDIRECT_CALL_HINTS = {
  omp: 'from your code tool (e.g. `eval`), call `tool.mcp__ccr_retrieve_omniroute_ccr_retrieve({ hash })`',
  opencode: 'from your code tool (e.g. `execute`), call `mcp__ccr_retrieve_omniroute_ccr_retrieve({ hash })`',
  pi: 'from your code tool (e.g. `eval`), call `tool.mcp__ccr_retrieve_omniroute_ccr_retrieve({ hash })`',
}

/** 有 code tool 的 agent 白名单。 */
const INDIRECT_CAPABLE_AGENTS = new Set(Object.keys(INDIRECT_CALL_HINTS))

/** 代码执行工具名（出现即认为调用方能间接调 retrieve）。 */
const CODE_TOOL_NAMES = new Set([
  "eval",
  "execute",
  "exec",
  "exec_command",
  "run_code",
  "run_command",
  "bash",
])

/**
 * 调用方没有直接声明 retrieve 工具，但有代码执行工具且 agent 在白名单里 → 间接可达。
 * 返回 null（不可达）或 { callHint }（可达，附调用提示）。
 */
export function callerReachesRetrieveIndirectly(body, agent) {
  const agentName = (agent || "").toLowerCase().trim()
  if (!INDIRECT_CAPABLE_AGENTS.has(agentName)) return null
  const tools = body && body["tools"]
  if (!Array.isArray(tools)) return null
  const hasCodeTool = tools.some((tool) =>
    toolNames(tool).some((name) => CODE_TOOL_NAMES.has(name.toLowerCase()))
  )
  if (!hasCodeTool) return null
  return { callHint: INDIRECT_CALL_HINTS[agentName] }
}

// ─── 延迟工具（deferred / ToolSearch） ──────────────────────────────────────
//
// Claude Code 2.1.3xx 起会把 MCP 工具从 tools[] 里拿掉，只在 system prompt 里留一份
// 名字清单，模型先调 ToolSearch 把 schema 加载进来再调用。对这类调用方：
//   - body.tools 里没有 retrieve 名 → 直接判定失败（11-04 Claude Code 0% 的原因）
//   - system prompt 里有一行恰好是工具全名 → 模型确实能取回
// 判定要求“延迟工具清单”和“名字单独成行”同时成立，避免把正文里的提及误判成能力。

const DEFERRED_MARKER_RE = /\bdeferred\s+tools?\b|\btool[\s_-]?search\b/i

/** 工具契约文本：只取 system / instructions 与 system/developer 消息；不扫其它消息正文。 */
function contractTexts(body) {
  const out = []
  if (!body || typeof body !== "object") return out
  const take = (value) => {
    if (typeof value === "string") out.push(value)
  }
  // gemini（Antigravity/agy 实机）：可信契约在 systemInstruction.parts[].text。
  for (const part of Array.isArray(body.systemInstruction?.parts) ? body.systemInstruction.parts : []) {
    take(part?.text)
  }
  take(body.system)
  take(body.instructions)
  if (Array.isArray(body.system)) {
    for (const part of body.system) {
      if (part && (part.type === "text" || part.type === "input_text") && typeof part.text === "string") out.push(part.text)
    }
  }
  // chat 的 messages 与 Responses 的 input 都可携带可信工具清单。
  for (const messages of [body.messages, body.input]) {
    if (!Array.isArray(messages)) continue
    for (const msg of messages) {
      if (!msg || (msg.role !== "system" && msg.role !== "developer")) continue
      if (messages === body.input && msg.type !== undefined && msg.type !== "message") continue
      take(msg.content)
      // Text blocks carry the same trusted contract as string system messages.
      if (Array.isArray(msg.content)) {
        for (const part of msg.content) {
          if (!part || typeof part !== "object") continue
          if (part.type !== "text" && part.type !== "input_text") continue
          take(part.text)
        }
      }
    }
  }
  return out
}

/** 在工具清单里找“单独成行”的 retrieve 标识符。 */
function listedRetrieveIdentifier(text) {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*+]\s+/, "")
    if (!line) continue
    // 允许名字后跟空白 + 说明，但不允许嵌入句子中间。
    const firstToken = line.split(/\s+/)[0]
    if (matchesRetrieveToolName(firstToken)) return firstToken
  }
  return null
}

// Codex 原生 ToolSearch 的命名空间摘要不写工具全名：
//   Deferred tool namespaces:
//   - mcp__magpie: Tools of ccr-retrieve, exa (...), rea (...)
//   - mcp__ccr_retrieve
// 聚合工具按 <namespace>__<server>__<tool> 还原；独立 MCP 服务只需
// <namespace>__<tool>，并要求客户端 ToolSearch 或 Codex 增量工具声明。
const CODEX_DEFERRED_NAMESPACE_RE = /^-\s+(mcp__[A-Za-z0-9_.-]+)(?::\s*(.*))?$/
const CCR_SERVER_ENTRY_RE = /^\s*ccr[-_]retrieve(?:\s*\(.*\))?\s*$/
const STANDALONE_CCR_NAMESPACE = "mcp__ccr_retrieve"

function namespaceListsCcrServer(list, allowClippedTail) {
  const entries = []
  let start = 0
  let depth = 0
  for (let i = 0; i < list.length; i++) {
    const char = list[i]
    if (char === "(") depth++
    if (char === ")") depth--
    if (depth < 0) return false
    if (char === "," && depth === 0) {
      entries.push(list.slice(start, i))
      start = i + 1
    }
  }
  if (depth === 0) entries.push(list.slice(start))
  else if (!allowClippedTail) return false
  return entries.some(entry => CCR_SERVER_ENTRY_RE.test(entry))
}

function codexDeferredNamespaceRetrieve(body) {
  if (!Array.isArray(body?.input)) return null
  const tools = Array.isArray(body.tools) ? body.tools : []
  const hasClientToolSearch = tools.some(tool => tool?.type === "tool_search" && tool.execution === "client")
  // Codex with incremental tools can omit root tools while still advertising searchable namespaces.
  const hasIncrementalTools = tools.length === 0 && body.input.some(item =>
    item?.type === "additional_tools" && item.role === "developer" && Array.isArray(item.tools) &&
    item.tools.some(tool => tool?.type === "namespace" && Array.isArray(tool.tools) && tool.tools.length > 0))
  const texts = contractTexts({ input: body.input.filter(item => item?.role === "developer") })
  const namespaces = new Map()
  for (const text of texts) {
    let section = null
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line === "Deferred tool namespaces:") {
        namespaces.clear()
        section = "available"
        continue
      }
      if (line === "Added deferred tool namespaces:") {
        section = "available"
        continue
      }
      if (line === "Removed deferred tool namespaces:") {
        section = "removed"
        continue
      }
      if (line === "No deferred tool namespaces remain." ||
          (section && /^\.\.\. \d+ additional namespaces omitted\.$/.test(line))) {
        // A truncated update can hide a changed or removed namespace.
        namespaces.clear()
      }
      if (!line.startsWith("- ")) section = null
      if (!section) continue
      const match = CODEX_DEFERRED_NAMESPACE_RE.exec(line)
      if (!match) continue
      const [, namespace, description = ""] = match
      namespaces.delete(namespace)
      if (section !== "available") continue
      const servers = /^Tools of\s+(.+)$/.exec(description)
      const allowClippedTail = namespace === "mcp__magpie" && (hasClientToolSearch || hasIncrementalTools)
      if (servers && namespaceListsCcrServer(servers[1], allowClippedTail)) {
        namespaces.set(namespace, `${namespace}__ccr_retrieve__${CCR_RETRIEVE_TOOL_NAME}`)
      } else if (namespace === STANDALONE_CCR_NAMESPACE && description === "" && (hasClientToolSearch || hasIncrementalTools)) {
        namespaces.set(namespace, `${namespace}__${CCR_RETRIEVE_TOOL_NAME}`)
      }
    }
  }
  const [qualified] = namespaces.values()
  if (!qualified) return null
  return {
    toolName: qualified,
    callHint: `use ToolSearch to load the \`${qualified}\` tool (the \`${CCR_RETRIEVE_TOOL_NAME}\` tool of server \`ccr-retrieve\`), then call it with the hash`,
  }
}

// Antigravity's generic MCP dispatcher needs both its callable schema and a
// server-scoped tool listing; a server name or a prose mention alone is not enough.
function routedMcpRetrieve(body, texts) {
  const findCaller = (tools) => {
    if (!Array.isArray(tools)) return null
    for (const tool of tools) {
      if (!tool || typeof tool !== "object") continue
      // gemini: tools[].functionDeclarations[]
      if (Array.isArray(tool.functionDeclarations)) {
        const nested = findCaller(tool.functionDeclarations)
        if (nested) return nested
        continue
      }
      if (tool.type === "namespace") {
        const nested = findCaller(tool.tools)
        if (nested) return nested
        continue
      }
      const fn = tool.function || tool
      if (typeof fn.name !== "string" || !/^(?:[\w.-]+[.:/])?call_mcp_tool$/.test(fn.name)) continue
      const schema = fn.parameters || fn.parametersJsonSchema || fn.input_schema
      const p = schema?.properties
      const typeOf = (v) => (typeof v === "string" ? v.toLowerCase() : "")
      if (typeOf(schema?.type) === "object" && typeOf(p?.ServerName?.type) === "string" &&
          typeOf(p?.ToolName?.type) === "string" && p?.Arguments &&
          (!p.Arguments.type || typeOf(p.Arguments.type) === "object")) return fn.name
    }
    return null
  }
  const caller = findCaller(body?.tools)
  if (!caller) return null
  const serverNames = new Set(["ccr-retrieve", "ccr_retrieve", "magpie"])
  for (const text of texts) {
    for (const block of text.matchAll(/<mcp_servers>\s*([\s\S]*?)<\/mcp_servers>/g)) {
      const sections = []
      const serverPattern = /<server\s+name=["']([\w.-]+)["']\s*>([^<]*)<\/server>/g
      const servers = [...block[1].matchAll(serverPattern)]
      if (!block[1].replace(serverPattern, "").trim()) {
        for (const xml of servers) if (serverNames.has(xml[1])) {
          sections.push({ server: xml[1], text: xml[2] })
        }
      }
      let section = null
      // Live agy contract contains placeholder tags like <appDataDir>/<toolName>;
      // only actual <server ...> tags force the XML branch.
      const lines = /<server[\s>]/.test(block[1]) ? [] : block[1].split(/\r?\n/)
      for (const line of lines) {
        const header = /^(#{1,6})\s+(.+?)\s*$/.exec(line.trim())
        if (header || /^\s*<server[\s>]/.test(line)) section = null
        if (header) {
          // Real agy uses "# ccr-retrieve" with Eager:/Lazy: groups; also accept
          // "## ccr-retrieve" headings. Skip the documented placeholder header.
          const name = header[2].replace(/[`*]/g, "").trim()
          if (serverNames.has(name)) {
            section = { server: name, text: "" }
            sections.push(section)
          }
        } else if (section) {
          // Eager:/Lazy: group labels are not tool names.
          if (/^(?:Eager|Lazy)\s*:\s*$/.test(line.trim())) continue
          section.text += line + "\n"
        }
      }
      for (const section of sections) {
        const identifier = section.server === "magpie"
          ? /^`?(ccr[-_]retrieve__omniroute_ccr_retrieve)`?(?:\s|$)/
          : /^`?(omniroute_ccr_retrieve)`?(?:\s|$)/
        const toolName = section.text.split(/\r?\n/).map(line =>
          identifier.exec(line.trim().replace(/^[-*+]\s+/, ""))?.[1]).find(Boolean)
        if (!toolName) continue
        return {
          toolName,
          callHint: `call \`${caller}\` with ServerName "${section.server}", ToolName "${toolName}", and Arguments { hash }`,
        }
      }
    }
  }
  return null
}

/**
 * 延迟加载的 retrieve 工具是否可达。返回 null 或 { callHint, toolName }。
 */
export function callerAdvertisesDeferredRetrieve(body) {
  const texts = contractTexts(body)
  if (texts.length === 0) return null
  const routed = routedMcpRetrieve(body, texts)
  if (routed) return routed
  // A failed server-scoped contract must not fall through to the unscoped ToolSearch list.
  const deferredTexts = texts.map(text => text.replace(/<mcp_servers>[\s\S]*?(?:<\/mcp_servers>|$)/g, ""))
  const hasDeferredMarker = deferredTexts.some((text) => DEFERRED_MARKER_RE.test(text))
  if (!hasDeferredMarker) return null
  for (const text of deferredTexts) {
    const name = listedRetrieveIdentifier(text)
    if (name) {
      return {
        toolName: name,
        callHint: `use ToolSearch to load the \`${name}\` tool, then call it with the hash`,
      }
    }
  }
  return null
}

function magpieHubRetrieve(body) {
  if (!Array.isArray(body?.tools)) return null
  const functions = body.tools.map(tool => tool?.function || tool)
  for (const finder of functions) {
    const prefix = /^((?:mcp__)?magpie[_.:-]+)?find_tools$/.exec(finder?.name)
    if (!prefix || typeof finder.description !== "string") continue
    const listing = /^-[ \t]+ccr-retrieve:[ \t]+Tools:[ \t]+omniroute_ccr_retrieve(?:[ \t(,]|$)/m
    if (!listing.test(finder.description)) continue
    const caller = functions.find(fn => fn?.name === `${prefix[1] || ""}call_tool`)
    const fields = (caller?.parameters ?? caller?.input_schema ?? caller?.inputSchema)?.properties
    if (fields?.name?.type !== "string" || fields?.arguments?.type !== "object") continue
    return { mode: "indirect", callHint: `call ${caller.name} with name "ccr-retrieve__omniroute_ccr_retrieve" and arguments { hash }` }
  }
  return null
}

/**
 * 统一的取回能力判定。
 * 返回 { mode: "direct" | "indirect" | "deferred" | "none", callHint?, toolName? }。
 *
 * @param {object} body  请求体
 * @param {string} agent 宿主上报的 agent 名（间接可达白名单用）
 */
export function detectRetrieveCapability(body, agent) {
  if (!permitsRetrieve(body)) return { mode: "none" }
  if (callerSupportsDirectRetrieve(body)) return { mode: "direct" }
  const codex = (agent || "").trim().toLowerCase() === "codex"
  const eager = codex ? codexEagerRetrieve(body) : null
  if (eager) return { mode: "direct", toolName: eager, callHint: `call \`${eager}\` with the exact hash for original text` }
  const hub = magpieHubRetrieve(body)
  if (hub) return hub
  const indirect = callerReachesRetrieveIndirectly(body, agent)
  if (indirect) return { mode: "indirect", callHint: indirect.callHint }
  // A compact Codex summary supplies less evidence than an explicit tool listing.
  const deferred = callerAdvertisesDeferredRetrieve(body) ||
    (codex ? codexDeferredNamespaceRetrieve(body) : null)
  if (deferred) return { mode: "deferred", callHint: deferred.callHint, toolName: deferred.toolName }
  return { mode: "none" }
}

/** 便捷布尔：调用方在任何一条路径上都能取回。 */
export function callerCanRetrieve(body, agent) {
  return detectRetrieveCapability(body, agent).mode !== "none"
}
