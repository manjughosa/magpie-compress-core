// Observability, real round-trip, Bun -> moejs handoff and loopback API tests.
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { check } from "./helpers.mjs"
import { ENGINES } from "../catalog.js"
import { runPipeline, clone } from "../pipeline.js"
import { summarize, readEvents } from "../telemetry-store.js"
import * as middleware from "../compress-core.middleware.js"
import * as hooks from "../observability.hooks.js"
import { hydrateCcrStore } from "../ccr-store-file.js"
import { retrieveBlock } from "../engines/ccr/index.js"

export const name = "observability"
const block = Array.from({ length: 6 }, (_, i) => `stable diagnostic line ${i} ${"x".repeat(28)}`).join("\n")
// ccr 是 defaultOn:true 的引擎：不显式列 false 它就会跑，破坏下面 "全部 disabled" 的断言。
// preserve 默认保护 system 与最近 2 轮（preserve 专项测试在 pipeline.test.mjs），
// 这里的用例只关心单个引擎的行为，所以显式关掉它。
const noPreserve = { preserve: { system: false, lastTurns: 0 } }
const allOff = { ...noPreserve, strategies: Object.fromEntries(ENGINES.map((e) => [e.id, false])) }
const dedupOnly = { ...noPreserve, strategies: { ...allOff.strategies, "session-dedup": true } }
const headroomOnly = { ...noPreserve, strategies: { ...allOff.strategies, headroom: true } }
function repeatedBody(model = "observe-test") {
  return { model, messages: [{ role: "system", content: "answer briefly" }, { role: "user", content: block }, { role: "user", content: block }, { role: "assistant", content: "I have read the repeated diagnostic lines." }, { role: "user", content: "continue" }] }
}
function jsonBody() {
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: i, name: `a-long-user-name-${i}`, active: i % 2 === 0, score: i * 1.5 }))
  return { model: "json-test", messages: [{ role: "assistant", content: JSON.stringify(rows, null, 2) }, { role: "user", content: "continue" }] }
}

export async function run() {
  {
    const body = repeatedBody(), original = clone(body), ctx = { protocol: "chat", state: {} }
    const record = runPipeline(body, ctx, allOff, clone(body))
    assert.deepEqual(body, original)
    assert.equal(record.savedBytes, 0)
    // unavailable（如依赖 ONNX/npm 的 llm）也是没跑，同样算"没动 body"。
    assert.ok(record.strategies.every(s => s.reason === "disabled" || s.reason === "unavailable"))
    check("OBS-01 全停用时字节完全不变", true)
  }
  {
    const body = repeatedBody(), before = clone(body), ctx = { protocol: "chat", state: {} }
    const record = runPipeline(body, ctx, dedupOnly, before)
    assert.ok(record.savedBytes > 0)
    assert.ok(record.roundTripsChecked > 0)
    assert.equal(record.roundTripsPassed, record.roundTripsChecked)
    assert.equal(record.failOpen, 0)
    check("OBS-02 dedup 实际还原映射逐段相等", true)
  }
  {
    const body = jsonBody(), before = clone(body), ctx = { protocol: "chat", state: {} }
    const record = runPipeline(body, ctx, headroomOnly, before)
    assert.ok(record.savedBytes > 0)
    assert.ok(record.roundTripsChecked > 0)
    assert.equal(record.roundTripsPassed, record.roundTripsChecked)
    assert.equal(record.failOpen, 0)
    check("OBS-03 headroom GCF 解码语义相等", true)
  }
  {
    // The host JSON round-trips the hook's result, so the middleware can no longer
    // see an in-process hand-off flag (there is none any more). It runs the pipeline
    // again on an already-compressed body; that second pass must change nothing.
    const body = repeatedBody()
    middleware.onRequest(body, { protocol: "chat", options: dedupOnly, state: {} })
    const once = JSON.stringify(body)
    middleware.onRequest(body, { protocol: "chat", options: dedupOnly, state: {} })
    assert.equal(JSON.stringify(body), once)
    check("OBS-04 对已压缩 body 再跑一遍不再改变（重入幂等）", true)
  }
  {
    const body = repeatedBody()
    const out = middleware.onRequest(body, { protocol: "chat", options: dedupOnly, state: {} }) || body
    assert.ok(JSON.stringify(out).includes("[dedup:ref sha="))
    check("OBS-05 moejs 单独运行时仍会压缩（兜底）", true)
  }
  {
    const summary = summarize([{ type: "fail_open", ts: new Date().toISOString(), stage: "bun_onRequest", error: "test" }], allOff)
    assert.equal(summary.periods.today.failOpen, 1)
    check("OBS-06 Bun 伴随层 fail-open 也进入聚合", true)
  }
  {
    const unknown = repeatedBody(), ctx = { protocol: "chat", state: {}, options: dedupOnly }
    assert.equal(await hooks.onRequest(unknown, ctx), undefined)
    check("OBS-06b 未知来源不由 Bun 伴随层导出遥测", true)
  }

  // OBS-16/17 hooks 的 ccr store 是模块单例，路径在第一次本地请求时绑定：本块必须排在
  // OBS-07 之前，把这些请求建在本用例自己的临时目录上；收尾再把目录复原（见 finally），
  // 后面的套件（audit 也会真跑 onRequest）不继承一个写不出去的路径。
  {
    const ccrDir = await mkdtemp(join(tmpdir(), "compress-core-ccr-hook-"))
    const storePath = join(ccrDir, "ccr-store.json")
    const saved = {
      DATA: process.env.COMPRESS_CORE_DATA_DIR,
      STATS: process.env.COMPRESS_CORE_NO_STATS,
    }
    process.env.COMPRESS_CORE_DATA_DIR = ccrDir
    process.env.COMPRESS_CORE_NO_STATS = "1" // 这一笔不进共享的 stats 计数
    try {
      const ccrOn = { ...allOff, telemetry: { enabled: false }, strategies: { ...allOff.strategies, ccr: true } }
      const tool = { type: "function", function: { name: "omniroute_ccr_retrieve" } }
      const text = block + "\n" + "y".repeat(3000)
      const ccrCtx = () => ({ protocol: "chat", model: "ccr-hook", agent: "node-test", origin: "local", state: {}, options: ccrOn })

      // OBS-16 落盘必须发生在 onRequest 返回之前：这里不调用任何 flush。
      const body = { model: "ccr-hook", tools: [tool], messages: [{ role: "user", content: text }, { role: "assistant", content: "ack" }] }
      const out = JSON.stringify((await hooks.onRequest(body, ccrCtx())) ?? body)
      const docText = await readFile(storePath, "utf8").catch(() => "")
      let disk = hydrateCcrStore(null)
      try { disk = hydrateCcrStore(JSON.parse(docText)) } catch { /* 还没落盘或文件读不得 */ }
      const entry = [...disk.entries.values()].find((e) => e.content === text)
      check("OBS-16 onRequest 返回时原文已在 retrieve 工具读的那份文件里",
        !!entry && out.includes(`[CCR retrieve hash=${entry.hash} chars=`) &&
        retrieveBlock(disk, entry.hash, undefined) === text)

      // OBS-17 真写失败：把数据目录本身换成一个普通文件 → store 路径的父目录是文件，
      // 任何平台都写不出去（不依赖 chmod，也不假设只读盘）。原文写不进去就不能发 marker。
      await rm(ccrDir, { recursive: true, force: true }).catch(() => {})
      await writeFile(ccrDir, "x").catch(() => {})
      const brokenBody = { model: "ccr-hook", tools: [tool], messages: [{ role: "user", content: text + "\n" + "z".repeat(3000) }, { role: "assistant", content: "ack" }] }
      const before = JSON.stringify(brokenBody)
      const brokenOut = JSON.stringify((await hooks.onRequest(brokenBody, ccrCtx())) ?? brokenBody)
      check("OBS-17 写不出去时原文原样返回、无 marker",
        brokenOut === before && !brokenOut.includes("[CCR retrieve hash="))
    } finally {
      // 单例整轮进程共用：把数据目录换回可写目录，别把写不出去的路径留给后面的套件。
      await rm(ccrDir, { force: true }).catch(() => {})
      await mkdir(ccrDir, { recursive: true }).catch(() => {})
      for (const [key, value] of [["COMPRESS_CORE_DATA_DIR", saved.DATA], ["COMPRESS_CORE_NO_STATS", saved.STATS]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value
      }
    }
  }
  {
    const record = runPipeline(repeatedBody(), { protocol: "chat", state: {} }, dedupOnly, repeatedBody())
    record.type = "fail_open"
    const summary = summarize([record], dedupOnly)
    assert.equal(summary.periods.today.failOpen, 1)
  }
  {
    const dir = await mkdtemp(join(tmpdir(), "compress-core-observe-"))
    process.env.COMPRESS_CORE_DATA_DIR = dir
    const port = 44320
    const options = { ...dedupOnly, observability: true, telemetry: { enabled: true, port, samples: false } }
    const body = repeatedBody("echo-test")
    const ctx = { protocol: "chat", model: "echo-test", agent: "node-test", session: "raw-session-id", origin: "local", state: {}, options }
    const out = await hooks.onRequest(body, ctx)
    assert.ok(out)
    const compressed = JSON.stringify(out)
    // Item 3: the hook's result, serialized the way the host hands it over
    // (JSON.parse(JSON.stringify(result))), must carry no internal hand-off key.
    assert.ok(!compressed.includes("__magpieCompressCore"))
    await hooks.onResponse({}, { ...ctx, success: true })
    const events = await readEvents()
    const request = events.find(e => e.type === "request")
    assert.ok(request)
    assert.equal(request.samples.length, 0)
    assert.ok(request.session.startsWith("sha256:"))
    assert.ok(!JSON.stringify(events).includes(block))
    assert.ok(!JSON.stringify(events).includes("raw-session-id"))
    assert.ok(request.beforeSha256 && request.afterSha256 && request.beforeSha256 !== request.afterSha256)
    const cleaned = middleware.onRequest(out, ctx) || out
    assert.ok(!JSON.stringify(cleaned).includes("__magpieCompressCore"))
    check("OBS-07 Bun真管线→JSONL→响应→moejs清理，默认无原文", true)

    const sampleOptions = { ...options, telemetry: { enabled: true, port, samples: true } }
    const secretBlock = block + "\ncontact person@example.com token_abcdefghijklmnopqrstuvwxyz C:\\Users\\name\\secret.txt"
    const sampleBody = { model: "sample-test", messages: [{ role: "user", content: secretBlock }, { role: "user", content: secretBlock }, { role: "assistant", content: "ack" }, { role: "user", content: "continue" }] }
    const sampleCtx = { protocol: "chat", model: "sample-test", origin: "local", options: sampleOptions, state: {} }
    await hooks.onRequest(sampleBody, sampleCtx)
    const raw = await readFile(join(dir, "requests.jsonl"), "utf8")
    assert.ok(!raw.includes("person@example.com"))
    assert.ok(!raw.includes("token_abcdefghijklmnopqrstuvwxyz"))
    assert.ok(!raw.includes("secret.txt"))
    assert.ok(raw.includes("[email]"))
    check("OBS-09 显式样本仍限长并脱敏", true)
  }
  // OBS-10: failOpen aggregation must not count failOpen:0 requests as failures.
  {
    const summary = summarize([
      { type: "request", ts: new Date().toISOString(), failOpen: 0, savedBytes: 10, beforeBytes: 100, afterBytes: 90, strategies: [] },
      { type: "fail_open", ts: new Date().toISOString() },
    ], allOff)
    assert.equal(summary.periods.today.failOpen, 1)
    const clean = summarize([{ type: "request", ts: new Date().toISOString(), failOpen: 0, savedBytes: 0, beforeBytes: 5, afterBytes: 5, strategies: [] }], allOff)
    assert.equal(clean.periods.today.failOpen, 0)
    check("OBS-10 failOpen:0 不再被 || 1 聚合为失败", true)
  }
  // OBS-11/12: the preserve switch must actually protect system + the newest
  // turns, and the internal placeholder must never reach the caller.
  {
    const noisy = "para one\n\n\n\npara two\n\n\n\n"
    const makeBody = () => ({ model: "preserve-test", messages: [
      { role: "system", content: "sys\n\n\n\n" },
      { role: "user", content: noisy },
      { role: "assistant", content: "a" },
      { role: "user", content: noisy },
      { role: "assistant", content: "a" },
      { role: "user", content: noisy },
    ] })
    const liteOnly = { strategies: { ...allOff.strategies, lite: true } }
    const guarded = makeBody()
    const report = runPipeline(guarded, { protocol: "chat", state: {} }, { ...liteOnly, preserve: { system: true, lastTurns: 2 } }, clone(guarded))
    const texts = guarded.messages.map((m) => m.content)
    assert.equal(report.preserved.rolledBack, false)
    assert.ok(report.preserved.segments >= 3)
    assert.equal(texts[0], "sys\n\n\n\n")
    assert.equal(texts[5], noisy)
    assert.ok(!texts.some((t) => typeof t === "string" && t.includes("\u0000")))
    check("OBS-11 preserve 保住 system 与最近 2 轮", texts[1] !== noisy && texts[1] === "para one\n\npara two\n\n")

    const free = makeBody()
    // 引擎配置走 strategies.lite 的对象形态；顶层的同名键 pipeline 不看。
    const liteGuarded = { strategies: { ...allOff.strategies, lite: { enabled: true, preserveCurrentTurn: true } } }
    runPipeline(
      free,
      { protocol: "chat", state: {} },
      { ...liteGuarded, preserve: { system: false, lastTurns: 0 } },
      clone(free),
    )
    check("OBS-12 preserve 全关 + preserveCurrentTurn: true 后历史都折叠，正在发送的那一轮仍原样",
      free.messages[0].content === "sys\n\n" && free.messages[5].content === noisy)
  }
  // OBS-13: a conversation over the capture cap must still leave a row. Before
  // this, an oversized request disappeared from the list with nothing said, since
  // the summary entry it fell back to lived only in stats.json, which the page
  // does not read. Dropping the text is fine; dropping the request is not.
  {
    const dir = await mkdtemp(join(tmpdir(), "compress-core-oversize-"))
    process.env.COMPRESS_CORE_DATA_DIR = dir
    const chunk = "x".repeat(1_200_000)
    const body = { model: "oversize-test", messages: [{ role: "user", content: chunk }, { role: "user", content: chunk }] }
    const ctx = { protocol: "chat", model: "oversize-test", agent: "node-test", origin: "local", options: { ...allOff, capture: true }, state: {} }
    assert.ok(await hooks.onRequest(body, ctx))
    const listed = JSON.parse(await readFile(join(dir, "captures-index.json"), "utf8"))
    assert.equal(listed.length, 1)
    assert.equal(listed[0].summary, true)
    assert.ok(listed[0].before > 2_000_000)
    const stored = JSON.parse(await readFile(join(dir, "captures", `${listed[0].id}.json`), "utf8"))
    assert.equal(stored.beforeText, "")
    assert.equal(stored.afterText, "")
    check("OBS-13 超限快照退化成仅摘要，不再整条消失", true)
  }
  // OBS-14: capture must be OPT-IN. A fresh install hands the hooks options:{} —
  // magpie does not apply package.json's magpie.options as defaults (it is only the
  // options editor's starting example, OptionsExample in magpie's middleware.go). The
  // gate used to read `options.capture !== false`, so {} → undefined !== false → ON:
  // every local request's whole conversation was written to disk twice (data/captures
  // + page/captures inside the package). Anything that keeps conversation text must
  // not be on by default. This asserts the fix against the exact fresh-install call.
  {
    const dir = await mkdtemp(join(tmpdir(), "compress-core-capture-default-"))
    const pageDir = join(dir, "page")
    process.env.COMPRESS_CORE_DATA_DIR = dir
    process.env.COMPRESS_CORE_PAGE_DIR = pageDir
    delete process.env.COMPRESS_CORE_NO_PUBLISH // a fresh install publishes into the package
    const privateNote = "my private note: the launch date is 2026-11-03"
    const body = { model: "fresh-install", messages: [{ role: "system", content: "be brief" }, { role: "user", content: privateNote }] }
    // Exactly the host's fresh-install call: no options were ever set by the operator.
    const ctx = { protocol: "chat", model: "fresh-install", agent: "node-test", session: "fresh", origin: "local", options: {}, state: {} }
    assert.ok(await hooks.onRequest(body, ctx))
    await hooks.onResponse({}, { ...ctx, success: true })

    // No capture may be written to either site, and the private text must not reach disk.
    const dataCaptures = await readFile(join(dir, "captures-index.json"), "utf8").catch(() => "[]")
    assert.equal(JSON.parse(dataCaptures).length, 0, "capture index must be empty with options:{}")
    const published = await readFile(join(pageDir, "captures-index.js"), "utf8").catch(() => "")
    assert.ok(!published.includes(privateNote), "private text must not be published to page/captures")
    assert.ok(!published.includes("2026-11-03"), "no capture row should exist")
    check("OBS-14 options:{} 时 capture 不落盘（全新安装默认关，需显式 capture:true）", true)

    process.env.COMPRESS_CORE_NO_PUBLISH = "1" // restore for the rest of the suite
  }
  // OBS-15: the flip side — an operator who explicitly opts in still gets a capture,
  // so the fix did not break the feature.
  {
    const dir = await mkdtemp(join(tmpdir(), "compress-core-capture-on-"))
    process.env.COMPRESS_CORE_DATA_DIR = dir
    process.env.COMPRESS_CORE_PAGE_DIR = join(dir, "page")
    const body = repeatedBody("capture-on")
    const ctx = { protocol: "chat", model: "capture-on", agent: "node-test", session: "on", origin: "local", options: { ...allOff, capture: true }, state: {} }
    assert.ok(await hooks.onRequest(body, ctx))
    const listed = JSON.parse(await readFile(join(dir, "captures-index.json"), "utf8"))
    assert.equal(listed.length, 1, "explicit capture:true must still record")
    check("OBS-15 显式 capture:true 时照常落盘（修默认没修坏功能）", true)
  }
  // OBS-16: no-op request reuses beforeSha256 and records non-private CCR status/store counts.
  {
    const dir = await mkdtemp(join(tmpdir(), "compress-core-noop-ccr-"))
    process.env.COMPRESS_CORE_DATA_DIR = dir
    const { flush: flushStats } = await import("../stats-writer.js")
    const secretMarker = "private-noop-prompt-12345"
    const body = { model: "noop-test", messages: [{ role: "user", content: secretMarker }] }
    const ccrEnabled = { ...allOff, strategies: { ...allOff.strategies, ccr: true } }
    const ctx = { protocol: "chat", model: "noop-test", agent: "node-test", session: "noop", origin: "local", options: ccrEnabled, state: {} }
    assert.ok(await hooks.onRequest(body, ctx))
    await flushStats(true)
    const events = await readEvents()
    const req = events.find(e => e.type === "request")
    assert.ok(req && /^[0-9a-f]{64}$/.test(req.beforeSha256) && req.beforeSha256 === req.afterSha256, "no-op request reuses beforeSha256")
    const stats = JSON.parse(await readFile(join(dir, "stats.json"), "utf8"))
    assert.ok(stats.ccr && typeof stats.ccr.storeEntries === "number" && typeof stats.ccr.storeBytes === "number")
    assert.ok(stats.ccr.mode === "none" || stats.ccr.reason === "no_retrieve_tool")
    assert.ok(!JSON.stringify(stats).includes(secretMarker), "stats.json must never carry prompt text")
    check("OBS-16 未命中请求复用 SHA-256，stats.json 含只读 CCR 状态且无正文", true)
  }
  // OBS-18: when runPipeline() skips for size (tooLarge), onRequest must return
  // undefined without reporting "ready" or echoing the full body back over the
  // plugin host reply channel, while still keeping tooLarge telemetry and
  // onResponse correlation intact and leaving ordinary compression unchanged.
  {
    const dir = await mkdtemp(join(tmpdir(), "compress-core-too-large-hook-"))
    const savedDataDir = process.env.COMPRESS_CORE_DATA_DIR
    process.env.COMPRESS_CORE_DATA_DIR = dir
    try {
      const bigText = "line with extra spaces\n\n\n\n".repeat(40)
      const body = { model: "too-large-hook", messages: [{ role: "user", content: bigText }] }
      const beforeJson = JSON.stringify(body)
      const reports = []
      const ctx = {
        protocol: "chat",
        model: "too-large-hook",
        agent: "node-test",
        session: "too-large-session",
        origin: "local",
        state: {},
        report: (...args) => reports.push(args),
        options: {
          ...allOff,
          strategies: { ...allOff.strategies, lite: true },
          maxBytes: 200,
          telemetry: { enabled: true, samples: false },
          capture: false,
        },
      }
      const res = await hooks.onRequest(body, ctx)
      assert.equal(res, undefined)
      assert.equal(JSON.stringify(body), beforeJson)
      assert.equal(reports.length, 0)
      assert.ok(typeof ctx.state.magpieCompressCoreRequestId === "string" && ctx.state.magpieCompressCoreRequestId.length > 0)
      const reqId = ctx.state.magpieCompressCoreRequestId
      await hooks.onResponse({}, { ...ctx, success: true })
      const events = await readEvents()
      const req = events.find((e) => e.type === "request" && e.id === reqId)
      assert.ok(req, "tooLarge request telemetry must be persisted")
      assert.equal(req.tooLarge, true)
      assert.equal(req.maxBytes, 200)
      assert.equal(req.savedBytes, 0)
      assert.ok(req.strategies.every((s) => s.status === "skipped" && s.reason === "body_too_large"))
      const resp = events.find((e) => e.type === "response" && e.id === reqId)
      assert.ok(resp && resp.success === true, "onResponse correlation must remain intact")

      const normalBody = { model: "under-limit-hook", messages: [{ role: "user", content: bigText }] }
      const normalBefore = JSON.stringify(normalBody)
      const normalReports = []
      const normalCtx = {
        protocol: "chat",
        model: "under-limit-hook",
        agent: "node-test",
        session: "under-limit-session",
        origin: "local",
        state: {},
        report: (...args) => normalReports.push(args),
        options: {
          ...allOff,
          strategies: { ...allOff.strategies, lite: true },
          maxBytes: 100_000,
          telemetry: { enabled: true, samples: false },
          capture: false,
        },
      }
      const normalRes = await hooks.onRequest(normalBody, normalCtx)
      assert.notEqual(normalRes, undefined)
      assert.ok(JSON.stringify(normalRes).length < normalBefore.length)
      assert.equal(normalReports.length, 1)
      assert.equal(normalReports[0][0], "ready")
      assert.ok(normalReports[0][1] > 0)
      check("OBS-18 超限 body 跳过时 onRequest 返回 undefined 且保留 tooLarge 遥测，常规请求仍照常压缩", true)
    } finally {
      if (savedDataDir === undefined) delete process.env.COMPRESS_CORE_DATA_DIR
      else process.env.COMPRESS_CORE_DATA_DIR = savedDataDir
    }
  }
}
