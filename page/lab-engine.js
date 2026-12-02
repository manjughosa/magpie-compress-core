// Browser-only entry: the same engines used by the gateway, bundled for lab tests.
import { runLab } from "../lab.js"
import { engineById, ENGINES } from "../catalog.js"

const encoder = new TextEncoder()
const I18N = globalThis.CompressI18n
function pick(zh, en) { return I18N && I18N.pick ? I18N.pick(zh, en) : zh }

// 为什么这次没动：把 pipeline 的 reason 翻成人话，免得面板上只剩「没区别」。
const REASON_ZH = {
  no_repeat_eligible_block: "输入里没有重复出现的块——去重要靠同一会话里已经发过的文本。",
  nothing_to_remove: "扫过了：这段文本里没有它能去掉的东西。",
  no_whitespace_or_tool_result_change: "输入里没有多余空白、重复行或可以精简的工具输出。",
  no_matching_tool_output_filter: "输入里没有识别到命令输出——这个策略只处理工具结果。",
  no_eligible_json_array_or_not_smaller: "没有够大的 JSON 数组可折叠，或者压完反而更大。",
  no_eligible_response_item: "这条请求里没有 Responses 协议的 shell / patch / search 工具输出。",
  protocol_not_responses: "这个策略只对 Responses 协议生效，请把「请求协议」切到 Responses。",
  budget_exceeded: "超出了这次试压的时间预算。",
  round_trip_mismatch: "压完还原不回去，已按 fail-open 回滚。",
  engine_error: "策略内部报错，已按 fail-open 回滚。",
  failed_open: "出错后放行。",
  no_retrieve_tool: "未识别到取回契约，请检查 MCP 配置和工具声明。",
  image_protocol_unsupported: "当前协议不支持此图像策略。",
  image_model_unsupported: "当前模型不在图像策略支持范围。",
  image_transport_unsupported: "当前路由不满足原图传输条件。",
  image_transport_unconfirmed: "尚未确认路由原图直传。",
  image_cache_unconfirmed: "尚未确认文本未命中缓存。",
  no_eligible_image_text: "没有符合条件的历史 ASCII 文本。",
  image_limits_exceeded: "图像超过页数或尺寸上限。",
  image_not_cheaper: "图像 token 估算没有足够收益。",
  image_not_smaller: "编码后请求体没有变小。",
  image_encode_failed: "图像编码失败，原样放行。",
  body_too_large: "body 超过尺寸上限，原样放行。",
  unavailable: "这个策略在当前环境里跑不了。",
  disabled: "这次没启用这个策略。",
  changed: "改动了。",
}

const REASON_EN = {
  no_repeat_eligible_block: "No repeated block in the input — deduplication relies on text already sent earlier in the same session.",
  nothing_to_remove: "Scanned: nothing in this text it can remove.",
  no_whitespace_or_tool_result_change: "No extra whitespace, repeated lines, or compactable tool output in the input.",
  no_matching_tool_output_filter: "No command output recognized — this strategy only handles tool results.",
  no_eligible_json_array_or_not_smaller: "No JSON array large enough to fold, or the result is not smaller.",
  no_eligible_response_item: "No Responses-protocol shell / patch / search output in this request.",
  protocol_not_responses: "This strategy only applies to the Responses protocol; switch “Request protocol” to Responses.",
  budget_exceeded: "This test exceeded its time budget.",
  round_trip_mismatch: "The result could not be restored, so it was rolled back (fail-open).",
  engine_error: "The strategy errored and was rolled back (fail-open).",
  failed_open: "errored, passed through.",
  no_retrieve_tool: "No retrieve contract recognized; check MCP configuration and tool declarations.",
  image_protocol_unsupported: "This protocol does not support this image strategy.",
  image_model_unsupported: "This model is outside the supported image strategy range.",
  image_transport_unsupported: "This route does not preserve original image transport.",
  image_transport_unconfirmed: "Original image passthrough has not been confirmed.",
  image_cache_unconfirmed: "Uncached text has not been confirmed.",
  no_eligible_image_text: "No eligible historical ASCII text.",
  image_limits_exceeded: "Image page or size limit exceeded.",
  image_not_cheaper: "Estimated image tokens do not offer enough savings.",
  image_not_smaller: "The encoded request body is not smaller.",
  image_encode_failed: "Image encoding failed; passed through unchanged.",
  body_too_large: "body over the size cap, passed through.",
  unavailable: "This strategy cannot run in this environment.",
  disabled: "This strategy was not enabled for this test.",
  changed: "changed.",
}

globalThis.CompressLab = {
  engines: ENGINES.map(function (e) {
    return {
      id: e.id,
      label: e.label,
      available: e.available !== false,
      why: I18N && I18N.lang === "en" && globalThis.CompressView
        ? (globalThis.CompressView.whyEn(e.id) || e.why || "")
        : (e.why || ""),
    }
  }),
  async run(input, strategy, options, mode, protocol) {
    if (typeof input !== "string" || !input.trim()) throw new Error(pick("请输入要试压的文本。", "Enter some text to compress."))
    if (encoder.encode(input).length > 256000) throw new Error(pick("试压文本不能超过 256 KB。", "Test input must be under 256 KB."))
    const meta = engineById(strategy)
    if (!meta || meta.available === false) throw new Error(pick("这个策略当前不可用。", "This strategy is currently unavailable."))

    const proto = ["chat", "responses", "anthropic", "gemini"].includes(protocol) ? protocol : "chat"
    const shape = mode === "json" ? "json" : "text"
    if (shape === "json") {
      let parsed = null
      try { parsed = JSON.parse(input) } catch { throw new Error(pick("请求体 JSON 解析失败，检查一下括号和引号。", "Could not parse the request body JSON; check brackets and quotes.")) }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(pick("请求体 JSON 的顶层必须是对象。", "The request body JSON must have an object at the top level."))
    }

    const result = await runLab({ id: `lab-${Date.now()}`, mode: shape, input, protocol: proto, strategy }, options)
    if (!result.ok) throw new Error(result.error || pick("试压失败", "Test failed"))

    const record = result.record || {}
    return {
      id: result.id,
      at: result.at,
      strategy,
      protocol: proto,
      label: meta.label || strategy,
      why: I18N && I18N.lang === "en" && globalThis.CompressView
        ? (globalThis.CompressView.whyEn(strategy) || meta.why || "")
        : (meta.why || ""),
      mode: shape,
      status: record.status || "skipped",
      reason: record.reason || "",
      reasonText: pick(REASON_ZH[record.reason] || "", REASON_EN[record.reason] || ""),
      ms: record.ms || 0,
      before: result.report.beforeBytes,
      after: result.report.afterBytes,
      saved: result.report.savedBytes,
      beforeText: result.beforeText,
      afterText: result.afterText,
      error: null,
    }
  },
}