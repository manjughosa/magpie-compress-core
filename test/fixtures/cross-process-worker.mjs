// Real child-process fixture. All writable paths are supplied by the suite.
import { createInterface } from "node:readline"
import { join } from "node:path"
import { acquireLock, releaseLock } from "../../lock-file.js"

const [mode, dir, id] = process.argv.slice(2)
if (!dir || !["lock", "ccr", "stats"].includes(mode)) throw new Error("invalid worker arguments")
process.env.COMPRESS_CORE_DATA_DIR = dir
process.env.MAGPIE_CONFIG_DIR = join(dir, "config")
process.env.COMPRESS_CORE_NO_PUBLISH = "1"
process.env.COMPRESS_CORE_NO_STATS = "0"

const send = (type, data = {}) => process.stdout.write(JSON.stringify({ type, ...data }) + "\n")
let held = null
let flushing = false
let flush
let evict
let snapshot
let ready = {}

if (mode === "ccr") {
  const { createPersistentCcrStore } = await import("../../ccr-store-file.js")
  const { tryStoreBlock, recordRetrieval, retrieveBlock } = await import("../../engines/ccr/index.js")
  const persistent = createPersistentCcrStore(join(dir, "ccr-store.json"))
  await persistent.ready
  const loadedEntries = persistent.get().entries.size
  const content = `original from writer ${id}\n`.repeat(100)
  const stored = tryStoreBlock(persistent.get(), content, id)
  if (!stored.stored) throw new Error("fixture block was not stored")
  const count = id === "a" ? 2 : 3
  for (let i = 0; i < count; i++) recordRetrieval(persistent.get(), stored.hash, id)
  ready = { hash: stored.hash, content, count, loadedEntries }
  evict = (key) => {
    const store = persistent.get()
    const entry = store.entries.get(key)
    if (!entry) throw new Error("eviction target was not loaded")
    // Exercise real local eviction without waiting for wall-clock TTL expiry;
    // the untouched disk entry remains valid under the writer's actual clock.
    const original = retrieveBlock(store, entry.hash, entry.principalId, entry.expiresAt)
    return { absent: original === null && !store.entries.has(key), evictions: store.lifecycle.expiredEvictions }
  }
  flush = async () => {
    persistent.persist()
    return await persistent.flushNow()
  }
} else if (mode === "stats") {
  const stats = await import("../../stats-writer.js")
  // Prime the throttle without recording an event: record() must not launch an
  // automatic flush before the parent's start barrier. Workers prime in order.
  await stats.flush(true)
  const events = id === "a" ? 2 : 3
  const beforeBytes = id === "a" ? 100 : 200
  const afterBytes = id === "a" ? 40 : 80
  for (let i = 0; i < events; i++) {
    stats.record({
      ts: `2030-01-01T00:00:0${i}.000Z`, model: `writer-${id}`,
      beforeBytes, afterBytes, savedBytes: beforeBytes - afterBytes,
      estimatedBeforeTokens: beforeBytes / 4, estimatedAfterTokens: afterBytes / 4,
      failOpen: id === "b",
      strategies: [{ id: `strategy-${id}`, enabled: true, savedBytes: beforeBytes - afterBytes }],
    })
  }
  ready = { events, pending: stats.snapshot().requests }
  flush = async () => { await stats.flush(true); return true }
  snapshot = stats.snapshot
}

const input = createInterface({ input: process.stdin })
input.on("line", (line) => {
  void (async () => {
    const { command, key } = JSON.parse(line)
    if (command === "acquire") {
      send("acquiring")
      held = await acquireLock(join(dir, "shared.json"))
      send("acquired", { acquired: held !== null })
    } else if (command === "release") {
      await releaseLock(held)
      held = null
      send("released")
    } else if (command === "flush") {
      flushing = true
      send("flushing")
      const written = await flush()
      flushing = false
      send("flushed", { written })
    } else if (command === "evict") {
      send("evicted", evict(key))
    } else if (command === "snapshot") {
      send("snapshot", { summary: snapshot() })
    } else if (command === "status") {
      // A bounded observation window proves a blocked operation remains live;
      // ordering the positive assertions still uses explicit stdin barriers.
      await new Promise((resolve) => setTimeout(resolve, 150))
      send("status", { flushing, held: held !== null })
    } else if (command === "exit") {
      await releaseLock(held)
      input.close()
      process.stdin.destroy()
    } else {
      throw new Error(`unknown command ${command}`)
    }
  })().catch((error) => {
    process.stderr.write(error.stack + "\n")
    process.exitCode = 1
    input.close()
    process.stdin.destroy()
  })
})
send("ready", ready)
