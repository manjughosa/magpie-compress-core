// Optional LLM prose-compression backend. Only runs when options.llm or
// options.strategies.llm.model is explicitly configured; the synchronous moejs fallback never imports it.
import { setLlmCompressorBackend } from "./engines/llm.js"
import { publishPageScript } from "./page-publish.js"

let lastModelFetchAt = 0
const MODEL_FETCH_INTERVAL_MS = 60_000

export async function publishAvailableModels(options, force = false) {
  const now = Date.now()
  if (!force && now - lastModelFetchAt < MODEL_FETCH_INTERVAL_MS) return false
  lastModelFetchAt = now
  try {
    const rawStrategy = options?.strategies?.llm
    const flat = options?.llm && typeof options.llm === "object" ? options.llm : {}
    const nested = rawStrategy && typeof rawStrategy === "object" ? rawStrategy : {}
    const cfg = { ...flat, ...nested }
    const baseUrl = (typeof cfg.baseUrl === "string" && cfg.baseUrl.trim() ? cfg.baseUrl.trim() : "http://127.0.0.1:3425/v1").replace(/\/$/, "")
    const apiKey = typeof cfg.apiKey === "string" ? cfg.apiKey : "magpie"
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2500)
    try {
      const res = await fetch(baseUrl + "/models", {
        method: "GET",
        headers: { authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
      })
      if (!res.ok) return false
      const payload = await res.json()
      const ids = Array.from(
        new Set(
          (Array.isArray(payload?.data) ? payload.data : [])
            .map((m) => (typeof m?.id === "string" ? m.id.trim() : ""))
            .filter(Boolean)
        )
      ).sort()
      if (ids.length === 0) return false
      return await publishPageScript("compress-models.js", "__COMPRESS_CORE_MODELS__", ids)
    } finally {
      clearTimeout(timer)
    }
  } catch {
    return false
  }
}

export function configureLlmBackend(options) {
  const rawStrategy = options?.strategies?.llm
  const enabled = rawStrategy && typeof rawStrategy === "object"
    ? rawStrategy.enabled !== false
    : rawStrategy === true
  const flat = options?.llm && typeof options.llm === "object" ? options.llm : {}
  const nested = rawStrategy && typeof rawStrategy === "object" ? rawStrategy : {}
  const cfg = { ...flat, ...nested }
  if (!enabled || typeof cfg.model !== "string" || !cfg.model.trim()) {
    setLlmCompressorBackend(null)
    return
  }
  const baseUrl = (typeof cfg.baseUrl === "string" && cfg.baseUrl.trim() ? cfg.baseUrl.trim() : "http://127.0.0.1:3425/v1").replace(/\/$/, "")
  const timeoutMs = Number.isFinite(cfg.timeoutMs) ? Math.max(1000, Math.min(30000, cfg.timeoutMs)) : 12000
  const apiKey = typeof cfg.apiKey === "string" ? cfg.apiKey : "magpie"
  setLlmCompressorBackend(async (text, opts) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(baseUrl + "/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
        body: JSON.stringify({
          model: opts?.model || cfg.model,
          stream: false,
          messages: [
            { role: "system", content: "Condense the supplied prose without changing facts or intent. Return only the condensed prose. Do not summarize protected placeholders or invent information. [compress-core-llm-internal]" },
            { role: "user", content: text },
          ],
        }),
      })
      if (!response.ok) throw new Error(`llm backend HTTP ${response.status}`)
      const data = await response.json()
      const content = data?.choices?.[0]?.message?.content
      if (typeof content !== "string") throw new Error("llm backend returned no text")
      return content
    } finally {
      clearTimeout(timer)
    }
  })
}
