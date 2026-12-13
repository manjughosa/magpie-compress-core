import { inflateSync } from "node:zlib"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { check } from "./helpers.mjs"
import { apply, configSchema } from "../engines/omniglyph.js"
import { renderAscii, base64 } from "../engines/omniglyph-png.js"
import { ASCII_PIXELS } from "../engines/omniglyph-font.js"
import { runPipeline, clone, DEFAULT_STRATEGIES } from "../pipeline.js"
import { REGISTRY, PORTED_IDS, PIPELINE } from "../engines/index.js"
import { presetStrategies } from "../catalog.js"

export const name = "omniglyph"
const BIG = "Historical context: alpha beta gamma delta epsilon; preserve the original order and numbers 12345. ".repeat(170)
const CONFIG = {}
const context = more => ({ protocol: "anthropic", model: "claude-fable-5", state: {}, ...more })
const body = () => ({ model: "claude-fable-5", system: "Never change the system contract.", messages: [
  { role: "user", content: BIG }, { role: "assistant", content: "Acknowledged." }, { role: "user", content: "What did it say?" },
] })
function crc32(bytes) {
  let crc = -1
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ -1) >>> 0
}
function decode(png) {
  const buffer = Buffer.from(png)
  check("OG PNG signature", buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
  const chunks = [], compressed = []
  let offset = 8, width, height, dpi
  while (offset < buffer.length) {
    const size = buffer.readUInt32BE(offset), type = buffer.toString("ascii", offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + size)
    check("OG " + type + " CRC", crc32(buffer.subarray(offset + 4, offset + 8 + size)) === buffer.readUInt32BE(offset + 8 + size))
    chunks.push(type)
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4)
      check("OG 1-bit grayscale header", data[8] === 1 && data[9] === 0 && data[10] === 0 && data[11] === 0 && data[12] === 0)
    }
    if (type === "pHYs") dpi = data.readUInt32BE(0) * 0.0254
    if (type === "IDAT") compressed.push(data)
    offset += size + 12
  }
  check("OG PNG chunks and exact end", chunks.join(",") === "IHDR,pHYs,IDAT,IEND" && offset === buffer.length)
  const raw = inflateSync(Buffer.concat(compressed))
  const stride = Math.ceil(width / 8) + 1
  check("OG zlib decoded scanline sizes", raw.length === stride * height)
  check("OG PNG filter bytes", Array.from({ length: height }, (_, row) => raw[row * stride]).every(value => value === 0))
  const pixel = (x, y) => (raw[y * stride + 1 + (x >>> 3)] >>> (7 - (x & 7))) & 1
  return { width, height, dpi, pixel }
}
function unchanged(label, sample, ctx = context(), cfg = CONFIG, reason) {
  const original = JSON.stringify(sample)
  check("OG skip " + label, apply(sample, ctx, cfg) === false && JSON.stringify(sample) === original)
  if (reason) check("OG reason " + label, ctx.state.omniglyph?.reason === reason, ctx.state.omniglyph?.reason)
}
export function run() {
  check("OG registry all paths", REGISTRY.has("omniglyph") && PORTED_IDS.includes("omniglyph") && PIPELINE.some(e => e.id === "omniglyph"))
  check("OG lossy and default off", REGISTRY.get("omniglyph").lossy === true && DEFAULT_STRATEGIES.omniglyph === false && presetStrategies("safe").omniglyph === false)
  check("OG atlas subset SHA-256", createHash("sha256").update(ASCII_PIXELS).digest("hex") === "0b876fd628d1a511cb59c89f5749247904386bccea656dff3987fbb763090edd")
  check("OG schemas real safety controls", configSchema.map(f => f.key).join(",") === "dpi")
  const glyph = renderAscii("A", 150), decoded = decode(glyph.png)
  check("OG A dimensions and DPI", decoded.width === 13 && decoded.height === 16 && Math.abs(decoded.dpi - 150) < 0.02)
  const rows = Array.from({length:8}, (_,y) => Array.from({length:5},(_,x)=>decoded.pixel(x+4,y+4)?".":"#").join(""))
  check("OG A glyph pixel orientation", rows.join("/") === "...../.##../#..#./#..#./####./#..#./#..#./.....")
  const largeGlyph = renderAscii("A", 300)
  check("OG DPI doubles glyph pixels", largeGlyph.width === 18 && largeGlyph.height === 24)
  for (const count of [1,2,3,4,97,258,1024,7999]) {
    const image = renderAscii("a".repeat(count), 150)
    if (image) decode(image.png)
  }
  const ascii = Array.from({length:95},(_,i)=>String.fromCharCode(i+32)).join("").repeat(80)
  decode(renderAscii(ascii,150).png)
  check("OG base64 matches Node", base64(glyph.png) === Buffer.from(glyph.png).toString("base64"))
  check("OG renderer rejects unknown glyph/control/oversize", ["中文", "abc\u0000def", "a".repeat(28081), "\n".repeat(91)].every(text => renderAscii(text) === null))

  const sample = body(), savedMessages = sample.messages, snapshot = clone(sample), ctx = context()
  check("OG eligible history transforms", apply(sample, ctx, CONFIG) === true)
  check("OG independent token estimate", ctx.state.omniglyph.estimatedTextTokens > ctx.state.omniglyph.imageTokens && ctx.state.omniglyph.estimatedSavedTokens > 0)
  const image = sample.messages[0].content[1]
  check("OG Anthropic image protocol", image.type === "image" && image.source.type === "base64" && image.source.media_type === "image/png")
  const rendered = decode(Buffer.from(image.source.data,"base64"))
  check("OG bounded page dimensions", rendered.width <= 1568 && rendered.height <= 728)
  check("OG original message aliases not mutated", JSON.stringify(savedMessages) === JSON.stringify(snapshot.messages))
  check("OG system/current/assistant unchanged", sample.system === snapshot.system && JSON.stringify(sample.messages.slice(1)) === JSON.stringify(snapshot.messages.slice(1)))
  check("OG wire bytes really smaller", JSON.stringify(sample).length < JSON.stringify(snapshot).length)
  unchanged("idempotent", sample)
  const blocks = body()
  blocks.messages[0].content = [{ type: "text", text: "prefix" }, { type: "text", text: BIG, cache_control: { type: "ephemeral" } }, { type: "tool_result", tool_use_id: "tool1", content: BIG }]
  check("OG text block transforms", apply(blocks, context(), CONFIG))
  check("OG neighboring tool output/cache boundary preserved", blocks.messages[0].content[0].text === "prefix" && blocks.messages[0].content[2].cache_control?.type === "ephemeral" && blocks.messages[0].content[3].type === "tool_result" && blocks.messages[0].content[3].content === BIG)

  unchanged("no vision", body(), context({supportsVision:false}), CONFIG, "image_transport_unsupported")
  unchanged("unknown protocol", body(), context({protocol:"unknown"}), CONFIG, "image_protocol_unsupported")

  // Cross-protocol + non-Fable model coverage with default empty config {}
  const chatSample = { model: "workbuddy-2/cn:deepseek-v4.1-flash", messages: [
    { role: "system", content: "sys" },
    { role: "user", content: BIG },
    { role: "assistant", content: "ok" },
    { role: "user", content: "next" },
  ] }
  check("OG chat protocol + DeepSeek model transforms with default config", apply(chatSample, context({ protocol: "chat", model: "workbuddy-2/cn:deepseek-v4.1-flash" }), {}) === true && chatSample.messages[1].content[1]?.type === "image_url")

  const respSample = { model: "gpt-5.4", instructions: "sys", input: [
    { type: "message", role: "user", content: [{ type: "input_text", text: BIG }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "next" }] },
  ] }
  check("OG responses protocol + GPT model transforms with default config", apply(respSample, context({ protocol: "responses", model: "gpt-5.4" }), {}) === true && respSample.input[0].content[1]?.type === "input_image")

  const gemSample = { model: "gemini-4-neon", systemInstruction: { parts: [{ text: "sys" }] }, contents: [
    { role: "user", parts: [{ text: BIG }] },
    { role: "model", parts: [{ text: "ok" }] },
    { role: "user", parts: [{ text: "next" }] },
  ] }
  check("OG gemini protocol + Gemini model transforms with default config", apply(gemSample, context({ protocol: "gemini", model: "gemini-4-neon" }), {}) === true && gemSample.contents[0].parts[1]?.inlineData?.mimeType === "image/png")
  for (const [label, text] of [["short","short"],["unicode",BIG+"中文"],["guard marker",BIG+"\u0000pcc:0\u0000"],["control",BIG+"\u001b"],["too long",BIG.repeat(3)],["blank", " ".repeat(12000)],["too many rows",("abcdefghi\n").repeat(1000)]]) {
    const b=body(); b.messages[0].content=text; unchanged(label,b)
  }
  const recent=body(); recent.messages[0].content="short"; recent.messages[2].content=BIG; unchanged("latest user",recent)
  const assistants=body(); assistants.messages[0].role="assistant"; unchanged("assistant history",assistants)
  const tools=body(); tools.messages[0].content=[{type:"tool_result",tool_use_id:"id",content:BIG}]; unchanged("tool result",tools)
  const uneconomic=body(); uneconomic.messages[0].content="a".repeat(312)+"\n"+("b".repeat(89)+"\n").repeat(88); unchanged("image token cost",uneconomic,context(),CONFIG,"image_not_cheaper")
  const capped=body()
  capped.messages=[...Array.from({length:4},()=>({role:"user",content:uneconomic.messages[0].content})),{role:"user",content:BIG},{role:"assistant",content:"ok"},{role:"user",content:"next"}]
  unchanged("four attempts keep later profitable messages intact",capped,context(),CONFIG,"image_limits_exceeded")
  for(const [dpi,want] of [[-100,72],[72,72],[150,150],[NaN,150],[Infinity,150],["300",150]]) {
    const b=body(),c=context(); check("OG DPI bounds "+String(dpi),apply(b,c,{...CONFIG,dpi}) && c.state.omniglyph.dpi===want)
  }
  unchanged("large DPI cap",body(),context(),{...CONFIG,dpi:100000},"image_limits_exceeded")
  let seed=1
  const noisy=body()
  noisy.messages[0].content=Array.from({length:16000},()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return String.fromCharCode(32+((seed>>>0)%95))}).join("")
  unchanged("PNG bigger than source",noisy,context(),CONFIG,"image_not_smaller")
  // This fixed seed/prefix makes the image grow wire JSON by 3 bytes while a text-block wrapper predicts a 20-byte saving.
  const boundary=body()
  boundary.messages[0].content=noisy.messages[0].content.slice(0,2285)+"a".repeat(16000-2285)
  const boundaryImage=renderAscii(boundary.messages[0].content)
  const boundaryBlocks=[sample.messages[0].content[0],{type:"image",source:{type:"base64",media_type:"image/png",data:base64(boundaryImage.png)}}]
  check("OG boundary local wrapper falsely predicts savings",JSON.stringify({type:"text",text:boundary.messages[0].content}).length>JSON.stringify(boundaryBlocks).length && JSON.stringify(boundaryBlocks).length>=JSON.stringify(boundary.messages[0].content).length)
  unchanged("whole-body byte increase despite local savings",boundary,context(),CONFIG,"image_not_smaller")
  unchanged("explicitly disabled",body(),context(),{...CONFIG,enabled:false},"disabled")
  unchanged("frozen body rollback",Object.freeze(body()),context(),CONFIG,"image_encode_failed")
  for (const bad of [null, undefined, 1, "x", {}, {messages:"x"}]) {
    let ok=true; try {apply(bad,context(),CONFIG)} catch {ok=false} check("OG malformed input never throws "+JSON.stringify(bad),ok)
  }
  check("OG frozen context transforms safely without throwing", apply(body(),Object.freeze({protocol:"chat"}),CONFIG) === true)
  const options={strategies:Object.fromEntries(PIPELINE.map(e=>[e.id,false])),preserve:{system:true,lastTurns:1}}
  options.strategies.omniglyph={enabled:true,...CONFIG}
  const guarded=body(),guardSnapshot=clone(guarded)
  const report=runPipeline(guarded,context(),options,guardSnapshot)
  check("OG pipeline guard and integration",report.strategies.find(s=>s.id==="omniglyph").status==="hit" && guarded.messages[2].content===guardSnapshot.messages[2].content && guarded.system===guardSnapshot.system && !JSON.stringify(guarded).includes("pcc:"))
  const glyphRecord=report.strategies.find(s=>s.id==="omniglyph")
  check("OG image totals never use base64 bytes divided by four",report.estimatedAfterTokens===null && report.tokenEstimation==="unavailable_for_images")
  check("OG strategy reports independent token estimates",["estimatedTextTokens","imageTokens","estimatedSavedTokens"].every(key=>typeof glyphRecord[key]==="number" && glyphRecord[key]>0))
  const allGuarded=body(),allBefore=clone(allGuarded)
  runPipeline(allGuarded,context(),{...options,preserve:{system:true,lastTurns:50}},allBefore)
  check("OG all protected text remains exact",JSON.stringify(allGuarded)===JSON.stringify(allBefore))
  const source=readFileSync(new URL("../engines/omniglyph.js",import.meta.url),"utf8")+readFileSync(new URL("../engines/omniglyph-png.js",import.meta.url),"utf8")
  check("OG no host/dependency APIs",!source.includes('from "node:') && !source.includes("Buffer.") && !/\b(?:fetch|setTimeout|setInterval|require)\s*\(/.test(source))
}
