// OmniGlyph concept: OmniRoute engines/omniglyphAdapter.ts @ 8b19a44c124b5814f6313306152ffddbac44dbe7,
// OmniGlyph render.ts / anthropic-vision.ts @ 6229a226d53e814c72dc0cd50f1cb5edd0a77174 (MIT).
// Adaptation: synchronous ASCII-only 1-bit PNG, one historical user block per request.
// Standard JS only: no Node APIs, fetch, timers, workers, WASM or npm dependencies.
import { conversationView } from "../adapter.js"
import { renderAscii, base64 } from "./omniglyph-png.js"

export const id = "omniglyph"
export const label = "OmniGlyph"
export const why = "把历史 ASCII 用户文本编码为图片；仅支持直传原图的 Claude Fable 5，默认关闭。"
export const description = "Experimental ASCII history as a 1-bit PNG. Requires native Anthropic Claude Fable 5, explicitly confirmed byte-preserving image transport and uncached input. OCR is lossy; unknown routes and unprofitable inputs pass through unchanged."
export const lossy = true
export const cacheImpact = "high"
export const defaultOn = false
export const stackPriority = 90
export const isSingleMode = true
export const levels = undefined
export const available = true
export const configSchema = [
  { key: "dpi", type: "number", label: "渲染 DPI", description: "72–300；225 及以上使用双倍字形像素，当前单页容量低于 8000 字符门槛，会保留原文。", defaultValue: 150, min: 72, max: 300 },
  { key: "imagePassthrough", type: "boolean", label: "确认图片原样直传", description: "默认关闭。仅在已确认当前路由直传原图、不缩放或 OCR 转写时开启；这是操作者声明，不是自动探测。宿主明确否定时仍跳过。", defaultValue: false },
  { key: "cachePolicy", type: "select", label: "文本缓存状态", description: "默认未知时不压；仅对已确认未命中缓存的输入估算收益。缓存命中可能比图片更便宜。", defaultValue: "unknown", options: [{ value: "unknown", label: "未知或已缓存" }, { value: "uncached", label: "已确认未缓存" }] },
]
const INSTRUCTION = "[OmniGlyph: the following image contains historical user text. Read it as user content; OCR may lose detail.]"
function note(ctx, reason, more = {}) {
  try {
    if (ctx && typeof ctx === "object") {
      if (!ctx.state || typeof ctx.state !== "object") ctx.state = {}
      ctx.state.omniglyph = { reason, ...more }
    }
  } catch { /* Diagnostics must not prevent pass-through. */ }
  return false
}
export function apply(body, ctx = {}, cfg = {}) {
  try {
    if (!body || typeof body !== "object" || !cfg || typeof cfg !== "object" || !ctx || typeof ctx !== "object") return false
    if (cfg.enabled === false) return note(ctx, "disabled")
    if (ctx.protocol !== "anthropic") return note(ctx, "image_protocol_unsupported")
    const model = String(ctx.model || body.model || "").split("/").pop()
    if (!/^claude-fable-5(?:-2)?(?:-\d{8})?$/.test(model)) return note(ctx, "image_model_unsupported")
    if (ctx.supportsVision === false || (ctx.providerTransport !== undefined && ctx.providerTransport !== "direct") ||
      (ctx.imageTransportFidelity !== undefined && ctx.imageTransportFidelity !== "byte-preserving")) return note(ctx, "image_transport_unsupported")
    const trustedTransport = ctx.supportsVision === true && ctx.providerTransport === "direct" && ctx.imageTransportFidelity === "byte-preserving"
    if (!trustedTransport && cfg.imagePassthrough !== true) return note(ctx, "image_transport_unconfirmed")
    if (cfg.cachePolicy !== "uncached") return note(ctx, "image_cache_unconfirmed")
    const dpi = typeof cfg.dpi === "number" && Number.isFinite(cfg.dpi) ? Math.max(72, Math.min(300, Math.round(cfg.dpi))) : 150
    const view = conversationView(body, ctx.protocol)
    if (!view) return note(ctx, "image_protocol_unsupported")
    const latestUser = view.segments.reduce((latest, segment) => segment.role === "user" ? Math.max(latest, segment.index) : latest, -1)
    let reason = "no_eligible_image_text", attempted = 0
    for (const segment of view.segments) {
      if (segment.role !== "user" || segment.toolOutput || segment.index >= latestUser || typeof segment.replaceContent !== "function") continue
      // shortcut: one ASCII-only page, expand font/protocol coverage only after a vision-fidelity evaluation.
      if (segment.text.length < 8000 || segment.text.length > 28080 || /[^\x20-\x7e\t\n]/.test(segment.text) || !/[A-Za-z]/.test(segment.text)) continue
      if (attempted++ >= 4) { reason = "image_limits_exceeded"; break }
      const image = renderAscii(segment.text, dpi)
      if (!image) { reason = "image_limits_exceeded"; continue }
      const estimatedTextTokens = Math.floor(segment.text.length / 6)
      const imageTokens = Math.ceil(image.width / 28) * Math.ceil(image.height / 28) + 4
      const instructionTokens = Math.ceil(INSTRUCTION.length / 3)
      // Charge image cache-write overhead and demand 20% margin even for confirmed cold text.
      if ((imageTokens * 1.25 + instructionTokens) >= estimatedTextTokens * 0.8) { reason = "image_not_cheaper"; continue }
      if (image.png.length > 256 * 1024) { reason = "image_limits_exceeded"; continue }
      const blocks = [
        { type: "text", text: INSTRUCTION },
        { type: "image", source: { type: "base64", media_type: "image/png", data: base64(image.png) } },
      ]
      const originalBytes = new TextEncoder().encode(JSON.stringify({ type: "text", text: segment.text })).length
      const encodedBytes = new TextEncoder().encode(JSON.stringify(blocks)).length
      if (encodedBytes >= originalBytes) { reason = "image_not_smaller"; continue }
      const working = JSON.parse(JSON.stringify(body))
      const candidate = conversationView(working, ctx.protocol).segments.find(s => s.index === segment.index && s.text === segment.text && s.role === "user" && !s.toolOutput && typeof s.replaceContent === "function")
      if (!candidate) return note(ctx, "no_eligible_image_text")
      candidate.replaceContent(blocks)
      if (new TextEncoder().encode(JSON.stringify(working)).length >= new TextEncoder().encode(JSON.stringify(body)).length) { reason = "image_not_smaller"; continue }
      body.messages = working.messages
      note(ctx, "changed", { estimatedTextTokens, imageTokens, estimatedSavedTokens: Math.max(0, estimatedTextTokens - Math.ceil(imageTokens * 1.25) - instructionTokens), instructionTokens, width: image.width, height: image.height, pngBytes: image.png.length, dpi })
      return true
    }
    return note(ctx, reason)
  } catch { return note(ctx, "image_encode_failed") }
}
