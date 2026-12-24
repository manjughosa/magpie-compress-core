// 压缩引擎目录 —— 逐字照搬 OmniRoute open-sse/services/compression/engineCatalog.ts
// 另加 catalog 外 3 个（ionizer / llm / read-lifecycle）。mcpAccessibility 不是引擎，不收。
//
// 字段对齐 OmniRoute：
//   stackPriority 升序即执行顺序；isSafeDefault(id) === !lossy
//   label 用 OmniRoute 英文原名（用户要求「名字照搬」）
//   why 是本插件加的中文一句话；description 是 OmniRoute 原文
//
// tier / tierPct / tierN 是本插件加的实测分级，不是估的：
//   口径 = 只开这一个引擎、用默认参数，跑 50 份真实抓包（captures/*.json 还原成 chat 请求），
//   取整包字节压缩率的中位数；语料里没有它认的形状时（headroom 要对象数组、ionizer 要
//   >200 行数组、codex-responses 要 responses 协议、read-lifecycle 要 tool_calls 路径），
//   用真实数据搭出那个形状再测，tierN 记实际条数。
//   复现：node scripts/bench-ratios.mjs。测于 2026-11-03（50 份抓包冻结快照，
//   同命令两次运行输出逐字节一致）。
//   tier 边界：1 = <5%，2 = 5–25%，3 = 25–55%，4 = ≥55%。
//   边界值：ultra 6.2% 贴 L1/L2 的 5% 线；ionizer 54.6% 贴 L4 的 55% 线，
//   2026-11-03 经操作员裁定保 L4 并在此标注。这两条换个时间窗就可能翻档。
//   read-lifecycle 的 targeted 语料必须让同一文件各轮内容不同：引擎保留「结果相同的
//   重读」（交给 session-dedup），4 轮读同一版本会测出 0%。
//   无损引擎（lite / session-dedup / headroom）等级封顶 L2：它们省下的字节来自重排、
//   引用或列式编码，一条信息都没删，不该和有损的排进同一档。headroom 实测 49.1% 落在 L3 区间，
//   按这条规则归 L2——数字照实显示，等级说的是「信息有没有被丢」。
//   ccr 是这条封顶规则的唯一例外，2026-11-03 经操作员裁定升 L3：它是内容寻址引用，原文仍可取回，
//   但引用 token 远小于原块，是真实字节减少而非单纯重排；且它的 22.1% 是残余值（语料已被 ccr 压过），
//   真实能力被系统性低估。若日后重估 headroom，需一并裁断两者是否应当同档。
//   语料本身已经过默认开着的 lite / ccr / headroom，所以这三个的实测值是残余值，偏低。
//   leanctx-structured 是唯一按算法推算而非 bench 定级的条目（默认关、历史 566 次请求全 disabled，
//   没有可用数据）。tier 3 的硬依据：MIN_SAVE_RATIO = 0.25，只有能压到原文 75% 以下才输出，
//   命中包压缩率结构上必然 ≥25%，排除 L1/L2；厂家标准用例（20 行 × 4 列含 2 个常量列）精算 30.8%；
//   16 个 Pod 的扁平 YAML 清单形状精算 68%（接近 L4）。待开启后跑一次 bench 回填 tierPct / tierN。
//   2026-11-26 另有两条按算法推算而非 bench 定级（都测不出真实压缩率，不填 tierPct / tierN）：
//   omniglyph 归 L2：收益门控只在「图片 token×1.25 + 说明 < 文本 token×0.8」时才替换，
//   命中段结构上至少省 20% 文本 token，且每次最多 4 个候选；它是按 token 计费不是按字节，
//   PNG base64 会让整包字节失真，所以不报 tierPct。
//   llm 归 L3：默认 compressionRate = 0.5（后端被要求压到原文 50%），但代码/指令/路径/错误行
//   先被墓碑化不外发，真实命中低于 50%；默认后端是 no-op，无实测值。

export const ENGINES = [
  {
    id: "session-dedup",
    fields: [
      { key: "minBlockChars", type: "number", label: "最小块字符", description: "小于这个长度的文本块不参与去重", defaultValue: 80, min: 20, max: 4000 },
      { key: "minJaccard", type: "number", label: "相似度阈值", description: "越高越保守，1 表示只合并完全相同的块", defaultValue: 0.85, min: 0.5, max: 1 },
      { key: "shingleSize", type: "number", label: "分片大小", description: "相似度计算的分片长度", defaultValue: 3, min: 2, max: 8 },
    ],
    label: "Session Dedup",
    description:
      "Lossless — elides only text already sent earlier in the same session; nothing is summarized or dropped. Negligible latency overhead.",
    why: "同一会话里已经发过的文本，后面再出现就换成引用；不总结也不丢内容。",
    // Dedup may only reference originals that CCR has left in the body.
    stackPriority: 4,
    lossy: false,
    cacheImpact: "low",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 2,
    tierPct: 9.9,
    tierN: 50,
  },
  {
    id: "ccr",
    fields: [
      { key: "minBlockBytes", type: "number", label: "最小块字节", description: "小于这个大小的块不换成引用", defaultValue: 2048, min: 256, max: 65536 },
      { key: "minRepeat", type: "number", label: "最少重复次数", description: "同一块至少出现几次才折叠；1 表示不要求重复", defaultValue: 1, min: 1, max: 10 },
      { key: "preserveCurrentTurn", type: "boolean", label: "保护当前轮", description: "最后一条 assistant 之后的内容不换成 CCR 指针；没有 assistant 时全部保留。", defaultValue: true },
    ],
    label: "CCR",
    description:
      "Lossless — replaces large repeated/contiguous blocks with content-addressed references instead of deleting them; the original content stays retrievable.",
    why: "把大的重复或连续块换成内容寻址引用，原文仍可取回。",
    note: "CCR 处理历史 user/assistant 消息中达到大小阈值的文本块，将其换成可取回原文的引用；system 指令与工具输出除外，默认保护当前轮。请勿同时使用其他会对同一批历史消息进行压缩、摘要或指针替换的工具或插件，同一份内容请选择一套方案。重复改写可能使引用或取回链路失效，导致原文无法完整恢复。",
    stackPriority: 3,
    lossy: false,
    cacheImpact: "low",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 3,
    tierPct: 22.1,
    tierN: 50,
  },
  {
    id: "lite",
    fields: [
      { key: "compressToolResults", type: "boolean", label: "压缩工具输出", description: "超过 maxToolLength 的工具输出只留头部并标记截断（有损，默认关）", defaultValue: false },
      { key: "preserveSystemPrompt", type: "boolean", label: "保护系统提示词", description: "完全不碰 system 消息", defaultValue: false },
      { key: "maxToolLength", type: "number", label: "工具输出上限", description: "超过这个字符数的工具输出会被截断", defaultValue: 2000, min: 200, max: 20000 },
    ],
    label: "Lite Cleanup",
    description:
      "Safest mode (~15% savings, <1ms latency): whitespace/dedup/formatting cleanup only, zero semantic change. Always safe to leave on. Turning on 'Compress tool results' makes it lossy: tool output over maxToolLength is cut to its head and marked truncated.",
    why: "只清空白、重复行和格式，零语义改动，永远可以开着（约 15%）。开「压缩工具输出」后不再无损：超过 maxToolLength 的工具输出只留头部并标截断。",
    stackPriority: 5,
    lossy: false,
    cacheImpact: "none",
    isSingleMode: true,
    levels: null,
    sampling: false,
    inputScope: "mixed",
    available: true,
    requires: null,
    tier: 1,
    tierPct: 0.0,
    tierN: 50,
  },
  {
    id: "rtk",
    fields: [
      { key: "level", type: "select", label: "强度", description: "minimal 只去噪音，aggressive 连摘要一起压", defaultValue: "standard", options: [ { value: "minimal", label: "minimal" }, { value: "standard", label: "standard" }, { value: "aggressive", label: "aggressive" } ] },
    ],
    label: "RTK Tool Output",
    description:
      "Strips ANSI noise, progress bars, and repeated lines from command/tool output while preserving failures, warnings, and summaries (60-90% upstream savings)",
    why: "剥掉命令输出里的 ANSI 噪音、进度条、重复行，保留报错、警告和摘要；支持四协议与 CLI 外壳（60–90%）。",
    note: "不建议和 Magpie 官方的 RTK 压缩同时开启：两边都在压工具输出，同一段会被改两遍，省下的量不会翻倍，出了问题也分不清是谁改的。要开这个就把官方那个关掉。",
    stackPriority: 10,
    lossy: true,
    cacheImpact: "moderate",
    isSingleMode: true,
    levels: ["minimal", "standard", "aggressive"],
    sampling: false,
    inputScope: "tool-results",
    available: true,
    requires: null,
    tier: 2,
    tierPct: 8.3,
    tierN: 50,
  },
  {
    id: "codex-responses",
    fields: [
      { key: "compressShell", type: "boolean", label: "压缩 shell 输出", defaultValue: true },
      { key: "compressPatch", type: "boolean", label: "压缩 patch 输出", defaultValue: true },
      { key: "compressSearch", type: "boolean", label: "压缩 search 输出", defaultValue: true },
      { key: "compressBuild", type: "boolean", label: "压缩 build 输出", defaultValue: true },
    ],
    label: "Codex Tool Output",
    description:
      "Conservative compression of shell/patch/search/build tool output on the OpenAI Responses API.",
    why: "Responses 接口里 shell / patch / search / build 工具输出的保守压缩。",
    stackPriority: 12,
    lossy: true,
    cacheImpact: "low",
    isSingleMode: true,
    levels: null,
    sampling: false,
    inputScope: "tool-results",
    available: true,
    requires: null,
    tier: 3,
    tierPct: 43.8,
    tierN: 47,
  },
  {
    id: "headroom",
    fields: [
      { key: "minRows", type: "number", label: "最小行数", description: "表格行数少于这个值就不压", defaultValue: 8, min: 2, max: 200 },
    ],
    label: "Headroom (GCF)",
    description:
      "Column-wise compaction of tabular JSON into [N rows] form while keeping the structure readable.",
    why: "把表格化的 JSON 按列压紧成 [N rows]，结构仍然可读；优先于有损裁剪并支持 CLI 外壳。",
    stackPriority: 8,
    lossy: false,
    cacheImpact: "low",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "tool-results",
    available: true,
    requires: null,
    tier: 2,
    tierPct: 49.1,
    tierN: 1,
    note: "注意：Headroom 与 RTK 都处理工具输出，同时开启容易互相抢占或打架（部分长输出场景下会被 RTK 抢先截断）；如果你希望由 Headroom 做表格 JSON 无损列压，建议不要与 RTK 同时开启，按需二选一。",
  },
  {
    id: "leanctx-structured",
    fields: [],
    label: "LeanCTX Structured",
    description: "Opt-in structured compaction for CSV/TSV and common YAML manifests. Values are retained; original formatting is not.",
    why: "整理工具输出中的表格和 YAML 清单；支持四协议与 CLI 外壳，常量只留一次，可选择丢弃高熵列。",
    stackPriority: 17,
    lossy: true,
    cacheImpact: "moderate",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "tool-results",
    available: true,
    requires: null,
    tier: 3,
  },
  {
    id: "relevance",
    fields: [
      { key: "overlapThreshold", type: "number", label: "重叠阈值", description: "与用户问题词重叠低于此值的句子被丢掉（默认 0.1）", defaultValue: 0.1, min: 0, max: 1 },
      { key: "budgetPercent", type: "number", label: "保留预算", description: "最多保留原文的多少比例，是上限不是目标（默认 0.5）", defaultValue: 0.5, min: 0.1, max: 1 },
      { key: "boilerplateWeight", type: "number", label: "套话权重", description: "套话句子的降权幅度（默认 0.5）", defaultValue: 0.5, min: 0, max: 1 },
    ],
    label: "Relevance",
    description:
      "Sentence-level relevance scoring against the last user query; low-scoring sentences are dropped.",
    why: "按最后一条用户消息给句子打分，丢掉低分句。",
    stackPriority: 18,
    lossy: true,
    cacheImpact: "moderate",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 1,
    tierPct: 3.1,
    tierN: 50,
  },
  {
    id: "caveman",
    fields: [
      { key: "lang", type: "select", label: "语言", description: "auto 按内容自动判断", defaultValue: "auto", options: [ { value: "auto", label: "auto" }, { value: "zh", label: "中文" }, { value: "en", label: "English" }, { value: "ja", label: "日本語" }, { value: "de", label: "Deutsch" }, { value: "es", label: "Español" }, { value: "fr", label: "Français" }, { value: "it", label: "Italiano" }, { value: "pt-BR", label: "Português" }, { value: "ru", label: "Русский" }, { value: "hu", label: "Magyar" }, { value: "id", label: "Indonesia" } ] },
      { key: "groups", type: "multiselect", label: "规则组", description: "启用哪些规则类别", defaultValue: ["dedup", "filler", "context", "structural", "ultra"], options: [ { value: "dedup", label: "去重" }, { value: "filler", label: "填充词" }, { value: "context", label: "上下文冗余" }, { value: "structural", label: "句式结构" }, { value: "ultra", label: "激进" } ] },
    ],
    label: "Caveman",
    description:
      "Rule-based prose compaction (~30% at full strength) driven by per-language rule packs.",
    why: "按语言规则表删掉啰嗦措辞、客套话、冗余从句，保留代码与事实（约 30%）。",
    stackPriority: 20,
    lossy: true,
    cacheImpact: "moderate",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 1,
    tierPct: 0.1,
    tierN: 50,
  },
  {
    id: "read-lifecycle",
    fields: [
      { key: "keepStub", type: "boolean", label: "保留短 stub", description: "折叠后留一行说明，而不是完全删掉", defaultValue: true },
      { key: "stubChars", type: "number", label: "stub 长度", description: "折叠后保留的字符数", defaultValue: 120, min: 0, max: 600 },
    ],
    label: "Read Lifecycle",
    description:
      "Collapses Read tool results that a strictly-later Read or Write superseded, keeping only the newest view of each path.",
    why: "同一文件反复 Read 时，把被后续 Read/Write 覆盖掉的旧结果折叠成短 stub，只留最新一次。（注意：同一条路径被再次 Read/Write 时，更早的结果会被折叠，prefix 随之失配。）",
    stackPriority: 2,
    lossy: true,
    cacheImpact: "moderate",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "tool-results",
    available: true,
    requires: null,
    tier: 4,
    tierPct: 72.8,
    tierN: 1,
  },
  {
    id: "aggressive",
    fields: [
      { key: "keepTurns", type: "number", label: "保留最近轮次", description: "最近这么多轮对话原样保留", defaultValue: 4, min: 1, max: 30 },
      { key: "summaryChars", type: "number", label: "摘要长度", description: "每段被摘要化内容的字符上限", defaultValue: 400, min: 80, max: 4000 },
    ],
    label: "Aggressive",
    description:
      "Summarizes older turns and progressively ages them out (~50%), keeping recent detail intact.",
    why: "把较早的轮次摘要化并逐步老化，只保留最近的细节（约 50%）。（注意：每新增一轮对话都会重写更早的轮次，prompt cache 的 prefix 会随之前移失配。）",
    stackPriority: 30,
    lossy: true,
    cacheImpact: "high",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 3,
    tierPct: 37.9,
    tierN: 50,
  },
  {
    id: "llmlingua",
    fields: [
      { key: "rate", type: "number", label: "压缩率", description: "保留多少比例的内容", defaultValue: 0.5, min: 0.1, max: 0.9 },
    ],
    label: "LLMLingua-2",
    description:
      "LLMLingua-2 ONNX semantic pruning on a worker thread; the model is an optional dependency.",
    why: "用 LLMLingua-2 的 ONNX 模型做语义剪枝。",
    stackPriority: 35,
    lossy: true,
    cacheImpact: "high",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: false,
    requires: "需要 @atjsh/llmlingua-2 + ONNX 模型文件，插件宿主里跑不了 worker",
    tier: null,
  },
  {
    id: "ultra",
    fields: [
      { key: "compressionRate", type: "number", label: "保留比例", description: "剪枝后保留多少比例的 token（默认 0.5 = 保留一半），数值越低压得越狠。上游语义是「keep」不是「prune」", defaultValue: 0.5, min: 0.05, max: 0.95 },
      { key: "minScoreThreshold", type: "number", label: "分数门槛", description: "低于此分的 token 才可剪，分数越高剪得越少（默认 0.3）", defaultValue: 0.3, min: 0, max: 1 },
      { key: "maxTokensPerMessage", type: "number", label: "单条上限", description: "单条消息最多处理的 token 数，0 表示不限", defaultValue: 0, min: 0, max: 100000 },
    ],
    label: "Ultra",
    description:
      "Heuristic token-level pruning (~75%) — the most aggressive fully-local option.",
    why: "启发式 token 级剪枝，只剪低分散文 token：含数字、路径、URL、代码的内容受保护。真实流量整包中位 6.2%，上游宣称的约 75% 在 agent 语料上不成立。",
    stackPriority: 40,
    lossy: true,
    cacheImpact: "high",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 2,
    tierPct: 6.2,
    tierN: 50,
  },
  {
    id: "ionizer",
    fields: [
      { key: "sampleRate", type: "number", label: "采样率", description: "保留多少比例的片段", defaultValue: 0.4, min: 0.1, max: 0.9 },
    ],
    label: "Ionizer",
    description:
      "Sampling-based compaction that drops low-information fragments and keeps the skeleton and key facts. Deliberately lossy.",
    why: "按采样策略丢掉低信息量片段，保留骨架与关键事实；支持四协议与 CLI 外壳（故意有损）。",
    stackPriority: 50,
    lossy: true,
    cacheImpact: "high",
    isSingleMode: false,
    levels: null,
    sampling: true,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 4,
    tierPct: 54.6,
    tierN: 1,
    note: "注意：同时开启 RTK（优先级 10）时，超长工具输出可能先被 RTK 截断，导致排在后面的 Ionizer（优先级 13）拿不到完整 JSON 数组而跳过；若需用 Ionizer 采样大数组，建议关闭 RTK。",
  },
  {
    id: "llm",
    fields: [
      { key: "model", type: "text", label: "后端模型", description: "填入本机 Magpie 网关的 provider/model（如 workbuddy-2/cn:deepseek-v4.1-flash）；留空时原样放行。", defaultValue: "" },
      { key: "baseUrl", type: "text", label: "后端地址", description: "OpenAI 兼容 /v1 地址，默认本机 Magpie；不要在这里粘贴密钥。", defaultValue: "http://127.0.0.1:3425/v1" },
      { key: "timeoutMs", type: "number", label: "单次后端超时毫秒", description: "超时后该段保持原文，不阻塞正常请求。", defaultValue: 12000, min: 1000, max: 30000 },
      { key: "maxChars", type: "number", label: "单段上限", description: "交给后端压缩的文本长度上限", defaultValue: 4000, min: 500, max: 20000 },
    ],
    label: "LLM Compressor",
    description:
      "Condenses prose through a pluggable chat-completion backend. Ships with a no-op backend, so out of the box it never mutates the payload.",
    why: "用一个 LLM 压缩散文；配置网关后端模型后生效，留空则原样放行。",
    stackPriority: 60,
    lossy: true,
    cacheImpact: "high",
    isSingleMode: false,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: "可选：在配置中填写网关的 provider/model；未填写时 no-op",
    tier: 3,
  },
  {
    id: "omniglyph",
    fields: [
      { key: "dpi", type: "number", label: "渲染 DPI", description: "72–300；225 及以上使用双倍字形像素，当前单页容量低于 8000 字符门槛，会保留原文。", defaultValue: 150, min: 72, max: 300 },
    ],
    label: "OmniGlyph",
    description:
      "Experimental ASCII history as a 1-bit PNG across supported protocols when enabled.",
    why: "把历史 ASCII 用户文本编码为 1-bit PNG 图片，支持多模态视觉模型与四协议，默认关闭。",
    stackPriority: 90,
    lossy: true,
    cacheImpact: "high",
    isSingleMode: true,
    levels: null,
    sampling: false,
    inputScope: "messages",
    available: true,
    requires: null,
    tier: 2,
    note: "支持四协议与任意视觉模型，不再限制仅 Anthropic / Claude Fable 5；单页硬限 90 行 / 28080 ASCII 字符。与 CCR 或 LLM Compressor 同开时，历史长文本可能先被前置策略处理。",
  },
]

// stackPriority 升序 = 执行顺序
export const ORDER = ENGINES.slice().sort((a, b) => a.stackPriority - b.stackPriority).map((e) => e.id)

export const PRESET_NAMES = ["off", "safe", "custom", "all"]

const byId = new Map(ENGINES.map((e) => [e.id, e]))
export function engineById(id) {
  return byId.get(id) || null
}

// 稳妥档 = OmniRoute 的 isSafeDefault(id) === !lossy
export function isSafeDefault(engine) {
  return engine.lossy === false
}

export function presetStrategies(preset) {
  const out = {}
  for (const e of ENGINES) {
    if (preset === "off") out[e.id] = false
    else if (preset === "all") out[e.id] = true
    else if (preset === "safe") out[e.id] = e.available && isSafeDefault(e)
    else out[e.id] = e.available && isSafeDefault(e) // custom 的起点 = 稳妥
  }
  return out
}

function sameAs(strategies, target) {
  for (const e of ENGINES) {
    if ((strategies[e.id] === true) !== (target[e.id] === true)) return false
  }
  return true
}

export function detectPreset(strategies) {
  if (!strategies) return "safe"
  if (sameAs(strategies, presetStrategies("off"))) return "off"
  if (sameAs(strategies, presetStrategies("all"))) return "all"
  if (sameAs(strategies, presetStrategies("safe"))) return "safe"
  return "custom"
}

// 把旧版的驼峰键（sessionDedup / codexResponses）迁移到 OmniRoute 原名
const LEGACY_KEYS = { sessionDedup: "session-dedup", codexResponses: "codex-responses" }
export function normalizeStrategies(strategies) {
  if (!strategies || typeof strategies !== "object") return null
  const out = {}
  for (const [key, value] of Object.entries(strategies)) {
    out[LEGACY_KEYS[key] || key] = value === true
  }
  return out
}
