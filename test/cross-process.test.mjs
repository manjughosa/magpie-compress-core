// File locks and persistence must coordinate independent module/process state.
import { spawn } from "node:child_process"
import { mkdtemp, readFile, writeFile, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createInterface } from "node:readline"
import { check } from "./helpers.mjs"
import { acquireLock, releaseLock } from "../lock-file.js"
import { createPersistentCcrStore, serializeCcrStore } from "../ccr-store-file.js"
import { makeStore, retrieveBlock, tryStoreBlock } from "../engines/ccr/index.js"

export const name = "cross-process"
const fixture = fileURLToPath(new URL("./fixtures/cross-process-worker.mjs", import.meta.url))

function worker(mode, dir, id) {
  const child = spawn(process.execPath, [fixture, mode, dir, id], {
    cwd: dir,
    env: {
      ...process.env,
      COMPRESS_CORE_DATA_DIR: dir,
      MAGPIE_CONFIG_DIR: join(dir, "config"),
      COMPRESS_CORE_NO_PUBLISH: "1",
      COMPRESS_CORE_NO_STATS: "0",
    },
    stdio: ["pipe", "pipe", "pipe"],
  })
  let stderr = ""
  let exited = false
  const messages = []
  const waiters = new Set()
  const lines = createInterface({ input: child.stdout })
  child.stderr.on("data", (data) => { stderr += data })
  lines.on("line", (line) => {
    const message = JSON.parse(line)
    messages.push(message)
    for (const wake of waiters) wake()
  })
  const closed = new Promise((resolve) => child.on("close", (code, signal) => {
    exited = true
    resolve({ code, signal })
    for (const wake of waiters) wake()
  }))
  let spawnError = null
  child.on("error", (error) => {
    spawnError = error
    for (const wake of waiters) wake()
  })
  const label = `${mode}/${id}`
  return {
    send(command, data = {}) { child.stdin.write(JSON.stringify({ command, ...data }) + "\n") },
    wait(type) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error(`${label}: timeout waiting for ${type}; ${stderr}`)), 10000)
        const finish = (error, message) => {
          clearTimeout(timer)
          waiters.delete(wake)
          if (error) reject(error)
          else resolve(message)
        }
        const wake = () => {
          const index = messages.findIndex((message) => message.type === type)
          if (index !== -1) finish(null, messages.splice(index, 1)[0])
          else if (spawnError || exited) finish(spawnError || new Error(`${label}: exited waiting for ${type}; ${stderr}`))
        }
        waiters.add(wake)
        wake()
      })
    },
    async stop() {
      if (!exited) {
        child.stdin.end(JSON.stringify({ command: "exit" }) + "\n")
        const timeout = setTimeout(() => child.kill(), 3000)
        try { await closed } finally { clearTimeout(timeout) }
      }
      const result = await closed
      check(`${label} child exits cleanly`, result.code === 0, stderr || `code=${result.code}, signal=${result.signal}`)
    },
  }
}

export async function run() {
  // Intentionally retained: this suite never recursively removes test files.
  const root = await mkdtemp(join(tmpdir(), "compress-core-cross-process-"))

  // Both lock holders are actual child processes. A second process must wait
  // until the first explicitly releases, and ownership must then change hands.
  {
    const dir = await mkdtemp(join(root, "lock-"))
    const a = worker("lock", dir, "a")
    const b = worker("lock", dir, "b")
    try {
      await Promise.all([a.wait("ready"), b.wait("ready")])
      a.send("acquire")
      check("lock: first child acquires", (await a.wait("acquired")).acquired)
      b.send("acquire")
      await b.wait("acquiring")
      b.send("status")
      check("lock: second child cannot enter while first holds", !(await b.wait("status")).held)
      a.send("release")
      await a.wait("released")
      check("lock: waiting child acquires after release", (await b.wait("acquired")).acquired)
      a.send("acquire")
      await a.wait("acquiring")
      a.send("status")
      check("lock: mutual exclusion also holds after ownership changes", !(await a.wait("status")).held)
      check("lock: contending child returns null at the bounded deadline", !(await a.wait("acquired")).acquired)
      b.send("release")
      await b.wait("released")
      a.send("acquire")
      check("lock: timed-out child can retry after release", (await a.wait("acquired")).acquired)
    } finally {
      await Promise.all([a.stop(), b.stop()])
    }
  }

  // An abandoned sidecar must not permanently disable persistence.
  {
    const dir = await mkdtemp(join(root, "stale-"))
    const file = join(dir, "shared.json")
    await writeFile(file + ".lock", "abandoned test lock")
    const old = new Date(Date.now() - 60000)
    await utimes(file + ".lock", old, old)
    const held = await acquireLock(file)
    try { check("lock: expired sidecar can be recovered", held !== null) }
    finally { await releaseLock(held) }
  }

  // Both persistent stores load the same empty baseline before either writes.
  // Even serialized writes then require merging entries from the other process.
  {
    const dir = await mkdtemp(join(root, "ccr-"))
    const file = join(dir, "ccr-store.json")
    const a = worker("ccr", dir, "a")
    const b = worker("ccr", dir, "b")
    let held = null
    try {
      const ready = await Promise.all([a.wait("ready"), b.wait("ready")])
      check("CCR: both children loaded the baseline before either wrote", ready.every((r) => r.loadedEntries === 0))
      held = await acquireLock(file)
      if (!held) throw new Error("could not stage CCR contention")
      a.send("flush")
      b.send("flush")
      await Promise.all([a.wait("flushing"), b.wait("flushing")])
      a.send("status")
      b.send("status")
      const pending = await Promise.all([a.wait("status"), b.wait("status")])
      check("CCR: both flushes wait for the shared file lock", pending.every((s) => s.flushing))
      await releaseLock(held)
      held = null
      const written = await Promise.all([a.wait("flushed"), b.wait("flushed")])
      check("CCR: both child flushes report durable success", written.every((r) => r.written === true))
      const fresh = createPersistentCcrStore(file)
      await fresh.ready
      for (const [index, id] of ["a", "b"].entries()) {
        const r = ready[index]
        check(`CCR: writer ${id} original survives both flushes`, retrieveBlock(fresh.get(), r.hash, id) === r.content)
        check(`CCR: writer ${id} retrieval count survives both flushes`, fresh.get().retrievalCounts.get(`${id} ${r.hash}`) === r.count)
      }
      check("CCR: fresh reader retains exactly both entries", fresh.get().entries.size === 2)
    } finally {
      await releaseLock(held)
      await Promise.all([a.stop(), b.stop()])
    }
  }

  // A child that loaded an entry and intentionally evicted it must not revive
  // the still-valid disk copy when merging additions from another process.
  {
    const dir = await mkdtemp(join(root, "ccr-eviction-"))
    const file = join(dir, "ccr-store.json")
    const seed = createPersistentCcrStore(file)
    await seed.ready
    const obsolete = tryStoreBlock(seed.get(), "known entry to evict", "seed")
    seed.persist()
    check("CCR eviction: known entry is initially durable", await seed.flushNow() === true)
    const key = `seed ${obsolete.hash}`
    const child = worker("ccr", dir, "a")
    try {
      const ready = await child.wait("ready")
      check("CCR eviction: child loaded the existing disk entry", ready.loadedEntries === 1)
      child.send("evict", { key })
      const evicted = await child.wait("evicted")
      check("CCR eviction: real retrieval API removed the known local entry", evicted.absent && evicted.evictions === 1)
      const before = JSON.parse(await readFile(file, "utf8"))
      check("CCR eviction: disk copy remains valid before flush",
        before.entries.some(([k, entry]) => k === key && entry.expiresAt > Date.now()))
      child.send("flush")
      check("CCR eviction: child flush succeeds", (await child.wait("flushed")).written === true)
      const after = JSON.parse(await readFile(file, "utf8"))
      check("CCR eviction: merge does not resurrect the known locally removed entry", !after.entries.some(([k]) => k === key))
      const fresh = createPersistentCcrStore(file)
      await fresh.ready
      check("CCR eviction: child's new original survives",
        retrieveBlock(fresh.get(), ready.hash, "a") === ready.content && fresh.get().entries.size === 1)
    } finally {
      await child.stop()
    }
  }

  // Add peer entries only after the child loaded its empty baseline. The merge
  // must retain the live peer entry while dropping an already expired one.
  {
    const dir = await mkdtemp(join(root, "ccr-expired-peer-"))
    const file = join(dir, "ccr-store.json")
    const child = worker("ccr", dir, "a")
    try {
      const ready = await child.wait("ready")
      check("CCR expiry: child loaded before peer entries were persisted", ready.loadedEntries === 0)
      const peer = makeStore()
      const live = tryStoreBlock(peer, "live peer original", "live-peer")
      const expired = tryStoreBlock(peer, "expired peer original", "expired-peer", { now: 0 })
      await writeFile(file, JSON.stringify(serializeCcrStore(peer)))
      const before = JSON.parse(await readFile(file, "utf8"))
      const expiredKey = `expired-peer ${expired.hash}`
      check("CCR expiry: expired entry is physically present before merge",
        before.entries.some(([key, entry]) => key === expiredKey && entry.expiresAt < Date.now()))
      child.send("flush")
      check("CCR expiry: child flush succeeds", (await child.wait("flushed")).written === true)
      const after = JSON.parse(await readFile(file, "utf8"))
      check("CCR expiry: expired disk entry is not copied into the merged file", !after.entries.some(([key]) => key === expiredKey))
      const fresh = createPersistentCcrStore(file)
      await fresh.ready
      check("CCR expiry: live peer and child originals both survive",
        retrieveBlock(fresh.get(), live.hash, "live-peer") === "live peer original" &&
        retrieveBlock(fresh.get(), ready.hash, "a") === ready.content && fresh.get().entries.size === 2)
    } finally {
      await child.stop()
    }
  }

  // Stats workers prime sequentially, then record different pending deltas.
  // Start both flushes behind an actual file lock so the old unlocked writer is
  // deterministically rejected even when filesystem scheduling hides lost totals.
  {
    const dir = await mkdtemp(join(root, "stats-"))
    const file = join(dir, "stats.json")
    const a = worker("stats", dir, "a")
    let b = null
    let held = null
    try {
      const ar = await a.wait("ready")
      b = worker("stats", dir, "b")
      const br = await b.wait("ready")
      check("stats: both children have pending events before either flushes", ar.pending === 2 && br.pending === 3)
      const baseline = await readFile(file, "utf8")
      held = await acquireLock(file)
      if (!held) throw new Error("could not stage stats contention")
      a.send("flush")
      b.send("flush")
      await Promise.all([a.wait("flushing"), b.wait("flushing")])
      a.send("status")
      b.send("status")
      const pending = await Promise.all([a.wait("status"), b.wait("status")])
      check("stats: both flushes wait for the shared file lock", pending.every((s) => s.flushing))
      check("stats: held lock prevents any on-disk update", await readFile(file, "utf8") === baseline)
      await releaseLock(held)
      held = null
      await Promise.all([a.wait("flushed"), b.wait("flushed")])
      const stats = JSON.parse(await readFile(file, "utf8"))
      check("stats: both writers' request and byte totals survive",
        stats.requests === 5 && stats.beforeBytes === 800 && stats.afterBytes === 320 && stats.savedBytes === 480,
        `requests=${stats.requests}, before=${stats.beforeBytes}, after=${stats.afterBytes}, saved=${stats.savedBytes}`)
      check("stats: both writers' token and failure totals survive", stats.savedTokens === 120 && stats.failOpen === 3)
      check("stats: each writer's strategy totals survive",
        stats.strategies["strategy-a"]?.runs === 2 && stats.strategies["strategy-a"]?.savedBytes === 120 &&
        stats.strategies["strategy-b"]?.runs === 3 && stats.strategies["strategy-b"]?.savedBytes === 360)
      check("stats: each writer's recent entries survive",
        stats.recent.length === 5 && stats.recent.filter((r) => r.model === "writer-a").length === 2 &&
        stats.recent.filter((r) => r.model === "writer-b").length === 3)
      // Repeating forced flush with no new records must not count deltas twice.
      a.send("flush")
      b.send("flush")
      await Promise.all([a.wait("flushed"), b.wait("flushed")])
      const again = JSON.parse(await readFile(file, "utf8"))
      check("stats: empty follow-up flushes do not duplicate counters", again.requests === 5 && again.savedBytes === 480)
    } finally {
      await releaseLock(held)
      await Promise.all([a.stop(), b?.stop()])
    }
  }

  // A lock timeout must preserve the entire in-memory delta. Retrying after
  // release commits it exactly once, without having to record another event.
  {
    const dir = await mkdtemp(join(root, "stats-timeout-"))
    const file = join(dir, "stats.json")
    const child = worker("stats", dir, "a")
    let held = null
    try {
      await child.wait("ready")
      const baseline = await readFile(file, "utf8")
      held = await acquireLock(file)
      if (!held) throw new Error("could not stage stats timeout")
      child.send("flush")
      await child.wait("flushed")
      check("stats timeout: disk remains unchanged after unsuccessful flush", await readFile(file, "utf8") === baseline)
      child.send("snapshot")
      const pending = (await child.wait("snapshot")).summary
      check("stats timeout: request and byte deltas remain pending",
        pending.requests === 2 && pending.beforeBytes === 200 && pending.afterBytes === 80 && pending.savedBytes === 120)
      check("stats timeout: strategy and recent deltas remain pending",
        pending.strategies["strategy-a"]?.runs === 2 && pending.strategies["strategy-a"]?.savedBytes === 120 && pending.recent.length === 2)
      await releaseLock(held)
      held = null
      child.send("flush")
      await child.wait("flushed")
      const after = JSON.parse(await readFile(file, "utf8"))
      check("stats timeout: retry persists the original pending delta",
        after.requests === 2 && after.savedBytes === 120 && after.savedTokens === 30 &&
        after.strategies["strategy-a"]?.runs === 2 && after.recent.length === 2)
      child.send("snapshot")
      check("stats timeout: successful retry clears the pending delta", (await child.wait("snapshot")).summary.requests === 0)
      child.send("flush")
      await child.wait("flushed")
      const again = JSON.parse(await readFile(file, "utf8"))
      check("stats timeout: another flush does not duplicate the retried delta", again.requests === 2 && again.savedBytes === 120)
    } finally {
      await releaseLock(held)
      await child.stop()
    }
  }
}
