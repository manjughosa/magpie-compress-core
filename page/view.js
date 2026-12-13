// 面板的纯函数层：把 catalog 元数据 + 运行时统计合成卡片模型。
// 不碰 DOM，可以直接在 node 里 eval 后用假数据测。
(function () {
  "use strict"

  var CAT = globalThis.CompressCatalog || { engines: [], order: [], presets: [] }

  var TEXT = {
    en: {
      title: "Compression",
      subtitle: "Shrinks what leaves for the model. Every strategy runs in order, cheapest first.",
      presets: { off: "Off", safe: "Safe", custom: "Custom", all: "All" },
      presetHint: {
        off: "Ships everything as-is. As long as the wallet holds, the model gets to read every last bit of nonsense.",
        safe: "Nothing gets dropped. Want every word kept and huge savings anyway? Only if you chat entirely in whitespace.",
        custom: "Hand-built compression pipeline. Savings are yours; if it flattens the model into a rock, don't open an issue.",
        all: "Everything on, lossy strategies included. Brute force may not be elegant, but it's time to test the model's reading comprehension.",
      },
      requests: "Requests",
      saved: "Saved",
      rate: "Rate",
      share: "Share",
      failedOpen: "Failed open",
      kept: "kept",
      cut: "saved",
      tokensSaved: "tokens saved",
      lastRequest: "last request",
      advanced: "Advanced",
      config: "Settings",
      meta: "At a glance",
      clickDetail: "Open details",
      closeDetail: "Close details",
      noRecent: "No requests yet.",
      showAll: "Show all",
      showLess: "Show less",
      emptyMeter: "Send a request through magpie to see the first numbers.",
      ofPrompt: "of the prompt",
      perRequest: "per request",
      strategies: "Strategies",
      recent: "Recent",
      budget: "Time budget",
      budgetHint: "ms per request. Past it, the rest of the pipeline is skipped.",
      preserve: "Preserve",
      preserveSystem: "System prompt",
      preserveHint: "Keep the system prompt and the newest turns out of lossy rewrites.",
      lastTurns: "Last turns",
      statsFileNote:
        "Counts and snapshots go to stats.json and captures/ under the plugin config folder (magpie/compress-core/). The page sandbox can read plugin settings but not files, so there are no live numbers here.",
      lastWrite: "Last write",
      never: "never",
      loadedAt: "Loaded",
      writeEvery: "at most once a second",
      lossless: "lossless",
      lossy: "lossy",
      sampling: "sampled",
      unavailable: "unavailable",
      needs: "Needs",
      on: "on",
      off: "off",
      hits: "hits",
      never: "never",
      noData: "No requests yet. Send one through magpie and this fills in.",
      allOff: "Every strategy is off — nothing is being compressed.",
      detail: "Details",
      priority: "Order",
      cacheImpact: "Cache impact",
      inputScope: "Reads",
      model: "Model",
      agent: "Agent",
      before: "Before",
      after: "After",
      took: "Took",
      when: "When",
      scopeMessages: "messages",
      scopeToolResults: "tool output",
      scopeMixed: "mixed",
      cacheNone: "none",
      cacheLow: "low",
      cacheModerate: "moderate",
      cacheHigh: "high",
      tier: "Compression level",
      tier1: "Light",
      tier2: "Moderate",
      tier3: "Strong",
      tier4: "Extreme",
      tierMeasured: "measured {pct}% median · {n} runs",
      tierNone: "not measured",
      note: "Note: ",
      save: "Save",
      saving: "Saving…",
      savedDone: "Saved",
      failedRead: "Could not read options",
      failedWrite: "Could not save options",
      savedOk: "Saved and applied",
      ccrInstall: "Install retrieve tool",
      ccrSent: "Submitted — runs on the next request",
      ccrDone: "retrieve tool installed",
      ccrFailed: "Install failed — click to retry",
      clearConfirm: "Click again to confirm",
      clearSent: "Submitted — runs on the next local request",
      clearCaptures: "Clear sessions",
      clearTelemetry: "Clear logs",
      clearPending: "Waiting for next request",
      clearQueuedCaptures: "Session clear queued — runs automatically on your next local request through Magpie (list refreshes within ~5s).",
      clearQueuedTelemetry: "Log & counter clear queued — runs automatically on your next local request through Magpie (stats refresh within ~5s).",
      clearQueuedBoth: "Session and log clear queued — both run automatically on your next local request through Magpie (page refreshes within ~5s).",
      clearDoneCaptures: "Previous sessions cleared (new requests will still appear here if snapshot recording is enabled).",
      clearDoneTelemetry: "Request logs cleared and cumulative counters reset.",
      groups: {
        lossless: "Lossless (safe default)",
        tools: "Tool & structured output",
        lossy: "Lossy prose compression",
        experimental: "Experimental & optional",
      },
      groupHints: {
        lossless: "No wording lost; safe to keep enabled.",
        tools: "Targets command logs, JSON tables, CSV/YAML, and file reads.",
        lossy: "Higher savings with wording changes; enable as needed.",
        experimental: "Requires extra setup, specific routes, or optional models.",
      },
      ccrGateReady: "CCR gate ready ({mode})",
      ccrGateMissing: "CCR: retrieve tool not detected",
      ccrGateDisabled: "CCR disabled",
      ccrStoreStats: "CCR store: {n} blocks · {size} (read-only)",
      recentSummaryHintOff: "Snapshot recording is off — showing the latest {n} text-free request summaries (no private content). Enable “Record full snapshots” in Custom strategies → Advanced to inspect text diffs.",
      recentSummaryHintOn: "No full snapshots yet — showing the latest {n} text-free request summaries; the next request through the gateway will create a full snapshot.",
      summaryOnlyTag: "summary",
      noHitTag: "no hit",
      justNow: "just now",
      minutesAgo: "{n}m ago",
      hoursAgo: "{n}h ago",
      daysAgo: "{n}d ago",
    },
    zh: {
      title: "压缩",
      subtitle: "在请求离开本机之前把它缩小。每个策略按顺序执行，先跑便宜的。",
      presets: { off: "关闭", safe: "稳妥", custom: "自定义", all: "全开" },
      presetHint: {
        off: "原汁原味发出去。只要钱包顶得住，模型就能看到每一句废话。",
        safe: "只开无损。一个字都不丢，但也别嫌省得少——既要一字不差还想暴省 token，除非你聊天全靠敲空格。",
        custom: "纯手工调配的压缩流水线。省多了算你的，模型被压成弱智了可别来提 issue。",
        all: "能开的全开，包括有损策略。大力出奇迹，考验模型理解能力的时候到了。",
      },
      requests: "请求数",
      saved: "省下",
      rate: "压缩率",
      share: "占总节省",
      failedOpen: "失败放行",
      kept: "保留",
      cut: "省下",
      tokensSaved: "省下 token",
      lastRequest: "上次请求",
      advanced: "高级",
      config: "参数",
      meta: "概况",
      clickDetail: "展开详情",
      closeDetail: "收起详情",
      noRecent: "还没有请求。",
      showAll: "显示全部",
      showLess: "收起",
      emptyMeter: "让一个请求穿过 magpie，这里就会出现第一组数字。",
      ofPrompt: "占原始体积",
      perRequest: "每次请求",
      strategies: "策略",
      recent: "最近",
      budget: "时间预算",
      budgetHint: "每次请求的毫秒数。超了就跳过剩下的管线。",
      preserve: "保留",
      preserveSystem: "系统提示词",
      preserveHint: "系统提示词和最近几轮不参与有损改写。",
      lastTurns: "最近轮次",
      statsFileNote:
        "统计与快照写在插件配置目录的 compress-core/stats.json 与 captures/。页面沙箱只能读插件设置、读不到文件，所以这一页不显示实时数字。",
      lastWrite: "上次写入",
      never: "从未",
      loadedAt: "已加载",
      writeEvery: "每秒最多一次",
      lossless: "无损",
      lossy: "有损",
      sampling: "采样",
      unavailable: "不可用",
      needs: "需要",
      on: "开",
      off: "关",
      hits: "命中",
      noData: "还没有请求。让一个请求穿过 magpie，这里就会填上。",
      allOff: "所有策略都关着——现在什么都没压。",
      detail: "详情",
      priority: "顺序",
      cacheImpact: "缓存影响",
      inputScope: "读取",
      model: "模型",
      agent: "Agent",
      before: "压缩前",
      after: "压缩后",
      took: "耗时",
      when: "时间",
      scopeMessages: "对话",
      scopeToolResults: "工具输出",
      scopeMixed: "混合",
      cacheNone: "无",
      cacheLow: "低",
      cacheModerate: "中",
      cacheHigh: "高",
      tier: "压缩等级",
      tier1: "轻度",
      tier2: "中度",
      tier3: "强",
      tier4: "极限",
      tierMeasured: "实测中位 {pct}% · {n} 次",
      tierNone: "未实测",
      note: "注意：",
      save: "保存",
      saving: "保存中…",
      savedDone: "已保存",
      failedRead: "读不到配置",
      failedWrite: "保存失败",
      savedOk: "已保存并生效",
      ccrInstall: "安装 retrieve 工具",
      ccrSent: "已提交，下个请求执行",
      ccrDone: "retrieve 工具已装好",
      ccrFailed: "安装失败，点击重试",
      clearConfirm: "再点一次确认",
      clearSent: "已提交，下一次本地请求时执行",
      clearCaptures: "清空会话",
      clearTelemetry: "清空日志",
      clearPending: "待下个请求执行",
      clearQueuedCaptures: "已提交清空会话：下次通过 Magpie 发送本地消息或请求时自动执行（约 5 秒内刷新列表）。",
      clearQueuedTelemetry: "已提交清空日志：下次通过 Magpie 发送本地消息或请求时自动执行（约 5 秒内重置计数）。",
      clearQueuedBoth: "已提交清空会话与清空日志：下次通过 Magpie 发送本地消息或请求时自动执行（约 5 秒内刷新页面）。",
      clearDoneCaptures: "历史会话已清空（若开启了对话快照，新请求会继续显示在这里）。",
      clearDoneTelemetry: "请求日志已清空，累计计数已重置。",
      groups: {
        lossless: "无损常开（推荐）",
        tools: "工具输出与结构化专项",
        lossy: "有损散文压缩（按需）",
        experimental: "实验性与可选依赖",
      },
      groupHints: {
        lossless: "不改语义不丢词，可放心常开。",
        tools: "专门压缩命令输出、JSON 表格、CSV/YAML 与重复读文件。",
        lossy: "压缩率更高但会改写措辞，按场景启用。",
        experimental: "依赖特定模型、后端配置或额外依赖包。",
      },
      ccrGateReady: "CCR 门控就绪（{mode}）",
      ccrGateMissing: "CCR：未检测到取回工具",
      ccrGateDisabled: "CCR 未启用",
      ccrStoreStats: "CCR 原文存储：{n} 块 · {size}（只读统计，不含在清空会话内）",
      recentSummaryHintOff: "未开启对话快照：以下为最近 {n} 条无正文摘要（不含隐私文本）。到「自定义策略 → 高级设置」开启完整对话快照后可点开看原文差异。",
      recentSummaryHintOn: "暂无完整快照，以下为最近 {n} 条无正文摘要；下一条经过网关的请求会生成可对比的完整快照。",
      summaryOnlyTag: "摘要",
      noHitTag: "未命中",
      justNow: "刚刚",
      minutesAgo: "{n} 分钟前",
      hoursAgo: "{n} 小时前",
      daysAgo: "{n} 天前",
    },
  }

  // OmniRoute 原文是英文；中文界面用这组等价说明，技术含义保持一致。
  var DESC_ZH = {
    "session-dedup": "无损：只省略同一会话里此前已经发过的文本，不总结也不删除；延迟几乎为零。",
    ccr: "无损：把大的重复或连续块换成内容寻址引用，而不是删掉；原文仍可取回。",
    lite: "最保守（约省 15%，延迟 <1ms）：只做空白、去重和格式清理，不改变语义；可以一直开着。",
    rtk: "剥掉命令/工具输出里的 ANSI 噪声、进度条和重复行，保留失败、警告和摘要；支持四协议与 CLI 外壳（上游省 60–90%）。",
    "codex-responses": "对 OpenAI Responses API 的 shell/patch/search/build 工具输出做保守压缩。",
    headroom: "把表格化 JSON 按列压成 [N rows] 形式，优先于有损截断并穿透 CLI 外壳，结构仍然可读。",
    "leanctx-structured": "把工具输出中的 CSV/TSV 和 YAML 清单整理成结构化数据；支持四协议与 CLI 外壳，常量只留一次，可选择丢弃高熵列。",
    relevance: "按最后一条用户消息给句子打分，丢掉低分句。",
    caveman: "按语言规则包做基于规则的散文压缩（全强度约省 30%）。",
    "read-lifecycle": "折叠被后续 Read/Write 覆盖的 Read 结果，每个路径只保留最新视图。",
    aggressive: "摘要较早的轮次并逐步老化（约省 50%），最近的细节保持不变。",
    llmlingua: "在 worker 线程上做 LLMLingua-2 ONNX 语义剪枝；模型是可选依赖。",
    ultra: "启发式 token 级剪枝（约 75%），最激进的纯本地选项。",
    ionizer: "采样式压缩，丢掉低信息片段，保留骨架和关键事实；支持四协议与 CLI 外壳，故意有损。",
    llm: "通过可插拔的 chat-completion 后端压缩散文；填写后端模型后生效，未配置时原样放行。",
    omniglyph: "实验性：把历史 ASCII 用户文本转为 1-bit PNG。支持四协议与任意视觉模型，开启即用，无收益时自动保留原文。默认关闭。",
  }

  // English card copy and parameter labels. The catalog keeps the Chinese
  // panel labels as its display source; this map is the English peer.
  var WHY_EN = {
    "session-dedup": "Replace text already sent in this session with a reference; nothing is summarized or dropped.",
    ccr: "Replace large repeated or contiguous blocks with content-addressed references; originals stay retrievable.",
    lite: "Whitespace, repeated lines and formatting only — never wording. Fastest, always safe.",
    rtk: "Strip ANSI noise, progress bars and repeated rows from tool output; keep errors, warnings and summaries.",
    "codex-responses": "Conservative trimming of shell / patch / search / build output on the Responses API.",
    headroom: "Tabular JSON becomes columnar; constant columns are declared once and restored from the GCF payload.",
    "leanctx-structured": "Compact CSV/TSV/YAML tool output; constants once, optional high-entropy column dropping.",
    relevance: "Score sentences against the last user message and drop the low ones.",
    caveman: "Rule-based prose compression with rule packs for 11 languages.",
    "read-lifecycle": "Fold file reads superseded by a later Read/Write into a short stub.",
    aggressive: "Summarize and age older turns.",
    llmlingua: "LLMLingua-2 ONNX semantic pruning on worker threads; optional model dependency.",
    ultra: "Heuristic token-level pruning; the most aggressive local option.",
    ionizer: "Sampling-based compression; deliberately lossy.",
    llm: "Compress prose through a pluggable chat-completion backend; no-op without a backend.",
    omniglyph: "Render historical ASCII user text as a 1-bit PNG across supported protocols when enabled.",
  }

  var NOTE_EN = {
    ccr: "CCR replaces text blocks that meet its size thresholds in historical user/assistant messages with references that retrieve the originals. System instructions and tool output are excluded, and the current turn is protected by default. Do not simultaneously use other tools or plugins that compress, summarize, or replace the same historical messages with pointers. Choose one solution for that content. Repeated rewriting may invalidate references or retrieval paths and prevent full recovery of the original text.",
    rtk: "Do not enable this together with Magpie's official RTK compression: both process tool output, the same block gets rewritten twice, savings do not double, and failures become hard to attribute. Turn the official one off if you enable this.",
    headroom: "Note: Headroom and RTK both process tool output and can compete (on long outputs, RTK may truncate first before Headroom runs). If you want Headroom to losslessly compact tabular JSON, avoid enabling RTK at the same time and pick one as needed.",
    ionizer: "Note: When RTK (priority 10) is also enabled, oversized tool outputs may be truncated by RTK before Ionizer (priority 13) sees a valid JSON array. Disable RTK if you want Ionizer to sample large arrays.",
    omniglyph: "Supports all 4 protocols and any vision model without restricting to Anthropic / Claude Fable 5; hard single-page limit is 90 lines / 28,080 ASCII chars. When stacked with CCR or LLM Compressor, earlier strategies may rewrite historical prose first.",
  }

  var REQUIRES_EN = {
    "需要 @atjsh/llmlingua-2 + ONNX 模型文件，插件宿主里跑不了 worker": "Requires @atjsh/llmlingua-2 + ONNX model files; the plugin host cannot run worker threads",
    "可选：在配置中填写网关的 provider/model；未填写时 no-op": "Optional: configure a gateway provider/model; no-op when left blank",
  }

  var OPTION_EN = {
    "轻（minimal）": "Light (minimal)",
    "标准（standard）": "Standard",
    "激进（aggressive）": "Aggressive",
    "YAML 清单": "YAML manifests",
    "自动检测": "Auto-detect",
    "简体中文": "Simplified Chinese",
    "日本語": "Japanese",
    "上下文（context）": "Context",
    "去重（dedup）": "Dedup",
    "填充词（filler）": "Filler words",
    "结构（structural）": "Structural",
    "激进（ultra）": "Ultra",
    "轻（lite）": "Light (lite)",
    "标准（full）": "Standard (full)",
    "本机 Magpie": "Local Magpie",
    "未知或已缓存": "Unknown or cached",
    "已确认未缓存": "Confirmed uncached",
  }

  // [label, description] keyed by strategy id and config field key for English mode.
  var FIELD_EN = {
    "session-dedup": {
      minBlockChars: ["Minimum block chars", "Blocks shorter than this are not deduplicated."],
      fuzzy: ["Fuzzy near-duplicate dedup", "Replace a whole message whose similarity to an earlier message is 85% or more with a retrievable CCR reference. Requires the caller's CCR retrieve tool; otherwise skipped. Similarity threshold and other fine settings are options-only."],
      preserveCurrentTurn: ["Preserve current turn", "Off by default: the turn being sent is deduplicated too, keeping the prefix strictly stable. On: send the current turn as-is; it is rewritten once when it becomes history, costing one cache miss."],
    },
    ccr: {
      minChars: ["Minimum block characters", "Minimum character count for a block to be a CCR candidate."],
      retrievalRampFactor: ["Retrieval ramp factor (H8)", "How steeply frequently-retrieved blocks resist compression. Each prior retrieval raises the effective minimum block size linearly; 1 disables the ramp (binary skip at the threshold only)."],
      preserveCurrentTurn: ["Preserve current turn", "On by default: do not replace content after the last assistant message with CCR pointers; preserve everything when there is no assistant. Set false to allow current-turn folding."],
      minBlockBytes: ["Minimum block bytes", "Blocks smaller than this UTF-8 byte count are not replaced; 0 uses only the minChars character threshold."],
      minRepeat: ["Minimum repeats", "How many times the same block must appear in this body before folding; 1 = upstream semantics (no repeat required)."],
      requireRetrieveTool: ["Require the caller to retrieve", "Upstream gate: compress only when tools[] declares omniroute_ccr_retrieve. Turning it off leaves markers unredeemable and makes the engine effectively lossy."],
    },
    lite: {
      compressToolResults: ["Compress tool output", "Keep only the head of tool output over maxToolLength and mark it truncated (lossy, off by default). Turning it on rewrites messages the model has already read and moves the prefix; keeping only the head also loses errors that live at the tail. Use rtk instead if error lines must be preserved."],
      maxToolLength: ["Tool output limit", "Tool output longer than this is truncated, only when “Compress tool output” is on. Values below 2000 fall back to 2000."],
      preserveSystemPrompt: ["Preserve the system prompt", "Never touch system messages. Off by default: system segments also take part in whitespace folding and duplicate removal."],
      preserveCurrentTurn: ["Preserve current turn", "Off by default: rewrite everything, keeping the prefix strictly stable and the cache never missing (the text just typed is whitespace-folded too). On: send everything after the last assistant message as-is, rewriting it once when it becomes history and costing one cache miss."],
      supportsVision: ["Target model can see images", "Default true (images untouched). Set false to replace data:image/* attachments with a one-line [image: png] placeholder — a compatibility treatment for models that cannot read images, not compression. Older versions guessed from the model name and could replace user screenshots for names that did not look visual."],
    },
    rtk: {
      intensity: ["Intensity", "minimal relaxes line caps and only removes noise; standard is the default; aggressive tightens head/tail retention and compresses harder."],
      maxLinesPerResult: ["Max lines per result", "Truncate tool output beyond this many lines, keeping head + tail + error lines (the severity list is always kept). 0 disables line truncation."],
      maxCharsPerResult: ["Max chars per result", "Character cap after line truncation. 0 disables character truncation."],
      deduplicateThreshold: ["Repeated-line fold threshold", "Fold a line repeated consecutively this many times into one summary with a count."],
      enableGrouping: ["Group similar lines", "Group structurally similar lines (off by default, opt-in)."],
      groupingThreshold: ["Grouping threshold", "Group only when this many similar lines appear; effective only when “Group similar lines” is on."],
      disabledFilters: ["Disabled built-in filters", "Checked built-in filters do not run. Empty = all enabled."],
      applyToToolResults: ["Apply to tool results", "Process tool / tool_result content (on by default). Turning it off effectively disables this engine."],
      preserveDocstrings: ["Preserve docstrings", "Keep docstrings and documentation comments inside code blocks verbatim (on by default)."],
    },
    "codex-responses": {
      minBytes: ["Minimum output bytes", "Do not compress tool output smaller than this (not worth it)."],
      maxOutputBytes: ["Maximum output bytes", "Per-tool-output processing cap; larger outputs are not compressed."],
      maxCandidateBytes: ["Maximum candidate bytes", "Byte cap for candidate blocks considered for compression."],
      maxLines: ["Max retained lines", "Maximum lines retained after folding log-like output."],
      minSearchMatches: ["Minimum search matches", "Fold web_search-like output only when it has at least this many matches."],
      minLogLines: ["Minimum log lines", "Fold log-like output only when it has at least this many lines."],
    },
    headroom: {
      minRows: ["Minimum rows", "Do not compress a tabular JSON array with fewer rows than this (little to save)."],
    },
    "leanctx-structured": {
      dropEntropy: ["High-entropy column drop threshold", "1 = drop no columns; below 1 drops columns whose unique-value ratio reaches the threshold. Tool output only."],
      formats: ["Formats", "Only explicitly recognized CSV/TSV/YAML; never ordinary conversation or JSON."],
    },
    relevance: {
      overlapThreshold: ["Overlap threshold", "Sentences with Jaccard overlap below this are candidates for removal."],
      budgetPercent: ["Budget percent", "Target fraction of original character count to retain (0–1)."],
      boilerplateWeight: ["Boilerplate weight", "Weight applied to boilerplate penalty when scoring sentences."],
    },
    caveman: {
      lang: ["Language", "auto detects from content (Han characters without kana => Chinese; otherwise keyword scoring); falls back to the English rule pack."],
      groups: ["Rule groups", "Run only the selected rule groups. The zh pack has only dedup / filler / ultra."],
      intensity: ["Intensity", "lite removes pleasantries only; full adds structural rewriting; ultra is the most aggressive."],
      compressRoles: ["Roles", "Compress user messages only by default; system prompts and assistant history stay as-is."],
      preserveCode: ["Preserve code and paths", "Code fences, inline code, URLs, file paths and error lines are never rewritten. Turning this off risks breaking code."],
      minMessageLength: ["Minimum message length", "Skip text shorter than this (rules can misfire on short sentences)."],
    },
    "read-lifecycle": {
      keepStub: ["Keep stub line", "Off clears old Read results entirely (smallest, but leaves the model no trace)."],
      stubChars: ["Stub summary chars", "How many original characters the summary keeps when stubKeepSummary is on; 0 = chars/lines only."],
      stubKeepSummary: ["Keep original summary in stub", "Append “original N chars / M lines + opening fragment” to the stub so the model knows what was folded."],
      readToolNames: ["Read tool names", "Empty = built-in set; non-empty = replace the built-in set."],
      writeToolNames: ["Write tool names", "Empty = built-in set; non-empty = replace the built-in set."],
    },
    aggressive: {
      keepTurns: ["Keep recent turns", "Keep this many recent turns verbatim."],
      summaryChars: ["Summary length", "Character cap for each summarized block."],
    },
    llmlingua: {
      rate: ["Compression rate", "Fraction of content to retain."],
    },
    ultra: {
      compressionRate: ["Retention ratio", "Fraction of word tokens to keep after pruning (0–1, default 0.5 = keep half). Lower values prune harder."],
      minScoreThreshold: ["Score threshold", "Only tokens below this score are eligible for pruning; higher scores prune less."],
      maxTokensPerMessage: ["Per-message cap", "Maximum tokens processed per message; 0 = unlimited."],
    },
    ionizer: {
      sampleRate: ["Sample rate", "Fraction of fragments to retain."],
    },
    llm: {
      model: ["Backend model", "Gateway provider/model (e.g. workbuddy-2/cn:deepseek-v4.1-flash); leave blank for no-op."],
      baseUrl: ["Backend URL", "OpenAI-compatible /v1 URL, defaulting to local Magpie; never paste a key here."],
      timeoutMs: ["Backend timeout (ms)", "After a timeout that segment stays as-is and does not block the request."],
      maxChars: ["Per-segment cap", "Maximum text length handed to the backend."],
    },
    omniglyph: {
      dpi: ["Render DPI", "72–300; 225 or more doubles glyph pixels. Current single-page capacity then falls below the 8000-character threshold, so the original stays textual."],
    },
  }

  function text(lang) {
    return String(lang || "").toLowerCase().indexOf("zh") === 0 ? TEXT.zh : TEXT.en
  }

  function whyEn(id) {
    return WHY_EN[id] || ""
  }

  function count(n) {
    n = Number(n) || 0
    if (n >= 1e9) return (n / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B"
    if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M"
    if (n >= 1e5) return Math.round(n / 1e3) + "K"
    return n.toLocaleString("en-US")
  }

  function bytes(n) {
    n = Number(n) || 0
    if (n >= 1024 * 1024 * 1024) return (n / 1073741824).toFixed(1) + " GB"
    if (n >= 1024 * 1024) return (n / 1048576).toFixed(1) + " MB"
    if (n >= 1024) return Math.round(n / 1024) + " KB"
    return n + " B"
  }

  function pct(part, whole) {
    if (!whole) return "0%"
    return Math.round((Number(part) / Number(whole)) * 100) + "%"
  }

  function dur(ms) {
    ms = Number(ms)
    if (!ms) return "—"
    if (ms < 1) return "<1 ms"
    if (ms < 1000) return Math.round(ms) + " ms"
    return (ms / 1000).toFixed(1) + " s"
  }

  function ago(iso, t) {
    if (!iso) return t.never
    var ms = Date.now() - new Date(iso).getTime()
    if (!isFinite(ms) || ms < 0) return t.justNow
    var m = Math.floor(ms / 60000)
    if (m < 1) return t.justNow
    if (m < 60) return t.minutesAgo.replace("{n}", m)
    var h = Math.floor(m / 60)
    if (h < 24) return t.hoursAgo.replace("{n}", h)
    return t.daysAgo.replace("{n}", Math.floor(h / 24))
  }

  function engines() {
    return CAT.engines || []
  }

  function presetStrategies(name) {
    var out = {}
    engines().forEach(function (e) {
      if (name === "off") out[e.id] = false
      else if (name === "all") out[e.id] = true
      else out[e.id] = e.available !== false && !e.lossy
    })
    return out
  }

  function sameAs(strategies, target) {
    var list = engines()
    for (var i = 0; i < list.length; i++) {
      var id = list[i].id
      if ((strategies[id] === true) !== (target[id] === true)) return false
    }
    return true
  }

  function presetOf(strategies) {
    if (!strategies) return "safe"
    if (sameAs(strategies, presetStrategies("off"))) return "off"
    if (sameAs(strategies, presetStrategies("all"))) return "all"
    if (sameAs(strategies, presetStrategies("safe"))) return "safe"
    return "custom"
  }

  function tiles(stats, lang) {
    var t = text(lang)
    var s = stats || {}
    return [
      { k: t.requests, v: count(s.requests), s: s.requests ? t.perRequest : "" },
      { k: t.saved, v: bytes(s.savedBytes), s: s.beforeBytes ? pct(s.savedBytes, s.beforeBytes) + " " + t.ofPrompt : "" },
      { k: t.rate, v: pct(s.savedBytes, s.beforeBytes), s: bytes(s.beforeBytes) },
      { k: t.failedOpen, v: count(s.failOpen), s: s.failOpen ? t.failedOpen : "", bad: (s.failOpen || 0) > 0 },
    ]
  }

  function badgeFor(e, t) {
    if (e.available === false) return { label: t.unavailable, tone: "muted" }
    if (e.sampling) return { label: t.sampling, tone: "warn" }
    return e.lossy ? { label: t.lossy, tone: "warn" } : { label: t.lossless, tone: "ok" }
  }

  function scopeLabel(e, t) {
    if (e.inputScope === "tool-results") return t.scopeToolResults
    if (e.inputScope === "mixed") return t.scopeMixed
    return t.scopeMessages
  }

  function cacheLabel(e, t) {
    var m = { none: t.cacheNone, low: t.cacheLow, moderate: t.cacheModerate, high: t.cacheHigh }
    return m[e.cacheImpact] || e.cacheImpact || "—"
  }

  function groupFor(e) {
    if (e.available === false || e.id === "omniglyph" || e.id === "llm") return "experimental"
    if (e.id === "rtk" || e.id === "codex-responses" || e.id === "headroom" || e.id === "leanctx-structured" || e.id === "read-lifecycle") return "tools"
    if (!e.lossy) return "lossless"
    return "lossy"
  }

  function engineLabel(id) {
    var list = engines()
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i].label || id
    }
    return id
  }

  function conflicts(strategies, lang) {
    var s = strategies || {}
    var isEn = text(lang) === TEXT.en
    var items = []
    var byStrategy = {}
    function addMeta(id, entry) {
      if (!byStrategy[id]) byStrategy[id] = []
      byStrategy[id].push(entry)
    }

    if (s.rtk === true && s.ionizer === true) {
      var msgRtkIon = isEn
        ? "RTK (10) truncates oversized tool outputs before Ionizer (13) runs, so Ionizer often cannot parse a full JSON array."
        : "RTK (10) 会先截断超长工具输出，排在后面的 Ionizer (13) 往往拿不到完整 JSON 数组而跳过。"
      items.push({
        id: "rtk-ionizer",
        message: msgRtkIon,
        actions: [
          { label: isEn ? "Disable RTK" : "关掉 RTK", disable: ["rtk"] },
          { label: isEn ? "Disable Ionizer" : "关掉 Ionizer", disable: ["ionizer"] },
        ],
      })
      addMeta("ionizer", {
        badge: isEn ? "Clipped by RTK" : "易被 RTK 截断",
        pipelineHint: isEn ? "RTK runs earlier and may truncate long outputs" : "上游 RTK 已开，长输出可能先被截断",
        message: msgRtkIon,
      })
      addMeta("rtk", {
        badge: isEn ? "Conflicts with Ionizer" : "与 Ionizer 冲突",
        pipelineHint: "",
        message: msgRtkIon,
      })
    }

    if (s.headroom === true && s.rtk === true) {
      var msgHeadRtk = isEn
        ? "Headroom (8) and RTK (10) both rewrite tool outputs and can compete; pick Headroom for lossless tabular JSON or RTK for noisy shell logs."
        : "Headroom (8) 与 RTK (10) 都处理工具输出，同时开启容易互相抢占或打架；按需二选一更稳（无损表格 JSON 留 Headroom，洗终端日志留 RTK）。"
      items.push({
        id: "headroom-rtk",
        message: msgHeadRtk,
        actions: [
          { label: isEn ? "Disable RTK" : "关掉 RTK", disable: ["rtk"] },
          { label: isEn ? "Disable Headroom" : "关掉 Headroom", disable: ["headroom"] },
        ],
      })
      addMeta("headroom", {
        badge: isEn ? "Conflicts with RTK" : "与 RTK 冲突",
        pipelineHint: isEn ? "Competes with RTK on tool output" : "与 RTK 同时处理工具输出，易互相抢占",
        message: msgHeadRtk,
      })
      addMeta("rtk", {
        badge: isEn ? "Conflicts with Headroom" : "与 Headroom 冲突",
        pipelineHint: "",
        message: msgHeadRtk,
      })
    }

    if (s.omniglyph === true) {
      var pre = ["ccr", "llm", "aggressive", "ultra"].filter(function (id) { return s[id] === true })
      if (pre.length > 0) {
        var preNames = pre.map(engineLabel).join(" / ")
        var msgOmni = isEn
          ? "OmniGlyph (90) runs last; historical prose is usually rewritten earlier by " + preNames + "."
          : "OmniGlyph (90) 排在最后，历史长文本通常已被 " + preNames + " 先行处理，混开时很少轮到 OmniGlyph。"
        items.push({
          id: "omniglyph-preempted",
          message: msgOmni,
          actions: [
            { label: isEn ? "Disable earlier ones" : "关掉前置策略", disable: pre },
            { label: isEn ? "Disable OmniGlyph" : "关掉 OmniGlyph", disable: ["omniglyph"] },
          ],
        })
        addMeta("omniglyph", {
          badge: isEn ? "Preempted earlier" : "易被前置抢先",
          pipelineHint: isEn ? "Earlier " + preNames + " may rewrite history first" : "上游 " + preNames + " 已开，可能先处理历史文本",
          message: msgOmni,
        })
      }
    }

    var lossyProse = ["relevance", "caveman", "aggressive", "ultra", "llm"].filter(function (id) { return s[id] === true })
    if (lossyProse.length >= 3) {
      var lossyNames = lossyProse.map(engineLabel).join(" / ")
      items.push({
        id: "multi-lossy-prose",
        message: isEn
          ? lossyProse.length + " lossy prose strategies are enabled together (" + lossyNames + "), which reduces marginal savings and can hurt context coherence."
          : "当前同时开启了 " + lossyProse.length + " 个有损散文策略（" + lossyNames + "），多层改写叠加会降低边际收益并影响上下文连贯性。",
        actions: [],
      })
    }

    return { items: items, byStrategy: byStrategy }
  }

  function cards(strategies, stats, lang) {
    var t = text(lang)
    var s = stats || {}
    var per = s.strategies || {}
    var totalSaved = Number(s.savedBytes) || 0
    var conflictReport = conflicts(strategies, lang)
    return engines()
      .slice()
      .sort(function (a, b) { return a.stackPriority - b.stackPriority })
      .map(function (e) {
        var run = per[e.id] || {}
        var saved = Number(run.savedBytes) || 0
        var on = strategies ? strategies[e.id] === true : e.available !== false && !e.lossy
        var badge = badgeFor(e, t)
        var isEn = t === TEXT.en
        var fieldMeta = isEn && FIELD_EN[e.id] ? FIELD_EN[e.id] : null
        var fields = (e.fields || []).map(function (f) {
          var en = fieldMeta && fieldMeta[f.key]
          var options = (f.options || []).map(function (o) {
            return isEn && OPTION_EN[o.label] ? { value: o.value, label: OPTION_EN[o.label] } : o
          })
          var modelSuggestions = e.id === "llm" && f.key === "model" && Array.isArray(globalThis.__COMPRESS_CORE_MODELS__)
            ? globalThis.__COMPRESS_CORE_MODELS__.slice()
            : null
          return {
            key: f.key,
            type: f.type,
            label: en ? en[0] : f.label,
            description: en ? en[1] : (f.description || ""),
            defaultValue: f.defaultValue,
            placeholder: f.placeholder || null,
            options: options.length ? options : null,
            suggestions: modelSuggestions,
            min: f.min,
            max: f.max,
          }
        })
        return {
          id: e.id,
          label: e.label,
          why: isEn ? (WHY_EN[e.id] || e.why) : e.why,
          description: (t === TEXT.zh && DESC_ZH[e.id]) || e.description,
          badge: badge.label,
          tone: badge.tone,
          available: e.available !== false,
          requires: isEn ? (REQUIRES_EN[e.requires] || e.requires || "") : (e.requires || ""),
          on: on,
          runs: Number(run.runs) || 0,
          saved: saved,
          share: totalSaved ? saved / totalSaved : 0,
          gain: saved ? "−" + bytes(saved) : "—",
          priority: e.stackPriority,
          cacheImpact: cacheLabel(e, t),
          inputScope: scopeLabel(e, t),
          lossy: !!e.lossy,
          sampling: !!e.sampling,
          tier: e.tier || null,
          tierLabel: e.tier ? (t["tier" + e.tier] || "") : "",
          tierPct: typeof e.tierPct === "number" ? e.tierPct : null,
          tierN: typeof e.tierN === "number" ? e.tierN : null,
          note: isEn ? (NOTE_EN[e.id] || e.note || "") : (e.note || ""),
          group: groupFor(e),
          conflicts: conflictReport.byStrategy[e.id] || [],
          fields: fields,
        }
      })
  }

  function recent(stats, lang, limit) {
    var t = text(lang)
    var list = (stats && stats.recent) || []
    return list.slice(0, limit || 8).map(function (r) {
      return {
        when: ago(r.ts ? new Date(r.ts).toISOString() : null, t),
        model: r.model || "—",
        agent: r.agent || "—",
        before: bytes(r.beforeBytes),
        after: bytes(r.afterBytes),
        took: dur(r.totalMs),
        bad: !!r.failOpen,
      }
    })
  }

  // 顶部的压缩尺：一条读数把「进来多少、出去多少、省了多少」讲完。
  // 不做四个大色块，压缩本身有一条可画的横轴。
  function meter(stats, lang) {
    var t = text(lang)
    var s = stats || {}
    var before = Number(s.beforeBytes) || 0
    var after = Number(s.afterBytes) || 0
    var saved = Number(s.savedBytes) || 0
    var requests = Number(s.requests) || 0
    var rate = before ? Math.round((saved / before) * 100) : 0
    var last = s.recent && s.recent[0] ? s.recent[0] : null
    return {
      empty: requests === 0,
      before: bytes(before),
      after: bytes(after),
      saved: bytes(saved),
      savedPct: rate,
      keptPct: before ? Math.max(0, 100 - rate) : 0,
      requests: count(requests),
      tokens: count(s.savedTokens),
      failOpen: count(s.failOpen),
      bad: (Number(s.failOpen) || 0) > 0,
      lastMs: last ? dur(last.totalMs) : "—",
      last: last
        ? {
            model: last.model || "—",
            agent: last.agent || "—",
            before: bytes(last.beforeBytes),
            after: bytes(last.afterBytes),
            saved: bytes(last.savedBytes),
            took: dur(last.totalMs),
            when: ago(last.ts, t),
            bad: !!last.failOpen,
          }
        : null,
    }
  }

  function anyOn(strategies) {
    var list = engines()
    for (var i = 0; i < list.length; i++) {
      if (list[i].available !== false && strategies && strategies[list[i].id] === true) return true
    }
    return false
  }

  globalThis.CompressView = {
    TEXT: TEXT,
    text: text,
    count: count,
    bytes: bytes,
    pct: pct,
    dur: dur,
    ago: ago,
    engines: engines,
    presetStrategies: presetStrategies,
    presetOf: presetOf,
    tiles: tiles,
    cards: cards,
    conflicts: conflicts,
    meter: meter,
    recent: recent,
    anyOn: anyOn,
    whyEn: whyEn,
  }
})()
