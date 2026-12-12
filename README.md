# compress-core

[中文](./README.md) | [English](./README.en.md)

给 magpie 网关用的上下文压缩插件。它在请求离开本机之前改写 `messages`，把重复的、噪声的、格式化的部分去掉，然后照原样交给上游。

这是 OmniRoute 压缩策略的完整移植：策略 id、名字、优先级、有损标记都跟那边一致，能搬的都搬了，搬不动的在表里标了原因。

## 装

```bash
magpie plugin add magpie-compress-core                       # 从 npm 装
magpie plugin add <本目录>                                    # 本地目录
magpie plugin add github:manjughosa/magpie-compress-core      # 从仓库装
```

装完 `magpie plugin list` 里应该能看到这个插件声明了 `middleware`、`hooks`、`page` 和一个 `usage` 面板。

## 策略

按 `stackPriority` 升序执行，每个都可以单独开关、单独调参。

| id | 名字 | 优先级 | 有损 | 状态 | 做什么 |
| --- | --- | --- | --- | --- | --- |
| `read-lifecycle` | Read Lifecycle | 2 | 是 | 已移植 | 把被后续 Read/Write 覆盖掉的旧文件读取结果折成短桩。 |
| `session-dedup` | Session Dedup | 3 | 否 | 已移植 | 本会话早前发过的文本换成 `[dedup:ref sha=…]`，原文可用映射还原。 |
| `ccr` | CCR | 4 | 否 | 已移植 | 大段重复/连续块换成内容寻址引用，原文可检索。 |
| `lite` | Lite Cleanup | 5 | 否 | 已移植 | 只处理空白、重复行与格式，不动措辞。最快，永远安全。 |
| `rtk` | RTK Tool Output | 10 | 是 | 已移植 | 剥掉 ANSI 噪声、进度条与重复行，保留报错、警告与摘要。 |
| `codex-responses` | Codex Tool Output | 12 | 是 | 已移植 | 对 Responses API 的 shell / 补丁 / 搜索 / 构建输出做保守裁剪。 |
| `headroom` | Headroom (GCF) | 15 | 否 | 已升级 | 表格化 JSON 转列式；新版常量列只写一次，靠围栏里的 GCF 数据还原。 |
| `leanctx-structured` | LeanCTX Structured | 17 | 是 | 可选 | 工具输出中的 CSV/TSV/YAML 整理；常量只留一次，可选丢弃高熵列，默认关闭。 |
| `relevance` | Relevance | 18 | 是 | 已移植 | 按最后一条用户消息给句子打分，丢掉低分句；数字、URL、报错、代码、堆栈行永不丢。 |
| `caveman` | Caveman | 20 | 是 | 已移植 | 规则式散文压缩，11 种语言的规则包。 |
| `aggressive` | Aggressive | 30 | 是 | 已移植 | 老轮次摘要 + 老化。 |
| `llmlingua` | LLMLingua-2 | 35 | 是 | 不可用 | 需要 ONNX 模型与 worker 线程，插件宿主里跑不了。 |
| `ultra` | Ultra | 40 | 是 | 已移植 | 启发式 token 级剪枝，最激进的纯本地选项。 |
| `ionizer` | Ionizer | 50 | 是 | 已移植 | 采样式压缩，故意有损。 |
| `llm` | LLM Compressor | 60 | 是 | 可选后端 | 可信 Bun 宿主可接现有网关；未配置模型时 no-op，默认关闭。 |
| `omniglyph` | OmniGlyph | 90 | 是 | 实验可选 | 纯 JS 把历史 ASCII 用户文本转为 1-bit PNG；仅原生 Anthropic 的 Claude Fable 5 系列，需确认原图直传及未缓存输入。 |

LLMLingua-2 在面板上显示为不可用并写明缺什么。LLM Compressor 是可选后端：未配置模型时不工作，不会偷偷发请求。

OmniGlyph 默认关闭、无 npm 依赖。它只处理 8000–28080 字符、单页可容纳的 ASCII 历史用户段；system、assistant、工具输出与最新 user 保留原文。中文、其他 Unicode、控制字符、超页或图片比原文更大时整段跳过。当前只输出 Anthropic 原生 `image` 内容块，Chat/Responses/Gemini 原样放行。模型仅接受 `claude-fable-5` / `claude-fable-5-2`（及日期后缀）；模型名本身不证明路由直传。

只有确认当前路线保留原始 PNG、不缩放或做 OCR 转写后，才设置 `"omniglyph": {"enabled": true, "imagePassthrough": true, "cachePolicy": "uncached", "dpi": 150}`；`imagePassthrough` 是操作者的显式声明，不是插件测得的事实。若宿主明确报告不支持视觉、非 direct 传输或非 byte-preserving 图像，声明不能越过该门控。`cachePolicy` 默认 `unknown`，未知或缓存命中一律不压；只有确认文本未缓存时才估算收益，不能仅凭开关声称省钱。估算使用字符数/6、28px 图像 patch、图片缓存写入 1.25 倍及 20% 余量，仍不是供应商实际计费。没有足够估算收益则保持原文。图片 OCR 本身有损，不能用于必须逐字恢复的资料；`safe` 预设不启用它。图片命中后总 token 估算留空，独立的图像估算记在策略记录中，不能把 base64 字节/4 当图像 token。

每次最多尝试 4 个候选段，之后保持其余消息完整。`dpi` 限制在 72–300（非数值回到 150）；225 及以上使用双倍字形像素，单页仍不超过 1568×728，此时最多容纳 7020 字符，低于当前 8000 字符门槛，因此保留原文、不压缩。字体仅携带 Spleen 5×8 的 95 个 ASCII 字形，完整 BSD-2-Clause 许可见 `LICENSES/Spleen-BSD-2-Clause.txt`。

安装默认就是下文的稳妥档：开启 `session-dedup`、`ccr`、`lite`、`headroom`，其余关闭。需要 RTK、Codex Tool Output、Read Lifecycle 或散文剪枝策略时单独开启。Read Lifecycle 只折叠被同路径后续 Read 或 Write 明确取代的旧结果，保留一行说明；它会改变历史前缀。RTK 不要与 Magpie 官方 RTK 同时开启。

LLM 后端在 options 里配置，例如 `"llm": {"enabled": true, "model": "group/deepseek-v4.1-flash", "timeoutMs": 12000}`。仅可信 Bun 宿主发请求，默认使用本机 `http://127.0.0.1:3425/v1`；同步 moejs fallback 不会等待异步后端。

## ccr 与 retrieve：压掉的东西去哪了

ccr 是「把大段文本换成一个标签」的策略。它和其他压缩不一样的地方是：**原文一字不删，只是挪了个地方**。

工作流程：

1. **压缩时**：请求里有一段够长的文本（默认 2000 字符以上，且不小于 2048 字节），ccr 把它整个换成一行
   标签：`[CCR retrieve hash=955dac5846d17f19c5811f24 chars=1641]`。原文以这个
   哈希为键，存进插件数据目录的 `ccr-store.json`。请求体积当场瘦下来。
2. **模型读到标签时**：它看到的是占位符不是原文。需要原文时，它调用
   `omniroute_ccr_retrieve` 工具，把哈希递过去。
3. **retrieve 工具**：一个本地小 MCP server（`mcp/ccr-retrieve-server.mjs`，零依赖），
   拿哈希去 store 里查，把原文逐字节吐回给模型。支持 `full`（全文，上限 256KiB）、
   `head` / `tail`（前后 N 行）、`lines`（行区间）、`grep`（正则筛选）、`stats`（元信息）
   六种取法，模型可以只取它要的那一段。

**为什么要单独「装 retrieve」**：ccr 动手前先检查调用方声明的取回能力：工具清单里直接
声明 `omniroute_ccr_retrieve`、有 code tool 且 agent 在白名单、或 system/developer 的延迟
工具清单里逐行列出。三条都不成立就不压，原样放行（遥测里会看到 `no_retrieve_tool`）——
因为压了模型却没有取回手段，等于把内容真丢了。门控宁可不干活也不丢东西，所以
**`no_retrieve_tool` 仅表示门控未识别到取回声明**；工具未配置和客户端契约形态变化都可能触发，需要分别核验。

三条路径分别是 `direct`（`tools[]` 里声明）、`indirect`（有 code tool 且 agent 在白名单：
omp / pi / opencode——这是**按声明推断的启发式，不是能取回的证明**）、`deferred`
（延迟工具清单里逐行列出；判定也支持 system/developer 消息 content 块数组里的显式
`text` / `input_text` 块）。原生 Claude CLI 回环请求已验证消息文本块容器：旧门控为 `none`，修复后为 `deferred`。

原生 Codex 搜索后加载的定义位于根 `input[]` 中 `type:"tool_search_output"` 项的 `tools[]`，
其中 `type:"namespace"` 下的函数也参与判定。未加载 CCR 定义的首轮保持 `none`；加载后为 `direct`。
门控不扫描用户正文或普通工具输出。原生工具调用已逐字取回 6209 字符原文，回归覆盖加载前后状态；
结构依据官方 [Tool search](https://developers.openai.com/api/docs/guides/tools-tool-search)。
历史线性化 capture 仍不足以恢复旧请求的容器结构。注意
**有 shell 不等于能取回**：codex 常带 `exec_command`，但 shell 本身不构成 retrieve 通道，
2026-11-12 起 codex 不在间接白名单里——它要么显式声明 retrieve 工具，要么命中延迟清单。
若当前宿主上 `/mcp/run/ccr-retrieve` 返回 404（网关没把 server 派给该 agent），推荐在
Magpie Library 里把 ccr-retrieve 设成 direct（stdio 命令）：同步会按它重写 agent 配置，
比手改 `config.toml` 耐久。客户端是否已修要单独验证，不能从代码侧修好推断。

安装（一次性，二选一）：

- 面板预设区点「装 retrieve」按钮；
- 或命令行：`magpie library mcp add ccr-retrieve node <插件目录>/mcp/ccr-retrieve-server.mjs`

装完之后的第一次请求里 ccr 就开始真命中。安装时会把工具派给 agent：
默认派给 library 里已经在收 library MCP 的那些 agent；想自己点名，在插件 options 里加
`"ccrAgents": "pi,opencode"`（逗号分隔的 agent id）再点按钮。事后也能随时用
`magpie library mcp agents ccr-retrieve <a,b…>` 调整。重复安装是幂等的——已存在同名
服务器按成功处理，按钮不会因为「装过了」报错。

store 是本地文件，默认 24 小时过期、
容量有上限（单块 2MB / 全局 64MB），超了按最久未用淘汰；同一段内容被取回得越频繁，
ccr 越倾向不再压它（防乒乓）。模型读到的标签行前面会保留原文开头 200 个字符，
方便它判断要不要取回。

**严格超过** 512KiB 持久上限的块不落盘（正好 512KiB 仍可落盘），Bun 宿主跳过压缩、
原文原样发出。宿主先 `await` store 就绪才开始压，不是没就绪就跳过；本次请求产生 marker
时先把原文落盘成功再发布 marker，落盘失败则保持原文。落盘不等于永久可取回：TTL 到期
与容量淘汰仍然适用。压缩之后管线只校验 **本次真正被替换的段**，映射对不上就回滚到
ccr 进入前的快照（不是整条管线进入前的 body）。

技术细节（store 格式、ramp、门控规则、与上游 OmniRoute 的差异）见
`docs/ccr-retrieval-chain.md`。

## 四档预设

| 档 | 含义 |
| --- | --- |
| 关闭 | 全关。 |
| 稳妥 | OmniRoute 的"安全默认"：所有**可用且不删原文**的策略全开，其余不开。也就是 `session-dedup`、`ccr`、`lite`、`headroom`。这里的"无损"指原文仍在或可还原，不是"一个字节都不动"。 |
| 自定义 | 你自己逐个点出来的结果。手动改任何开关，档位自动落到这一档。 |
| 全开 | 所有可用策略全开（不可用的仍然开不了）。 |

"自定义"是结果态，不是按钮——点它没意义，所以它是灰的。

## 缓存与前缀

提供方按**请求前缀**命中 prompt cache：前缀里有一个字节变了，后面整段都按未命中计费。

lite 默认**全量改写、严格前缀稳定**：每条消息从第一轮起就走同一套确定性变换（折叠空白本身幂等），一条消息一旦发出去，此后每个字节都是同一个结果，前缀不再变化，缓存一次都不失配。代价是正在发送的这一轮也会被折叠空白与去重——用户刚打的字同样会被压缩。

把 `preserveCurrentTurn` 设成 `true` 换回保守模式：最后一条 assistant 之后的消息（没有 assistant 时整段）原样送出，只在它从「当前轮」变成「历史」的那一轮被改写一次，那一次前缀失配，之后重新稳定。代价是这条消息被改写了一次，缓存那次 miss。

`session-dedup` 认同一个开关：默认也把正在发送的这一轮照常处理，显式 `preserveCurrentTurn: true` 才保护它。理由是同一个——只保护当前轮，等于让那条消息在下一轮里被改写一次，前缀跟着变。

CCR 的 `preserveCurrentTurn` 默认 **`true`**：最后一条 assistant 之后的文本不换成 CCR 指针，没有 assistant 时全部保留；显式设为 `false` 恢复全量折叠。配置示例：`strategies.ccr: { enabled: true, preserveCurrentTurn: false }`。旧历史仍可压缩；当前内容成为历史时可能被改写一次，影响该处之后的提示缓存。这个开关只保护 CCR，不禁止其他策略改写，也不保护最后一条 assistant 本身或修复已有 marker；需要保护最近问答时使用全管线的 `preserve.lastTurns`。

`test/prefix-stability.test.mjs` 验证 middleware 路径的前缀稳定性（该路径不运行 CCR）；可信宿主中 CCR 的当前轮保护与历史转换由 `test/ccr-current-turn.test.mjs` 验证。

`preserve.lastTurns` 默认 `0`（不额外保护任何轮次）。N 按 user 消息边界计数：普通 `user → assistant → user(当前)` 中，`1` 保护当前输入，`2` 还保护上一轮问答。受保护内容排除在所有改写之外；滑出窗口时可能被改写一次，这是窗口本身带来的，不是 lite 的。

`preserve.system` 默认 `false`。开着它会把 system 段整段占位保护、跑完再还原，代价是依赖 system 内容的那一步（例如「同一段 system 写了两遍只留一份」）整段失效——上一版把它默认成 `true`，等于把那一步变成死配置。要绝对不动 system 的人显式写 `true`。

`compressToolResults` 默认 `false`，也就是不截断历史里的工具结果。把工具的输出来腰斩，模型是在读一段它不知道被切过的东西；截断还按长度改写模型已经读过的消息，前缀跟着失配。要旧行为（OmniRoute 默认会按 `maxToolLength` 截断）就显式写 `compressToolResults: true`，`maxToolLength` 仍按原样解析（低于 2000 的下限回落到 2000）。

## 超大的 body

`maxBytes` 默认 `8000000`：**超过这个尺寸的 body 一个引擎都不跑，原样发出去**，遥测里记 `tooLarge` 与 `body_too_large`。钩子只有 250 ms，而 20 MB 的 body 光 `JSON.stringify` 就要 70 ms 上下，任何引擎还没看它一眼——那种尺寸在任何机器上都压不进预算。按尺寸而不是按时钟跳过，是因为尺寸是确定的：同一份 body 每次都得到同一个判断，它贡献给上游提示词缓存的前缀就不动。判断本身不算精确字节数：先数文本长度（O(n)、不分配、永远是真实字节数的下界），下界已经过线就直接下结论，离门限还远就直接放行，只有卡在中间那一小段才付一次精确计数。在 Bun 伴随钩子侧，超限请求记录完遥测与响应关联后直接返回 `undefined`，让 Magpie 本地原样放行，不再把完整请求体回传跨过宿主的 32 MiB 响应上限（#8）。

`budgetMs` 默认 `0`，即不按时间跳过任何策略。给它一个正值，pipeline 会在超时后停掉剩下的策略——但同一个请求在负载下可能压出两种结果，而变过的 body 是缓存永远复用不了的 body，所以默认不给时间预算。引擎自己也不带 deadline（`session-dedup` 的 `timeBudgetMs` 同样默认 `0`）。

## 页面

侧栏 Plugins 组 → 压缩：一条压缩尺、档位、每个策略一行、最近八次请求。

界面默认中文；标题旁的 `EN` / `中文` 按钮可随时切换，浏览器存储可用时会记住选择。策略说明、参数标签、实验室和差异弹窗都跟随语言。文档同样成对提供，每篇顶部有中英文互链。

## 面板 · 设置

设置 → 插件：同样的档位与策略行，紧凑版。

## 面板 · 用量

用量 → Overview 末尾：压缩尺 + 最近四次请求。

首屏一行只放顺序、名字、无损/有损、一句说明、省下字节和开关；点行才展开完整描述、命中/省下/占比、执行顺序、缓存影响、读取范围，以及这个策略自己的参数（数字框、下拉、复选组）。

三个界面共用 `page/view.js` 的计算和 `page/style.css` 的样式，颜色全部取自 magpie 自己的 `--magpie-*` 变量，所以深浅色主题都跟着走。

一个已知行为：这个插件同时有 `middleware` 和 `hooks`，所以从界面上保存 options 时 magpie 会重启一次钩子宿主（不到一秒）。期间请求原样通过，之后压缩继续。纯页面插件不会有这个代价。

另一个坑：`magpie.options.set` 是**整包替换**，不是深合并。页面每次保存必须提交完整 options（包括钩子写的 `stats`），只提交改动的字段会把 `strategies`、`preserve` 一起抹掉。`app.js` / `panel.js` 的 `save()` 已经按整包写。

## 数字是从哪来的

钩子把累计统计写进插件配置目录的 `stats.json`，和 `requests.jsonl`、`captures/` 放在一起，**不碰 magpie 自己的 `plugins.json`**。那个文件 magpie 盯着 mtime，一改就重启钩子宿主——等于每压一次请求重启一次，代价远超收益。

magpie 给页面和面板的沙箱是 `connect-src 'none'`，也没有文件系统，页面不能直接读取 `stats.json`。钩子把统计发布成同目录下的 `compress-stats.js`，页面定期重新载入它来更新数字，不通过网络请求读取数据文件。

写文件时很保守：

- 先写 `.tmp` 再 rename，失败静默；
- 最快 30 秒一次（首个请求立即写一次）；
- 读回来超过 4MB 就不解析，避免被坏文件拖住；
- `COMPRESS_CORE_NO_STATS=1` 时完全不碰磁盘（测试用）。

压缩本身不依赖这些数字：文件写不进去，压缩照跑。

## 会话记录

钩子能在**每一次**经过网关的请求上留一条快照。完整对话采集默认关闭，用户主动开启后才会记录：`package.json` 出厂值为 `capture: false`，代码只在 `options.capture === true` 时记录。打开 Options 编辑器并保存出厂选项不会开启采集。已有显式 `capture: true` 的配置会继续记录，直到用户主动关闭。快照落在插件配置目录的 `captures/`，索引另存 `captures-index.json`，最多保留最近 50 条，每条上限 2MB。

页面的 CSP 是 `connect-src 'none'`，只放行插件自己的 `page/` 目录。所以数字和列表都由钩子发布成**包内 `page/` 目录**（`page-publish.js` 的落点，不是插件数据目录）下的两个脚本，页面用 `<script src>` 载入：`captures-index.js`（会话列表：id、时间、`agent`、模型、字节数）和 `compress-stats.js`（顶部统计与每个策略的 saving）。配置目录的原文只在 `captures/`；为了差异弹窗，钩子另把每条快照的 before/after 文本发布到 `page/captures/<id>.js`，这些本地生成物被 `.gitignore` 和 `package.json` 排除，但页面能读这份副本，不进安装包。行上的 `agent`（`dsh`、`pi` 等）标的是这条请求由哪一路 harness 发出。

页面每 5 秒重新取一次两个已发布脚本和 `magpie.options`，有变化就重绘，不需要手动刷新。

## 隐私

落盘只发生在插件自己的目录（`MAGPIE_CONFIG_DIR` 优先，其次 `XDG_CONFIG_HOME/magpie`，默认 `~/.config/magpie` 下的 `compress-core/`；`COMPRESS_CORE_DATA_DIR` 可整体改掉）：

- `requests.jsonl`：每个请求一行统计（原始/压缩后字节、命中哪个策略、模型、客户端），**不含正文**。开关 `telemetry.samples` 打开后才额外存最多 8 对问答，每段 1600 字符，存前先过下面这套打码。
- `captures/`：只在 `capture` 打开时才有，是完整请求正文，单条上限 2MB（超了整条不落盘，索引里标 `too_large`），只保留最新 50 条。
- `page/captures/<id>.js`：为差异弹窗发布的本地副本，含同一份 before/after 文本；`.gitignore` 与 `package.json` 已排除，不进安装包。
- `captures-index.json`：索引，不含正文。

打码在 `telemetry-store.js` 的 `SECRET_RULES`，快照与样本共用一套：私钥块整段、`ghp_`/`github_pat_`/`AKIA`/`AIza`/`sk-`/`xox?-` 形态的令牌、`eyJ…` 的 JWT、`Bearer …`、以及 `authorization`、`api_key`、`password`、`client_secret` 这类字段的值，全部换成 `[redacted:…]`；邮箱和 `C:\Users\…` 这类路径只在样本里替换（快照要能看清代码原文）。字段名保留、值丢掉，所以仍然看得出这条请求带了什么凭据。

两个开关都不碰代码本身——它们要回答的是「压缩对这段文本做了什么」。一段对话里如果有不能落盘的东西，就别打开 `capture` 和 `telemetry.samples`。

清空：页面上点「清空快照」，钩子删掉两个目录并清索引；`requests.jsonl` 直接删文件，下一次请求会重建。`ccr-store.json` 同样直接删文件——代价是已替换的原文标记暂时取不回（模型读到标签时会发现取不到，正文在 24 小时后本来也会过期）。

## 实验室

试压台回答的是「这个策略对这段文本做了什么」，所以这台**不挂 `preserve`**：实验室的输入是单独一条 user 消息，挂上 preserve 之后它永远落在「保护最近 N 轮」的窗口里，每个策略看到的都只是占位符，结果就是每个策略都「前后没区别」。

输入形态有两种：**纯文本**当成一条 user 消息；**请求体 JSON**粘真实请求体，才能测到 `rtk`（工具输出）、`session-dedup`（重复块）、`headroom`（JSON 数组）这些靠结构的策略。

没命中时面板会写出原因（中文），不留一句「前后一样」让人猜。

## 许可与来源

MIT（`LICENSE`，保留 OmniRoute 的版权行）。每个引擎都是 OmniRoute `open-sse/services/compression` 的移植；来源仓库、对应文件与移植副本的 sha256 在 `PROVENANCE.json`。

经由 OmniRoute 触达、本身是 Apache-2.0 的上游：`caveman`（github.com/JuliusBrussee/caveman）、`headroom`（github.com/headroomlabs-ai/headroom，含 `engines/gcf/` 里的 GCF 列式编解码）、`rtk`（github.com/rtk-ai/rtk）。三者的许可全文在 `LICENSES/Apache-2.0.txt`，署名在 `NOTICE`。

## 开发

```bash
node test/run.mjs                 # 全部测试（清单在 test/suites.mjs）
node test/run.mjs lite            # 只跑一套：参数是套件名（每个套件文件里的 name；例：`lite`、`gateway cases (cases.json)`）
bun test                          # 同一个入口的 bun 版：CI 就是它
node scripts/gen-page-catalog.mjs # 改完 catalog.js 后重新生成 page/engines.js
npm run build:page                # 改完 lab.js / engines 后重新打包 page/lab-engine.bundle.js
node test/live-probe.mjs          # 对着真的 magpie 打一次
```

`catalog.js` 是策略元数据的单一真相源；`page/engines.js` 是它的镜像（页面是 sandbox 里的普通 `<script>`，不能 import ES module），改 catalog 必须重新生成。

`page/lab-engine.bundle.js` 同样是产物：入口是 `page/lab-engine.js`，它 import `lab.js` 与 `catalog.js`，靠 esbuild 打成 IIFE。esbuild 不在这包的依赖里，只在改了那几个源文件之后手动跑一次 `npm run build:page`，产物跟着提交——装插件的人不需要构建环境。两个产物都别手改，改了会在下次生成时丢掉。

面板按钮点不动、或者要改页面的渲染层，先读 `DEBUGGING.md`：里面记了渲染契约、会话快照的取法，以及为什么「看起来像沙箱问题」其实不是。

`test/lite-spec.md` 和 `test/session-dedup-spec.md` 是这两个策略的行为契约，改引擎之前先看。

`cases.json` 是对外契约：23 条用例里，21 条与 magpie-community/plugins 里被合并的 history-trim (#423) 逐字一致，另外 2 条是这一包自己的默认档行为（正在发送的这一轮同样被改写、表格化的工具结果转成 `gcf-generic` 块）。它回答一个具体问题——同一份输入经过这个中间件之后，body 是否与那份实现留下的完全一致；不一致就是语义分叉，要么这里改，要么去那边论证。那 21 条显式写成保守模式（`preserveCurrentTurn: true`），因为 history-trim 的语义就是「正在发送的这一轮原样送出」，而这里默认是全量改写。magpie 仓库跑它用 `bun scripts/check.mjs`，这边等价的入口是 `node test/run.mjs "gateway cases (cases.json)"`。

## 卸载

```bash
magpie plugin rm compress-core
```

`~/.config/magpie/compress-core/` 里的遥测（`requests.jsonl`）不会被自动删掉。
