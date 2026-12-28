# Changelog

## 0.5.19 — 2026-12-28

- **CCR retrieval handling & tool restriction guards**: honor `tool_choice` (`none`, forced unrelated functions, `allowed_tools`), MCP `allowed_tools`, and Gemini `functionCallingConfig.mode === "NONE"` before folding; recognize Codex Responses Lite leading `additional_tools` (`direct`), Magpie Hub `find_tools`/`call_tool` (`indirect`), Antigravity `<mcp_servers>` `magpie` sections, and clipped `mcp__magpie` deferred namespace tails. Thanks to arrry-07 (#10).
- **CCR before session-dedup**: swap `ccr` (`stackPriority: 3`) ahead of `session-dedup` (`4`) so dedup only references text that survived CCR folding and newly retrieved CCR tool results remain readable.
- **Per-model strategy exclusions & store/hook hardening**: add opt-in `modelStrategyDenylist` (full case-insensitive model identifier matching, telemetry reason `model_denylist`), linear `Map` merging for `retrievalCounts` under the store lock, stricter `guardPreservedSegments` restore validation, `requestKind` telemetry, and reused `before` snapshots in `observability.hooks.js`.
- **Preserved-system scoping & gate alignment**: scope CCR inline retrieval hints strictly to `preserve.system: true` (keeping `[CCR protocol]` injection when only `preserve.lastTurns` is set), forward the unmasked body snapshot to `session-dedup` so its fuzzy gate stays aligned with CCR, strip trailing inline hints in `restoreCcr()`, and bump page static asset `?v=0.5.19`.

## 0.5.18 — 2026-12-14

- **Cross-protocol & CLI envelope flattening**: expand `rtk`, `leanctx-structured`, `headroom`, and `ionizer` across Chat, Anthropic, Responses, and Gemini, and enhance `adapter.js` (`splitToolEnvelope`) to unwrap Codex `Chunk ID:` + optional `Warning: truncated output` / `Total output lines` headers as well as Agy `Command exited ... Command output:` and `Showing lines ...` sequential line-number prefixes. Raise `headroom.stackPriority` to `8` ahead of `rtk` and normalize key ordering in `pipeline.js` (`canonicalValue`) for lossless round-trip checks.
- **Agy CCR gate & OmniGlyph unlock**: normalize `routedMcpRetrieve` schema detection in `harness.js` (`parametersJsonSchema` + case-insensitive types) so Agy 1.5.25 resolves CCR as `deferred`, and lift Anthropic-only / `claude-fable-5`-only gates on `omniglyph` across all 4 protocols and vision models (`LLMLingua-2` stays in the registry untouched).
- **LLM Compressor robustness & live model picker**: filter `<240`-char prose fragments, cap concurrency to 4 chunks per request in `engines/llm.js`, bypass `[compress-core-llm-internal]` requests in `observability.hooks.js` and `compress-core.middleware.js`, publish local `/v1/models` to `page/compress-models.js`, and render a synced dropdown + text input picker in Custom Strategies.
- **Three-layer conflict warnings & cache busting**: add unified conflict rules (`rtk`/`ionizer`, `headroom`/`rtk`, `omniglyph` preemption, `>=3` lossy prose stacking) in `page/view.js`, rendering an actionable top conflict banner with quick-disable buttons, inline row tags, and pipeline order hints, plus `?v=0.5.18` asset cache-busting across HTML entrypoints.

## 0.5.17 — 2026-12-13

- **Size-skip hook reply**: when `runPipeline()` marks a request as `tooLarge`, `observability.hooks.js` now preserves size-skip telemetry, stats, optional capture handling, and `onResponse` correlation, then returns `undefined` before `Object.assign()` and `ctx.report()`. This prevents echoing oversized bodies back over Magpie's 32 MiB plugin-host reply limit. Thanks to arrry-07 for the report, host measurements, and isolated repro (#8).
- **Regression coverage**: add hook-boundary tests in `test/observability.test.mjs` (`OBS-18`) covering low-`maxBytes` size skip (`undefined` return + preserved `tooLarge` telemetry + `onResponse` correlation) alongside an ordinary under-limit compression control.

## 0.5.16 — 2026-12-09

- **Codex CCR retrieval**: recognize the standalone `mcp__ccr_retrieve` namespace in Codex's deferred tool summary when the request provides client ToolSearch or developer incremental tool declarations. This lets eligible history fold before the retrieve tool is loaded. Aggregated Magpie declarations and already-loaded tools keep their existing paths.
- **Regression coverage**: verify standalone and incremental requests through persistent storage and real MCP stdio. Removed, truncated, and unrelated namespace declarations still leave the original history intact.

## 0.5.13 — 2026-12-02

- **Lab protocol selector & strategy auto-switching**: add a request protocol selector (`chat`, `anthropic`, `responses`, `gemini`) to the Lab view in both `page/index.html` and `page/settings.html`, wire it through `page/audit.js`, `page/lab-engine.js`, and `lab.js`, auto-switch to `anthropic` for `omniglyph` and `responses` for `codex-responses`, and update JSON placeholders per protocol.
- **Complete Lab skip reasons**: fill in missing Chinese and English Lab skip explanations (`no_retrieve_tool`, all `image_*` / `no_eligible_image_text` reasons, `body_too_large`, `failed_open`, and updated `protocol_not_responses`), rebuild `page/lab-engine.bundle.js`, and add multi-protocol / bundle regression tests in `test/lab.test.mjs`.

## 0.5.12 — 2026-12-02

- **Localized strategy config fields**: translate the remaining 5 English-only config field labels and descriptions in `ccr` (`minChars`, `retrievalRampFactor`) and `relevance` (`overlapThreshold`, `budgetPercent`, `boilerplateWeight`) into Chinese while preserving their English strings in `FIELD_EN` (`page/view.js`).
- **Page artifacts & i18n guard**: rebuild `page/engines.js` and `page/lab-engine.bundle.js`, and add real-catalog bilingual field assertions in `test/page-i18n.test.mjs` so neither Chinese nor English mode leaks untranslated field metadata.

## 0.5.11 — 2026-12-01

- **Shared page controller**: extract the duplicated view/state/save/diff controller from `page/app.js` and `page/panel.js` into `page/shared.js`, keeping `app.js` and `panel.js` as thin entrypoints and updating `index.html`, `settings.html`, `usage.html`, and page regression tests.

## 0.5.10 — 2026-12-01

- **Hot-path savings**: avoid unnecessary `clone(body)` in `guardPreservedSegments` when no segments are protected, and reuse `beforeSha256` as `afterSha256` on no-op requests where no strategy hit.
- **Text-free visibility & CCR status**: publish up to 15 text-free recent request summaries and read-only CCR gate/store metadata (`mode`, `storeEntries`, `storeBytes`) in `compress-stats.js`. When full snapshots are off/empty, the panel now shows the text-free summary rows and a compact `#ccrStatusBar`.
- **Strategy grouping**: group the 16 strategies in Custom Strategies into Lossless, Tool & structured output, Lossy prose compression, and Experimental & optional sections while preserving pipeline execution order numbers.

## 0.5.9 — 2026-12-01

- **Clear buttons UX**: after two-step confirmation, `#clearCaptures` and `#clearTelemetry` now enter a disabled pending state ("Waiting for next request" / "待下个请求执行") and show an inline status banner (`#clearNotice`) above the session list explaining that execution runs on the next local request through Magpie and clears once published stats/captures update. Added regression tests covering both `page/app.js` and `page/panel.js`.

## 0.5.8 — 2026-11-30

- **CCR protocol instruction idempotency**: check `body.systemInstruction.parts` (Gemini) and `{ type: "text", text }` blocks in array `body.system` (Anthropic) before injecting `[CCR protocol]`, preventing duplicate protocol instructions on re-entry. Added regression tests and refreshed `page/lab-engine.bundle.js`.

## 0.5.7 — 2026-11-29

- **Capture opt-in**: ship `capture: false` so saving the factory Options does not enable full-conversation snapshots. Both READMEs now describe the opt-in behavior; existing explicit capture settings are unchanged.
- **Clean packaging**: exclude `engines/**/*.bak*` from npm files. A seeded package fixture verifies both plain and timestamped engine backups stay out while runtime modules still ship.
- **Cross-process persistence**: keep another host's newly persisted CCR originals when merging under the file lock, while preserving local eviction of known entries. Stats now takes the same sidecar lock across read/merge/write, retaining pending increments when the lock is busy.
- **Regression evidence**: register real child-process contention tests for lock ownership, timeout/retry, stale-lock recovery, concurrent CCR originals/counts, concurrent statistics, and idempotent follow-up writes. Added a contract check that shipped Options keep capture off.

## 0.5.6 — 2026-11-29

- **CCR current input**: add `preserveCurrentTurn`, enabled by default. Content after the last assistant message is kept verbatim; with no assistant, all content is preserved. Set it to `false` to restore all-turn folding. Existing global preservation and size thresholds are unchanged. Protected content may fold once it becomes history, with a corresponding prompt-cache prefix change. This does not rewrite existing markers or protect the last assistant message itself. Thanks to aEgoist for the report and proposed guard (#5).
- **Validation and UI**: cover default protection, explicit opt-out, historical retrieval, multiple content blocks, and global-preservation composition across Chat, Anthropic, Responses and Gemini. Expose the switch in the generated page catalog and lab bundle.
- **Packaging**: renamed from `@magpie-community/middleware-compress-core` to `magpie-compress-core`, published by the author from this repository. The plugin data directory is unchanged (`magpie/compress-core/`).

## 0.5.5 — 2026-11-13

- **CCR defaults**: `minChars` is now 2000 rather than upstream's 600. The two thresholds are ANDed — a block folds only when it is at least `minChars` characters **and** `minBlockBytes` bytes — so in CJK text, where one character is three UTF-8 bytes, 600 characters against a 2048-byte floor meant a normal Chinese answer of roughly 683 characters was swapped for a marker and became unreadable on the next turn. 2000 leaves ordinary Chinese and English replies intact while tool output and long logs still fold. `minBlockBytes` stays at 2048, so English behaviour is unchanged.

## 0.5.4 — 2026-11-12

- **Native Codex tool search**: recognize loaded CCR definitions in typed `input[].tools` contracts (`tool_search_output`) and nested `namespace` tools. The old gate stayed `none` even after successful tool discovery and retrieval. Definitions not yet loaded still fail closed.
- **Contract boundaries**: namespace group names, user text and ordinary tool output cannot enable CCR. Matrix regressions verify compression, retrieval instructions, and negative cases.
- **Cross-platform retrieval acceptance**: every positive harness fixture now persists its originals, starts the real MCP server over stdio, and compares each returned block byte-for-byte. Node and Bun run the same matrix on Ubuntu and Windows CI.

## 0.5.3 — 2026-11-12

- **CCR gate**: `deferred` now also reads the content block array of a system/developer message (explicit `text` / `input_text` blocks only; other messages and block types are still not scanned) — verified against a native Claude CLI loopback request (`none` before, `deferred` after). codex is off the indirect allowlist: a shell or `exec_command` alone is not a retrieval channel, so codex must declare the retrieve tool or match a deferred manifest; `indirect` stays a declaration heuristic, not proof of reachability.
- **CCR safety**: the Bun host skips blocks the store cannot persist (**strictly above** the 512KiB cap; a block of exactly 512KiB is still written), `await`s the store being ready before compressing instead of skipping while it is not ready, and keeps the original body when the flush fails. A marker is published only after its original is flushed, but that is not a promise retrieval can never fail — TTL expiry and eviction still apply. The pipeline validates only the segments this request actually replaced and rolls back to the pre-ccr snapshot (not the whole pre-pipeline body) when the mapping does not match.
- **Docs**: indirect reach is not proof of retrieval, historical hit rates are snapshots rather than universal client health, and a host whose `/mcp/run/ccr-retrieve` returns 404 is best served by setting ccr-retrieve to direct (stdio) in the Library; whether each client is repaired has to be verified independently, not inferred from the code-side fix.

## 0.5.2 — 2026-11-11

- **lite**: trim trailing spaces before CR, CRLF and Unicode line separators as well as LF. Keep the original fold-then-trim order, whitespace-only messages and long-space linear-time behavior. Added regression cases and rebuilt the lab bundle.

## 0.5.1 — 2026-11-11

- **Diff viewer**: deleting or adding repeated lines, or changing line order, no longer reports identical text. Both page entry points locate the first change even beyond the initial 40-line window, with Chinese and English explanations.
- **Accessibility**: Space and Enter on a strategy switch keep the button's native activation instead of expanding the parent row. Keyboard expansion of the row itself still works.
- **Packaging**: include the CCR persistence module, file-lock helper and retrieve MCP server; exclude the machine-generated CCR installation status script.
- **Tests**: add page interaction regressions and package checks for runtime imports and generated-file exclusions, including a seeded package fixture.
- **Documentation**: correct strategy/panel metadata and describe the current language default and published statistics.

## 0.5.0 — 2026-11-06

- **Documentation**: every Markdown document in the repository now has an English counterpart, with a language link at the top of each file. The English README was resynchronized with the Chinese one.
- **UI**: the page, settings panel and usage panel follow the browser language (`zh` / `en`); a header `EN` / `中文` switch changes language in place and remembers the choice. Strategy descriptions, parameter labels, the lab and the diff dialog are translated.
- **lite**: `compressToolResults` now also truncates array-shaped tool content part by part. The switch remains lossy and off by default; string and Anthropic `tool_result` behavior is unchanged.
- **CCR scope**: the panel documents that tool-output compression is intentionally excluded from CCR because replacing tool output with retrieval markers can break the agent tool loop.
- **Docs fixes**: corrected `capture`'s installed default, `read-lifecycle` priority, the Safe preset membership, and suite-count wording.
- **Tests**: added `page-i18n`; the full suite now passes under both Node and Bun.

## 0.4.0

- Baseline before the bilingual UI and documentation pass.
