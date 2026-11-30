// A rolling summary of what compression saved, kept in this plugin's own
// folder under magpie's config directory.
//
// It used to be written back into this plugin's entry in magpie's
// `plugins.json`, because a page runs with `connect-src 'none'` and
// `magpie.options` was the only channel it could read. That file is magpie's:
// writing it fights magpie's lock, puts up to 2 MB of lab text into a file
// meant for settings, and every write bumps its stamp, which restarts the hooks
// host — a fresh host then flushes on its next request, and the host can end up
// restarting once per request. The gateway maintainer asked for this file to be
// ours, so it is: `<config>/magpie/compress-core/stats.json`, beside the
// request log and the captures.
//
// The page can no longer read the numbers through `magpie.options`; it shows
// the file it can be read from instead. That is the trade the review asked
// for, and it is the right way round: settings stay magpie's, data stays ours.
import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises"
import { join } from "node:path"
import { homedir } from "node:os"
import { telemetryDir } from "./telemetry-store.js"
import { publishPageScript } from "./page-publish.js"
import { acquireLock, releaseLock } from "./lock-file.js"

const FLUSH_MS = 30_000        // at most one write every half minute
const KEEP_RECENT = 50
const PAGE_RECENT_MAX = 15
const MAX_BYTES = 4_000_000    // refuse to parse an implausibly large file

export function configDir() {
  const xdg = process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, "magpie") : null
  return process.env.MAGPIE_CONFIG_DIR || xdg || join(homedir(), ".config", "magpie")
}

// 与本插件的请求日志、快照同目录：<config>/magpie/compress-core。
const statsFile = () => join(telemetryDir(), "stats.json")
export const statsPath = statsFile

function blank() {
  return {
    at: null,
    requests: 0,
    beforeBytes: 0,
    afterBytes: 0,
    savedBytes: 0,
    savedTokens: 0,
    failOpen: 0,
    strategies: {},
    recent: [],
    captures: [],
    lab: null,
    labBusy: null,
    ccr: null,
    capture: { count: 0, dropped: 0 },
  }
}

let summary = blank()
let lastFlushAt = 0   // the first compressed request writes the summary at once
let inFlight = false
// Set by the page's "clear captures" command: the next flush drops the whole
// stored list instead of merging into it.
let capturesCleared = false

// Set by the page's "clear logs" command: the next flush starts the running
// totals over instead of adding this process's increment to what is on disk.
// The capture list is a different command's business and stays untouched.
let totalsCleared = false

export function clearTotals() {
  summary.requests = 0
  summary.beforeBytes = 0
  summary.afterBytes = 0
  summary.savedBytes = 0
  summary.savedTokens = 0
  summary.failOpen = 0
  summary.strategies = {}
  summary.recent = []
  summary.ccr = null
  totalsCleared = true
}

const num = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function uniqBy(list, keyOf) {
  const seen = new Set()
  const out = []
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== "object") continue
    const k = keyOf(item)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(item)
  }
  return out
}

const recentKey = (r) => `${r.ts}|${r.model || ""}|${num(r.beforeBytes)}`
const captureKey = (c) => String(c.id || "")

function mergeStrategies(base, delta) {
  const out = {}
  for (const src of [base, delta]) {
    for (const id of Object.keys(src || {})) {
      const slot = src[id]
      if (!slot || typeof slot !== "object") continue
      const into = out[id] || (out[id] = { runs: 0, savedBytes: 0 })
      into.runs += num(slot.runs)
      into.savedBytes += num(slot.savedBytes)
    }
  }
  return out
}

// The Bun companion is not guaranteed to keep this module alive between
// requests: a fresh instance starts from a blank summary and would overwrite
// every number already on disk. Flush therefore treats the stored stats as the
// base and this process's summary as the increment, then clears the increment.
function merge(base, delta) {
  const stored = base && typeof base === "object" ? base : blank()
  // A totals clear wins over whatever is on disk, but only for the counters:
  // the capture list and the lab slot belong to other writers.
  const b = totalsCleared
    ? { ...stored, requests: 0, beforeBytes: 0, afterBytes: 0, savedBytes: 0, savedTokens: 0, failOpen: 0, strategies: {}, recent: [], ccr: null }
    : stored
  const d = delta && typeof delta === "object" ? delta : blank()
  const captures = capturesCleared
    ? []
    : uniqBy([...(d.captures || []), ...(b.captures || [])], captureKey).slice(0, 50)
  return {
    at: new Date().toISOString(),
    requests: num(b.requests) + num(d.requests),
    beforeBytes: num(b.beforeBytes) + num(d.beforeBytes),
    afterBytes: num(b.afterBytes) + num(d.afterBytes),
    savedBytes: num(b.savedBytes) + num(d.savedBytes),
    savedTokens: num(b.savedTokens) + num(d.savedTokens),
    failOpen: num(b.failOpen) + num(d.failOpen),
    strategies: mergeStrategies(b.strategies, d.strategies),
    recent: uniqBy([...(d.recent || []), ...(b.recent || [])], recentKey).slice(0, KEEP_RECENT),
    captures,
    lab: d.lab != null ? d.lab : b.lab != null ? b.lab : null,
    labBusy: d.labBusy != null ? d.labBusy : b.labBusy != null ? b.labBusy : null,
    ccr: d.ccr != null ? d.ccr : b.ccr != null ? b.ccr : null,
    capture: b.capture || d.capture || { count: 0, dropped: 0 },
  }
}

// What the panel draws with, and nothing more: `page/view.js`'s meter reads the
// totals and up to PAGE_RECENT_MAX text-free recent summaries (used when capture
// is off), its cards read each strategy's runs and bytes, and the status bar reads
// read-only CCR gate/store metadata. Request text never enters this file.
function pageSummary(s) {
  const c = s && typeof s === "object" ? s : blank()
  const recent = Array.isArray(c.recent) ? c.recent.slice(0, PAGE_RECENT_MAX) : []
  const ccr = c.ccr && typeof c.ccr === "object"
    ? {
        mode: typeof c.ccr.mode === "string" ? c.ccr.mode : null,
        reason: typeof c.ccr.reason === "string" ? c.ccr.reason : null,
        status: typeof c.ccr.status === "string" ? c.ccr.status : null,
        storeEntries: num(c.ccr.storeEntries),
        storeBytes: num(c.ccr.storeBytes),
        at: typeof c.ccr.at === "string" ? c.ccr.at : null,
      }
    : null
  return {
    at: c.at || null,
    requests: num(c.requests),
    beforeBytes: num(c.beforeBytes),
    afterBytes: num(c.afterBytes),
    savedBytes: num(c.savedBytes),
    savedTokens: num(c.savedTokens),
    failOpen: num(c.failOpen),
    strategies: mergeStrategies(c.strategies, {}),
    recent,
    ccr,
  }
}

// The stored list outlives this process, so "clear" cannot be a write into
// summary.captures alone: it must also win over what is on disk.
export function clearCaptureIndex() {
  summary.captures = []
  capturesCleared = true
}

// A test run must never touch the real files.
const off = () => process.env.COMPRESS_CORE_NO_STATS === "1"

export function record(event, ccrMeta) {
  if (off() || !event || typeof event !== "object") return
  const before = Number(event.beforeBytes) || 0
  const after = Number(event.afterBytes) || 0
  const saved = Number.isFinite(event.savedBytes) ? Number(event.savedBytes) : Math.max(0, before - after)

  summary.requests += 1
  summary.beforeBytes += before
  summary.afterBytes += after
  summary.savedBytes += saved
  summary.savedTokens += Math.max(
    0,
    (Number(event.estimatedBeforeTokens) || 0) - (Number(event.estimatedAfterTokens) || 0),
  )
  if (event.failOpen) summary.failOpen += 1

  const hits = []
  let skipReason = null
  for (const s of event.strategies || []) {
    if (!s || typeof s.id !== "string") continue
    const slot = summary.strategies[s.id] || (summary.strategies[s.id] = { runs: 0, savedBytes: 0 })
    const removed = Math.max(0, Number(s.savedBytes) || 0)
    if (s.enabled === true && removed > 0) slot.runs += 1
    slot.savedBytes += removed
    if (s.status === "hit") hits.push(s.id)
    else if (s.id === "ccr" && s.enabled === true && s.reason === "no_retrieve_tool") skipReason = "no_retrieve_tool"
  }

  summary.recent.unshift({
    ts: typeof event.ts === "string" ? event.ts : new Date().toISOString(),
    model: event.model || "",
    agent: event.agent || "",
    protocol: event.protocol || "",
    beforeBytes: before,
    afterBytes: after,
    savedBytes: saved,
    totalMs: Number(event.totalMs) || 0,
    failOpen: event.failOpen ? 1 : 0,
    hits,
    skipReason,
  })
  if (summary.recent.length > KEEP_RECENT) summary.recent.length = KEEP_RECENT

  if (ccrMeta && typeof ccrMeta === "object") {
    summary.ccr = {
      mode: typeof ccrMeta.mode === "string" ? ccrMeta.mode : null,
      reason: typeof ccrMeta.reason === "string" ? ccrMeta.reason : null,
      status: typeof ccrMeta.status === "string" ? ccrMeta.status : null,
      storeEntries: num(ccrMeta.storeEntries),
      storeBytes: num(ccrMeta.storeBytes),
      at: typeof event.ts === "string" ? event.ts : new Date().toISOString(),
    }
  }

  if (Date.now() - lastFlushAt >= FLUSH_MS) void flush()
}

export async function flush(force = false) {
  if (off()) return
  if (inFlight) {
    if (!force) return
    // 强制写（清空命令用的那种）不能被一次正在进行的写静默挡掉：等它落地，
    // 最多 500ms。非强制写维持原语义——直接放弃，下一轮再说。
    for (let i = 0; i < 50 && inFlight; i++) await new Promise((r) => setTimeout(r, 10))
    if (inFlight) return
  }
  const now = Date.now()
  if (!force && now - lastFlushAt < FLUSH_MS) return
  inFlight = true
  const path = statsFile()
  const tmp = path + ".tmp"
  let flushed = null
  let clearedBefore = capturesCleared
  let totalsBefore = totalsCleared
  let committed = false
  let next = null
  let held = null
  try {
    await mkdir(telemetryDir(), { recursive: true })
    // Serialize the whole read/merge/write, including the shared temporary file.
    // If busy, keep this process's delta untouched for its next flush.
    held = await acquireLock(path)
    if (!held) return
    let stored = null
    let unreadable = false
    try {
      const text = await readFile(path, "utf8")
      if (text.length <= MAX_BYTES) stored = JSON.parse(text)
      else unreadable = true
    } catch (error) {
      // A missing file is a fresh start. A file that exists but cannot be read or
      // parsed (a half-written file, a lock) is not: starting over would silently
      // reset the running totals. Leave it alone and retry on the next flush.
      if (error && error.code !== "ENOENT") unreadable = true
    }
    if (unreadable) return
    next = merge(stored, summary)
    // Swap the in-memory summary out synchronously, before the write is awaited:
    // records that arrive while the write is in flight land in the fresh summary,
    // instead of being wiped when this one is cleared afterwards.
    flushed = summary
    summary = blank()
    capturesCleared = false
    totalsCleared = false
    await writeFile(tmp, JSON.stringify(next, null, 2) + "\n", "utf8")
    await rename(tmp, path)
    // On disk from here on. A failure after this point (the page publish) must not
    // put the increment back, or the next flush would count it twice.
    committed = true
    lastFlushAt = now
  } catch {
    if (!committed) {
      if (flushed) summary = merge(flushed, summary)
      capturesCleared = clearedBefore
      totalsCleared = totalsBefore
      try { await unlink(tmp) } catch {}
    }
  } finally {
    await releaseLock(held)
    inFlight = false
  }
  if (committed && next) {
    // Best effort: the page cannot read the file, so the part it draws with goes
    // beside it. A publish failure is not a stats failure.
    try { await publishPageScript("compress-stats.js", "__COMPRESS_CORE_STATS__", pageSummary(next)) } catch {}
  }
}

export function snapshot() {
  return summary
}
