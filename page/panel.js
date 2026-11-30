// 面板版：设置里的插件标签页。两级视图 + 实验室全窗口。
// 主面板：预设 + 会话列表；自定义策略：策略开关 + 高级设置；实验室：试压工具。
(function () {
  "use strict"

  var V = globalThis.CompressView
  var U = globalThis.CompressUI
  var I18N = globalThis.CompressI18n
  var $ = function (id) { return document.getElementById(id) }
  var which = document.body.dataset.panel || "settings"
  var lang = I18N ? I18N.lang : "zh"
  var T = V.text(lang)
  function pick(zh, en) { return I18N && I18N.pick ? I18N.pick(zh, en) : zh }
  function tr(text) { return I18N && I18N.t ? I18N.t(text) : text }
  if (I18N && I18N.onChange) {
    I18N.onChange(function (next) {
      lang = next
      T = V.text(lang)
      safePaint()
    })
  }
  var options = {}
  var state = { preset: "safe", open: {}, view: "main", pinned: null }
  // 页面读不到 capture-store.js，保留上限在这里镜像一份，只用于提示文案。
  var KEEP_CAPTURES = 50
  var pendingPatch = null
  var ccrPending = null
  var clearPending = { captureCommand: null, telemetryCommand: null }
  var clearNotice = { kind: "", tone: "" }
  var timer = 0
  var writeAt = 0
  var lastStats = ""
  var lastOptions = ""
  var optionsListeners = []

  function notifyOptions() { optionsListeners.forEach(function (fn) { fn() }) }

  // ═══ 视图切换 ═══

  function switchView(viewName) {
    state.view = viewName
    var views = { main: "viewMain", custom: "viewCustom", lab: "viewLab" }
    Object.keys(views).forEach(function (name) {
      var el = $(views[name])
      if (el) {
        if (name === viewName) {
          el.removeAttribute("hidden")
          el.style.display = "block"
        } else {
          el.setAttribute("hidden", "")
          el.style.display = "none"
        }
      }
    })
  }

  function bindViewButtons() {
    var btnPipeline = $("btnPipeline")
    if (btnPipeline) btnPipeline.addEventListener("click", function () {
      var panel = $("pipelinePanel")
      if (!panel) return
      panel.hidden = !panel.hidden
      btnPipeline.setAttribute("aria-expanded", panel.hidden ? "false" : "true")
    })
    var btnCustom = $("btnCustom")
    var btnLab = $("btnLab")
    var btnLabFromCustom = $("btnLabFromCustom")
    var backFromCustom = $("backFromCustom")
    var backFromLab = $("backFromLab")

    if (btnCustom) btnCustom.addEventListener("click", function () { switchView("custom") })
    if (btnLab) btnLab.addEventListener("click", function () { switchView("lab") })
    if (btnLabFromCustom) btnLabFromCustom.addEventListener("click", function () { switchView("lab") })
    if (backFromCustom) backFromCustom.addEventListener("click", function () { switchView("main") })
    if (backFromLab) backFromLab.addEventListener("click", function () { switchView("main") })
  }

  // ═══ 数据流 ═══

  function throttle() {
    var wait = Math.max(0, 1100 - (Date.now() - writeAt))
    clearTimeout(timer)
    timer = setTimeout(flush, wait)
  }

  function flushNow() {
    clearTimeout(timer)
    flush()
  }

  function paintSaveBtn() {
    var btn = $("saveOptions")
    if (!btn) return
    btn.disabled = !pendingPatch
    btn.classList.toggle("dirty", !!pendingPatch)
  }

  // ═══ ccr retrieve 工具安装 ═══
  // 页面不能 spawn：把命令写进 options，下一次本地请求时宿主执行
  // （options-commands.js 的 processCcrCommand），结果发布成 compress-ccr-status.js。
  function installCcr() {
    var btn = $("installCcr")
    if (btn) btn.disabled = true
    var id = "ccr-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8)
    magpie.options
      .get()
      .then(function (fresh) {
        // 与 flush 同一原则：以最新 options 为底只加一个键，不拿页面旧副本整包盖。
        var next = Object.assign({}, fresh && typeof fresh === "object" ? fresh : {})
        next.ccrCommand = { id: id, action: "install-mcp" }
        return magpie.options.set(next)
      })
      .then(function (saved) {
        options = saved && typeof saved === "object" ? saved : options
        ccrPending = id
        setMessage(T.ccrSent || "已提交，下个请求执行")
        paintCcrBtn()
      })
      .catch(function () {
        if (btn) btn.disabled = false
        setMessage(T.failedWrite, "err")
      })
  }

  function paintCcrBtn() {
    var btn = $("installCcr")
    if (!btn) return
    var st = globalThis.__COMPRESS_CORE_CCR__
    if (st && st.status === "done") {
      btn.disabled = true
      btn.textContent = T.ccrDone || "retrieve 工具已装好"
      return
    }
    if (st && st.status === "error" && (!ccrPending || st.id === ccrPending)) {
      btn.disabled = false
      btn.textContent = T.ccrFailed || "安装失败，点击重试"
      return
    }
    if (ccrPending) {
      btn.disabled = true
      btn.textContent = T.ccrSent || "已提交，下个请求执行"
      return
    }
    btn.disabled = false
    btn.textContent = T.ccrInstall || "安装 retrieve 工具"
  }

  function withoutStats(o) {
    var c = Object.assign({}, o)
    delete c.stats
    return c
  }

  // 落盘语义：先取最新 options，把挂起的改动叠上去再整包写回。
  // 旧版直接写页面持有的整份 options——主面板和设置面板同时开着、或 5 秒轮询
  // 恰好刷新过页面副本时，会把别人刚写的键整包盖掉（策略开关因此抖动）。
  function flush() {
    if (!pendingPatch) return
    var patch = pendingPatch
    pendingPatch = null
    writeAt = Date.now()
    magpie.options
      .get()
      .then(function (fresh) {
        var next = mergeInto(fresh && typeof fresh === "object" ? fresh : {}, patch)
        return magpie.options.set(next)
      })
      .then(function (saved) {
        options = saved && typeof saved === "object" ? saved : options
        lastOptions = JSON.stringify(withoutStats(options))
        notifyOptions()
        setMessage(T.savedOk || "已保存并生效")
        safePaint()
      })
      .catch(function () {
        // 失败把改动挂回去，保存按钮保持脏态，还能重试
        pendingPatch = mergeInto(patch, pendingPatch || {})
        setMessage(T.failedWrite, "err")
        paintSaveBtn()
      })
  }

  function mergeInto(target, patch) {
    Object.keys(patch).forEach(function (key) {
      var value = patch[key]
      if (value && typeof value === "object" && !Array.isArray(value)) {
        target[key] = Object.assign({}, target[key] || {}, value)
      } else {
        target[key] = value
      }
    })
    return target
  }

  function save(patch) {
    options = mergeInto(Object.assign({}, options), patch)
    // 改动单独记账：flush 时叠到最新 options 上，不靠页面这份可能过期的整包。
    pendingPatch = mergeInto(pendingPatch || {}, patch)
    paintSaveBtn()
    throttle()
  }

  function setMessage(text, tone) {
    var m = $("message")
    if (!m) return
    m.textContent = text || ""
    m.className = "message" + (tone ? " " + tone : "")
    m.hidden = !text
  }

  // ═══ 渲染 ═══

  function paint() {
    var all = strategies()
    // 档位是按策略组合回推的；只有用户点了「自定义」才用 pinned 覆盖，
    // 因为「自定义」等于「不属于任何预设」本身没有可回推的组合。
    state.preset = state.pinned || V.presetOf(all)
    paintPresets()
    paintCcrBtn()
    paintClearControls()
    paintCcrStatusBar()
    // The Usage panel is this file too: it declares #meter and nothing painted it,
    // so that tab stayed blank while the numbers were already published. A panel
    // without a #meter (the settings one) returns at once.
    paintMeter()
    paintPipeline()
    paintRows()
    paintAdvanced()
    paintSessions()
  }

  // view.js 的 V.engines() 返回数组（每项带 id），V.cards() 产出卡片，列表统一交给 U.rows 渲染。
  // 根因记录：V.engines() 返回数组，旧代码按 map 取 V.engines()[id.id] 得 undefined，
  // 随后调用了 registerView 从未导出的 U.row/U.box/T.status，paint() 抛错 → init 中断 → 所有按钮无监听。

  function safePaint() {
    try {
      paint()
    } catch (err) {
      setMessage(pick("渲染失败：", "Render failed: ") + (err && err.message ? err.message : err), "err")
      if (globalThis.console) console.error("[Compress] paint failed", err)
    }
  }

  function paintPresets() {
    var host = $("presets")
    if (!host) return
    U.clear(host)
    ;["off", "safe", "custom", "all"].forEach(function (id) {
      var label = (T.presets && T.presets[id]) || id
      var btn = U.el("button", "opt" + (state.preset === id ? " on" : ""), label)
      btn.type = "button"
      btn.setAttribute("aria-selected", state.preset === id ? "true" : "false")
      btn.addEventListener("click", function () {
        // 四个档位按钮只管显示与切换，不管导航：视图切换是齿轮的事。
        if (id === "custom") {
          // 「自定义」不对应任何策略组合，点它只把选中态落到自定义，
          // 具体开哪几个开关留在自定义策略屏里做。
          state.pinned = "custom"
          state.preset = "custom"
          paintPresets()
          return
        }
        var next = V.presetStrategies(id)
        options.strategies = next
        state.pinned = null
        state.preset = id
        save({ strategies: next })
        safePaint()
      })
      host.append(btn)
    })
    var hint = $("presetHint")
    if (hint) hint.textContent = (T.presetHint && T.presetHint[state.preset]) || ""
  }

  function paintMeter() {
    var host = $("meter")
    if (!host) return
    var stats = statsSummary()
    U.meter(host, V.meter(stats, lang), T)
    if (!stats && T.statsFileNote) {
      var note = U.el("p", "hint")
      note.textContent = T.statsFileNote
      host.appendChild(note)
    }
  }

  function paintPipeline() {
    var host = $("pipelineSteps")
    if (!host) return
    U.clear(host)
    var enabled = strategies()
    V.engines().slice().sort(function (a, b) { return a.stackPriority - b.stackPriority }).forEach(function (engine) {
      var on = enabled[engine.id] === true
      var step = U.el("li", "pipeline-step" + (on ? " is-on" : " is-off"))
      step.append(U.el("span", "pipeline-num", String(engine.stackPriority)), U.el("span", "pipeline-name", engine.label))
      if (!on) step.append(U.el("span", "pipeline-off", engine.available === false ? pick("依赖未配置", "dependency not configured") : pick("未启用", "not enabled")))
      host.append(step)
    })
  }

  function paintRows() {
    var host = $("rows")
    if (!host) return
    U.rows(host, V.cards(strategies(), statsSummary(), lang), {
      T: T,
      open: state.open,
      config: configMap(),
      grouped: true,
      onToggle: toggleOpen,
      onSwitch: function (id, next) {
        var all = strategies()
        all[id] = next
        options.strategies = all
        // 手动改开关后档位回到真实回推，之前手点的「自定义」不再抢占显示。
        state.pinned = null
        save({ strategies: all })
        safePaint()
      },
      onField: function (id, key, value) {
        var cfg = Object.assign({}, configOf(id))
        cfg[key] = value
        options[id] = cfg
        var patch = {}
        patch[id] = cfg
        save(patch)
      },
    })
  }

  function toggleOpen(id) {
    state.open[id] = !state.open[id]
    var row = document.querySelector('.row[data-id="' + id + '"]')
    var detail = $("d-" + id)
    if (row) row.setAttribute("aria-expanded", state.open[id] ? "true" : "false")
    if (detail) detail.hidden = !state.open[id]
  }

  function paintAdvanced() {
    var budget = $("budget")
    var lastTurns = $("lastTurns")
    var keep = $("preserveSystem")
    if (budget && document.activeElement !== budget) {
      budget.value = options.budgetMs != null ? options.budgetMs : 0
    }
    if (lastTurns && document.activeElement !== lastTurns) {
      var turns = options.preserve && options.preserve.lastTurns != null ? options.preserve.lastTurns : 0
      lastTurns.value = turns
    }
    if (keep) {
      // Keep this identical to pipeline.js: only an explicit true protects system.
      var keepSystem = !!(options.preserve && options.preserve.system === true)
      keep.setAttribute("aria-checked", keepSystem ? "true" : "false")
    }
    var captureFull = $("captureFull")
    if (captureFull) {
      captureFull.setAttribute("aria-checked", options.capture === true ? "true" : "false")
    }
  }

  // 索引条目：{ id, at, protocol, agent, model, before, after, saved, summary }（字节数 + ISO 时间）
  // 完整 before/after 文本不在这里，只存在 <config>/magpie/compress-core/captures/<id>.json。

  // 页面能拿到数据的只有两条路：`magpie.options`（写它会重载 hooks host，钩子已不再往里写
  // stats）和页面自己的目录。所以数字和列表都由钩子发布成同目录的脚本，用 <script src> 取。
  var wheel = [
    { id: "statsScript", file: "compress-stats.js" },
    { id: "capturesScript", file: "captures-index.js" },
    { id: "ccrStatusScript", file: "compress-ccr-status.js" },
  ]
  var lastData = ""

  function statsSummary() {
    var published = globalThis.__COMPRESS_CORE_STATS__
    if (published && typeof published === "object") return published
    return options.stats || null
  }

  function captureList() {
    var published = globalThis.__COMPRESS_CAPTURES_INDEX__
    if (Object.prototype.toString.call(published) === "[object Array]") return published.slice()
    return ((options.stats && options.stats.captures) || []).slice()
  }

  function dataSignature() {
    try {
      return JSON.stringify([globalThis.__COMPRESS_CORE_STATS__ || null, globalThis.__COMPRESS_CAPTURES_INDEX__ || null, globalThis.__COMPRESS_CORE_CCR__ || null])
    } catch { return "" }
  }

  function capturesSignature() {
    try { return JSON.stringify(globalThis.__COMPRESS_CAPTURES_INDEX__ || null) } catch { return "" }
  }

  function statsSignature() {
    try { return JSON.stringify(globalThis.__COMPRESS_CORE_STATS__ || null) } catch { return "" }
  }

  function reconcileClearPending() {
    var resolved = false
    if (clearPending.captureCommand) {
      if (capturesSignature() !== clearPending.captureCommand.capSig || statsSignature() !== clearPending.captureCommand.statsSig) {
        clearPending.captureCommand = null
        clearNotice = clearPending.telemetryCommand
          ? { kind: "queued-telemetry", tone: "" }
          : { kind: "done-capture", tone: "done" }
        resolved = true
      }
    }
    if (clearPending.telemetryCommand) {
      if (statsSignature() !== clearPending.telemetryCommand.statsSig) {
        clearPending.telemetryCommand = null
        clearNotice = clearPending.captureCommand
          ? { kind: "queued-capture", tone: "" }
          : { kind: "done-telemetry", tone: "done" }
        resolved = true
      }
    }
    return resolved
  }

  function loadPublished() {
    var left = wheel.length
    var settle = function () {
      left -= 1
      if (left > 0) return
      var resolved = reconcileClearPending()
      var now = dataSignature()
      if (now === lastData) {
        if (resolved) paintClearControls()
        return
      }
      lastData = now
      safePaint()
    }
    wheel.forEach(function (item) {
      var old = document.getElementById(item.id)
      if (old && old.parentNode) old.parentNode.removeChild(old)
      var script = document.createElement("script")
      script.id = item.id
      script.src = item.file + "?t=" + Date.now()
      script.onload = settle
      // 文件还没生成（从未有过记录、或刚装好）：保持原来的提示。
      script.onerror = settle
      ;(document.body || document.documentElement).append(script)
    })
  }

  function sessionRate(cap) {
    var before = Number(cap.before) || 0
    if (!before) return 0
    return (before - (Number(cap.after) || 0)) / before
  }

  function paintCcrStatusBar() {
    var bar = $("ccrStatusBar")
    if (!bar) return
    U.clear(bar)
    var s = statsSummary()
    var ccr = s && s.ccr
    if (!ccr || typeof ccr !== "object") {
      bar.hidden = true
      return
    }
    var count = 0
    if (ccr.status === "disabled") {
      bar.append(U.el("span", "ccr-pill muted", T.ccrGateDisabled || "CCR 未启用"))
      count++
    } else if (ccr.reason === "no_retrieve_tool" || ccr.mode === "none") {
      bar.append(U.el("span", "ccr-pill warn", T.ccrGateMissing || "CCR：未检测到取回工具"))
      count++
    } else if (ccr.mode) {
      bar.append(U.el("span", "ccr-pill ok", (T.ccrGateReady || "CCR 门控就绪（{mode}）").replace("{mode}", ccr.mode)))
      count++
    }
    var entries = Number(ccr.storeEntries) || 0
    var bytes = Number(ccr.storeBytes) || 0
    if (entries > 0 || bytes > 0) {
      bar.append(U.el("span", "ccr-pill muted", (T.ccrStoreStats || "CCR 原文存储：{n} 块 · {size}（只读统计，不含在清空会话内）")
        .replace("{n}", String(entries))
        .replace("{size}", fmtBytes(bytes))))
      count++
    }
    bar.hidden = count === 0
  }

  function paintSessions() {
    var host = $("sessionList")
    var hint = $("sessionHint")
    if (!host) return

    var captures = captureList()
    captures.sort(function (a, b) { return new Date(b.at).getTime() - new Date(a.at).getTime() })

    U.clear(host)

    if (!captures.length) {
      var recentList = (statsSummary() && Array.isArray(statsSummary().recent)) ? statsSummary().recent : []
      if (recentList.length) {
        if (hint) hint.textContent = (options.capture === true
          ? (T.recentSummaryHintOn || "暂无完整快照，以下为最近 {n} 条无正文摘要；下一条经过网关的请求会生成可对比的完整快照。")
          : (T.recentSummaryHintOff || "未开启对话快照：以下为最近 {n} 条无正文摘要（不含隐私文本）。到「自定义策略 → 高级设置」开启完整对话快照后可点开看原文差异。")
        ).replace("{n}", String(recentList.length))
        recentList.forEach(function (item) {
          var before = Number(item.beforeBytes) || 0
          var after = Number(item.afterBytes) || 0
          var rate = before ? (before - after) / before : 0
          var row = document.createElement("div")
          row.className = "session-row is-summary"

          var info = document.createElement("div")
          info.className = "session-info"
          var preview = document.createElement("div")
          preview.className = "session-preview"
          preview.textContent = item.model || "(未知模型)"
          var metaRow = document.createElement("div")
          metaRow.className = "session-meta"
          var timeSpan = document.createElement("span")
          timeSpan.textContent = fmtTime(item.ts)
          var protoSpan = document.createElement("span")
          protoSpan.textContent = item.protocol || "chat"
          metaRow.append(timeSpan, protoSpan)
          if (item.agent) {
            var agentSpan = document.createElement("span")
            agentSpan.className = "session-agent"
            agentSpan.textContent = item.agent
            metaRow.append(agentSpan)
          }
          info.append(preview, metaRow)

          var tags = document.createElement("div")
          tags.className = "session-strategies"
          var hits = Array.isArray(item.hits) ? item.hits : []
          if (hits.length) {
            hits.slice(0, 3).forEach(function (id) {
              var t = document.createElement("span")
              t.className = "strategy-tag"
              t.textContent = id
              tags.append(t)
            })
          } else {
            var miss = document.createElement("span")
            miss.className = "strategy-tag"
            miss.textContent = item.skipReason === "no_retrieve_tool" ? "no_retrieve_tool" : (T.noHitTag || "未命中")
            tags.append(miss)
          }

          var size = document.createElement("span")
          size.className = "session-size"
          size.textContent = fmtBytes(before) + " → " + fmtBytes(after)
          var rateEl = document.createElement("span")
          rateEl.className = "session-rate " + (rate > 0 ? "good" : rate < 0 ? "bad" : "")
          rateEl.textContent = fmtRate(rate)

          row.append(info, tags, size, rateEl)
          host.append(row)
        })
        return
      }
      if (hint) hint.textContent = options.capture !== true
        ? pick("暂无记录。打开下面的「记录完整快照」后，每条经过网关的请求都会在这里留一条。", "No records yet. Turn on “Record full snapshots” below and every request through the gateway will leave a row here.")
        : pick("暂无记录。记录已打开，下一条经过网关的请求就会出现在这里，保留最新 " + KEEP_CAPTURES + " 条。", "No records yet. Recording is on; the next request through the gateway appears here. The newest " + KEEP_CAPTURES + " are kept.")
      return
    }
    if (hint) hint.textContent = pick(captures.length + " / " + KEEP_CAPTURES + " 条记录 · 点击一条查看差异", captures.length + " / " + KEEP_CAPTURES + " records · click one to see the diff")

    captures.forEach(function (cap) {
      var rate = sessionRate(cap)
      var before = Number(cap.before) || 0
      var after = Number(cap.after) || 0

      var row = document.createElement("button")
      row.className = "session-row"
      row.type = "button"
      row.dataset.id = cap.id
      row.setAttribute("aria-label", pick((cap.model || "请求") + "，" + fmtBytes(before) + " 压缩到 " + fmtBytes(after), (cap.model || "request") + ", " + fmtBytes(before) + " compressed to " + fmtBytes(after)))

      var info = document.createElement("div")
      info.className = "session-info"

      var preview = document.createElement("div")
      preview.className = "session-preview"
      preview.textContent = cap.model || "(未知模型)"

      var metaRow = document.createElement("div")
      metaRow.className = "session-meta"
      var timeSpan = document.createElement("span")
      timeSpan.textContent = fmtTime(cap.at)
      var protoSpan = document.createElement("span")
      protoSpan.textContent = cap.protocol || "chat"
      metaRow.append(timeSpan, protoSpan)
      if (cap.agent) {
        var agentSpan = document.createElement("span")
        agentSpan.className = "session-agent"
        agentSpan.textContent = cap.agent
        metaRow.append(agentSpan)
      }
      info.append(preview, metaRow)

      var tags = document.createElement("div")
      tags.className = "session-strategies"
      var tag = document.createElement("span")
      tag.className = "strategy-tag"
      tag.textContent = cap.summary ? "仅摘要" : "全文"
      tags.append(tag)

      var size = document.createElement("span")
      size.className = "session-size"
      size.textContent = fmtBytes(before) + " → " + fmtBytes(after)

      var rateEl = document.createElement("span")
      rateEl.className = "session-rate " + (rate > 0 ? "good" : rate < 0 ? "bad" : "")
      rateEl.textContent = fmtRate(rate)

      row.append(info, tags, size, rateEl)
      row.addEventListener("click", function () { showDiffModal(cap) })
      host.append(row)
    })
  }

  // ═══ 差异弹窗 ═══

  // 完整快照按需加载：页面 CSP 只允许同源脚本，所以用 <script> 而不是 fetch。
  // capture-store 在每条 capture 落盘时同步发布 page/captures/<id>.js。
  var captureCache = {}

  function ensureCapture(id) {
    if (captureCache[id]) return Promise.resolve(captureCache[id])
    var store = globalThis.__COMPRESS_CAPTURES__
    if (store && store[id]) {
      captureCache[id] = store[id]
      return Promise.resolve(store[id])
    }
    return new Promise(function (resolve) {
      var done = false
      var finish = function (value) {
        if (done) return
        done = true
        resolve(value || null)
      }
      var script = document.createElement("script")
      script.src = "captures/" + encodeURIComponent(id) + ".js"
      script.onload = function () {
        var got = globalThis.__COMPRESS_CAPTURES__ ? globalThis.__COMPRESS_CAPTURES__[id] : null
        if (got) captureCache[id] = got
        finish(got)
      }
      script.onerror = function () { finish(null) }
      document.head.append(script)
      setTimeout(function () { finish(captureCache[id] || null) }, 6000)
    })
  }

  function onDiffKey(ev) {
    if (ev && ev.key === "Escape") hideDiffModal()
  }

  function showDiffModal(cap) {
    var modal = $("diffModal")
    var title = $("diffTitle")
    var meta = $("diffMeta")
    var body = $("diffBody")
    if (!modal || !body) return

    if (title) title.textContent = pick("压缩前后差异", "Before & after")
    if (meta) {
      U.clear(meta)
      var rate = sessionRate(cap)
      var items = [
        fmtTime(cap.at),
        cap.model || "",
        cap.protocol || "",
        fmtBytes(Number(cap.before) || 0) + " → " + fmtBytes(Number(cap.after) || 0),
        pick("压缩率 ", "rate ") + fmtRate(rate),
      ]
      items.forEach(function (text) {
        if (!text) return
        var span = document.createElement("span")
        span.textContent = text
        meta.append(span)
      })
    }

    renderDiffBody(body, cap, null, "loading")
    modal.hidden = false
    modal.removeAttribute("hidden")
    modal.style.display = "flex"

    var closeBtn = $("diffClose")
    var backdrop = $("diffBackdrop")
    if (closeBtn) closeBtn.onclick = hideDiffModal
    if (backdrop) backdrop.onclick = hideDiffModal
    document.addEventListener("keydown", onDiffKey)

    if (cap.summary) {
      renderDiffBody(body, cap, null, "summary")
      return
    }
    ensureCapture(cap.id).then(function (record) {
      if (modal.hidden) return
      renderDiffBody(body, cap, record, record ? "ready" : "missing")
    })
  }

  function hideDiffModal() {
    var modal = $("diffModal")
    if (modal) {
      modal.hidden = true
      modal.setAttribute("hidden", "")
      modal.style.display = "none"
    }
    document.removeEventListener("keydown", onDiffKey)
  }

  // 实测一份 150 KB 快照有 3326 行，第一处变化在第 891 行；
  // 所以不能只渲染开头——先按公共前缀定位，再渲染差异附近的行窗口。
  var DIFF_WINDOW = 30
  var MAX_LINE_CHARS = 400

  // report.strategies[].reason 的实测取值，未知值原样透出，不做猜测。
  var REASON_ZH = {
    changed: "有改动",
    disabled: "未启用",
    unavailable: "不可用",
    no_repeat_eligible_block: "没有可折叠的重复块",
    nothing_to_remove: "扫过了：这段文本里没有它能去掉的东西",
    no_whitespace_or_tool_result_change: "没有可清理的空白或工具输出",
    no_eligible_json_array_or_not_smaller: "没有可压缩的 JSON，或压缩后不更小",
    budget_exceeded: "超出时间预算",
    failed_open: "出错后放行",
    no_retrieve_tool: "未识别到取回契约，请检查 MCP 配置和工具声明",
    image_protocol_unsupported: "当前协议不支持此图像策略",
    image_model_unsupported: "当前模型不在图像策略支持范围",
    image_transport_unsupported: "当前路由不满足原图传输条件",
    image_transport_unconfirmed: "尚未确认路由原图直传",
    image_cache_unconfirmed: "尚未确认文本未命中缓存",
    no_eligible_image_text: "没有符合条件的历史 ASCII 文本",
    image_limits_exceeded: "图像超过页数或尺寸上限",
    image_not_cheaper: "图像 token 估算没有足够收益",
    image_not_smaller: "编码后请求体没有变小",
    image_encode_failed: "图像编码失败，原样放行",
    no_matching_tool_output_filter: "没有匹配上的工具输出",
    protocol_not_responses: "不是 responses 协议",
    no_eligible_response_item: "没有可压缩的响应项",
    round_trip_mismatch: "还原校验没过，已整包回退",
    body_too_large: "body 超过尺寸上限，原样放行",
    engine_error: "引擎出错，已回退",
  }

  function renderStrategyReport(report) {
    var rows = (report && report.strategies) || []
    var active = rows.filter(function (row) { return row.enabled === true || row.status === "hit" })
    var rest = rows.length - active.length

    var wrap = U.el("section", "diff-report")
    var head = U.el("div", "diff-report-head")
    var tokens =
      report && report.estimatedBeforeTokens != null && report.estimatedAfterTokens != null
        ? pick("约 " + report.estimatedBeforeTokens.toLocaleString("zh-CN") + " → " + report.estimatedAfterTokens.toLocaleString("zh-CN") + " token", "~" + report.estimatedBeforeTokens.toLocaleString("en-US") + " → " + report.estimatedAfterTokens.toLocaleString("en-US") + " tokens")
        : report && report.tokenEstimation === "unavailable_for_images" ? pick("图像 token 另计", "Image tokens estimated separately") : ""
    head.append(
      U.el("span", "", pick("策略贡献", "Strategy contributions")),
      U.el("span", "muted", tokens + (report && report.totalMs != null ? pick(" · 总耗时 " + report.totalMs + " ms", " · total " + report.totalMs + " ms") : "")),
    )
    wrap.append(head)

    if (!active.length) {
      wrap.append(U.el("p", "diff-note", pick("这次请求没有任何策略被启用。", "No strategy was enabled for this request.")))
      return wrap
    }

    var list = U.el("div", "diff-report-rows")
    active.forEach(function (row) {
      var hit = row.status === "hit"
      var line = U.el("div", "diff-report-row")
      line.append(
        U.el("span", "diff-report-name", row.label || row.id),
        U.el("span", "diff-report-verdict " + (hit ? "hit" : "skip"), hit ? pick("命中", "hit") : tr(REASON_ZH[row.reason] || row.reason || pick("跳过", "skipped"))),
        U.el("span", "diff-report-saved", row.savedBytes ? fmtBytes(row.savedBytes) : "—"),
        U.el("span", "diff-report-ms", (row.ms != null ? row.ms : 0) + " ms"),
      )
      list.append(line)
    })
    wrap.append(list)

    if (rest > 0) wrap.append(U.el("p", "diff-note", pick("另有 " + rest + " 个策略未启用。", "Another " + rest + " strategies were not enabled.")))
    return wrap
  }

  function diffStats(beforeText, afterText) {
    var beforeLines = (beforeText || "").split("\n")
    var afterLines = (afterText || "").split("\n")
    var beforeSet = new Set(beforeLines)
    var afterSet = new Set(afterLines)

    var added = 0
    afterLines.forEach(function (line) { if (!beforeSet.has(line)) added++ })
    var removed = 0
    beforeLines.forEach(function (line) { if (!afterSet.has(line)) removed++ })

    var prefix = 0
    while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) prefix++

    var longest = Math.max(beforeLines.length, afterLines.length)
    if (prefix === beforeLines.length && prefix === afterLines.length) {
      return {
        beforeLines: beforeLines, afterLines: afterLines, beforeSet: beforeSet, afterSet: afterSet,
        added: 0, removed: 0, prefix: prefix, start: 0, end: Math.min(40, longest),
        note: pick("两段文本逐行一致（" + beforeLines.length + " 行）——这次压缩没有改动文本内容。", "The two texts are identical line by line (" + beforeLines.length + " lines) — this compression changed no content."),
      }
    }

    return {
      beforeLines: beforeLines, afterLines: afterLines, beforeSet: beforeSet, afterSet: afterSet,
      added: added, removed: removed, prefix: prefix,
      start: Math.max(0, prefix - DIFF_WINDOW),
      end: Math.min(longest, prefix + DIFF_WINDOW * 2),
      note: added === 0 && removed === 0
        ? pick("行顺序或重复次数发生变化，首处差异在第 " + (prefix + 1) + " 行。", "Line order or repetition count changed; the first difference is at line " + (prefix + 1) + ".")
        : pick("前 " + prefix + " 行完全相同，差异从第 " + (prefix + 1) + " 行开始；"
          + "逐行比对共新增 " + added + " 行、少了 " + removed + " 行。", "The first " + prefix + " lines are identical; the diff starts at line " + (prefix + 1) + ". "
          + "Line-by-line comparison: " + added + " lines added, " + removed + " lines removed."),
    }
  }

  function renderLines(lines, offset, classify) {
    return lines
      .map(function (line, i) {
        var text = line.length > MAX_LINE_CHARS
          ? line.slice(0, MAX_LINE_CHARS) + pick(" …（本行还有 " + (line.length - MAX_LINE_CHARS) + " 字符）", " …(" + (line.length - MAX_LINE_CHARS) + " more chars)")
          : line
        var cls = classify(line)
        return (
          '<span class="diff-line' + (cls ? " " + cls : "") + '">'
          + '<span class="diff-lineno">' + (offset + i + 1) + "</span>"
          + escapeHtml(text)
          + "</span>"
        )
      })
      .join("")
  }

  function renderDiffBody(host, cap, record, phase) {
    U.clear(host)

    var beforeBytes = Number(cap.before) || 0
    var afterBytes = Number(cap.after) || 0
    var rate = sessionRate(cap)

    var header = U.el("div", "diff-header")
    var stats = U.el("div", "diff-stats")
    var cells = [
      [pick("压缩前", "Before"), fmtBytes(beforeBytes), ""],
      [pick("压缩后", "After"), fmtBytes(afterBytes), ""],
      [pick("压缩率", "Rate"), fmtRate(rate), rate > 0 ? "good" : ""],
      [pick("节省", "Saved"), fmtBytes(Math.max(0, beforeBytes - afterBytes)), ""],
    ]
    cells.forEach(function (cell) {
      var box = U.el("div", "diff-stat")
      box.append(U.el("span", "k", cell[0]), U.el("span", "v " + cell[2], cell[1]))
      stats.append(box)
    })

    var progressWrap = U.el("div", "")
    var progressBar = U.el("div", "progress-bar")
    var fill = U.el("i")
    fill.style.width = Math.min(100, Math.max(0, rate * 100)) + "%"
    progressBar.append(fill)
    progressWrap.append(progressBar)
    header.append(stats, progressWrap)
    host.append(header)

    if (phase === "loading") {
      host.append(U.el("p", "diff-note", pick("正在加载完整快照…", "Loading the full snapshot…")))
      return
    }
    if (!record) {
      host.append(
        U.el(
          "p",
          "diff-note",
          pick("这条记录的完整快照没有随页面发布（可能已被清理或超过发布上限），只剩索引里的体积、模型与协议。", "The full snapshot for this record was not published with the page (it may have been cleaned up or exceeded the publish cap); only the size, model, and protocol from the index are left."),
        ),
      )
      return
    }

    var st = diffStats(record.beforeText, record.afterText)
    host.append(U.el("p", "diff-note", st.note))

    var panes = U.el("div", "diff-panes")

    var leftPane = U.el("div", "diff-pane")
    var leftHead = U.el("div", "diff-pane-head")
    leftHead.append(
      U.el("span", "diff-pane-title", pick("处理前 · 第 " + (st.start + 1) + "–" + Math.min(st.end, st.beforeLines.length) + " 行", "Before · lines " + (st.start + 1) + "–" + Math.min(st.end, st.beforeLines.length))),
      U.el("span", "diff-pane-size", fmtBytes(beforeBytes)),
    )
    var leftBody = U.el("div", "diff-pane-body")
    leftBody.innerHTML = renderLines(st.beforeLines.slice(st.start, st.end), st.start, function (line) {
      return st.afterSet.has(line) ? "" : "is-removed"
    })
    leftPane.append(leftHead, leftBody)

    var rightPane = U.el("div", "diff-pane")
    var rightHead = U.el("div", "diff-pane-head")
    rightHead.append(
      U.el("span", "diff-pane-title", pick("处理后 · 第 " + (st.start + 1) + "–" + Math.min(st.end, st.afterLines.length) + " 行", "After · lines " + (st.start + 1) + "–" + Math.min(st.end, st.afterLines.length))),
      U.el("span", "diff-pane-size", fmtBytes(afterBytes)),
    )
    var rightBody = U.el("div", "diff-pane-body")
    rightBody.innerHTML = renderLines(st.afterLines.slice(st.start, st.end), st.start, function (line) {
      return st.beforeSet.has(line) ? "" : "is-added"
    })
    rightPane.append(rightHead, rightBody)

    panes.append(leftPane, rightPane)
    host.append(panes)

    if (st.prefix > 0) {
      host.append(U.el("p", "diff-note", pick("窗口外还有 " + st.prefix + " 行完全一致的内容未显示。", st.prefix + " more identical lines outside the window are not shown.")))
    }

    host.append(renderStrategyReport(record.report))
  }

  // 差异高亮

  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  }

  // ═══ 工具函数 ═══

  function fmtBytes(n) {
    if (n < 1024) return n + " B"
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB"
    return (n / 1024 / 1024).toFixed(2) + " MB"
  }

  function fmtTime(value) {
    var d = new Date(value)
    if (!value || isNaN(d.getTime())) return "—"
    var today = new Date()
    var sameDay = d.toDateString() === today.toDateString()
    return sameDay
      ? d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString(lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
  }

  // rate 已是 0..1 的比率；小数点放进 fmtBytes 的 KB 显示之后，近 0.5%
  // 的保存会被四舍五入抹成「同体积」，于是 ±0% 的行必须显示 0%，不能带上负号。
  function fmtRate(rate) {
    var value = Number(rate) || 0
    var pct = Math.round(value * 100)
    if (pct === 0) return "0%"
    return (pct > 0 ? "-" : "+") + Math.abs(pct) + "%"
  }

  function strategies() {
    var base = V.presetStrategies("safe")
    var raw = options.strategies
    if (raw && typeof raw === "object") {
      Object.keys(raw).forEach(function (id) {
        if (Object.prototype.hasOwnProperty.call(base, id)) base[id] = raw[id] === true
      })
    }
    return base
  }

  function configOf(id) { return options[id] || {} }

  function configMap() {
    var out = {}
    V.engines().forEach(function (e) {
      if (options[e.id]) out[e.id] = options[e.id]
    })
    return out
  }
  function statsFor(id) {
    var s = options.stats || {}
    return s.byStrategy && s.byStrategy[id] ? s.byStrategy[id] : null
  }

  // ═══ 清空：两条命令，各自独立 ═══
  // 页面沙箱删不了文件（connect-src 'none'、没有 fs），只能把命令写进 options，
  // 下一次本地请求时由 hooks host 执行。两段式确认：三秒内再点一次才下单。
  var armed = {}
  var CLEAR_ITEMS = [
    { id: "clearCaptures", key: "captureCommand", textKey: "clearCaptures", fallback: "清空会话" },
    { id: "clearTelemetry", key: "telemetryCommand", textKey: "clearTelemetry", fallback: "清空日志" },
  ]

  function clearNoticeText(kind) {
    if (kind === "queued-both") return T.clearQueuedBoth || "已提交清空会话与清空日志：下次通过 Magpie 发送本地消息或请求时自动执行（约 5 秒内刷新页面）。"
    if (kind === "queued-capture") return T.clearQueuedCaptures || "已提交清空会话：下次通过 Magpie 发送本地消息或请求时自动执行（约 5 秒内刷新列表）。"
    if (kind === "queued-telemetry") return T.clearQueuedTelemetry || "已提交清空日志：下次通过 Magpie 发送本地消息或请求时自动执行（约 5 秒内重置计数）。"
    if (kind === "done-capture") return T.clearDoneCaptures || "历史会话已清空（若开启了对话快照，新请求会继续显示在这里）。"
    if (kind === "done-telemetry") return T.clearDoneTelemetry || "请求日志已清空，累计计数已重置。"
    if (kind === "err") return T.failedWrite || "保存失败"
    return ""
  }

  function paintClearControls() {
    CLEAR_ITEMS.forEach(function (item) {
      var btn = $(item.id)
      if (!btn) return
      if (clearPending[item.key]) {
        btn.disabled = true
        btn.classList.remove("armed")
        btn.classList.add("pending")
        btn.textContent = T.clearPending || "待下个请求执行"
      } else if (armed[btn.id]) {
        btn.disabled = false
        btn.classList.remove("pending")
        btn.classList.add("armed")
        btn.textContent = T.clearConfirm || "再点一次确认"
      } else {
        btn.disabled = false
        btn.classList.remove("armed")
        btn.classList.remove("pending")
        btn.textContent = T[item.textKey] || item.fallback
      }
    })
    var notice = $("clearNotice")
    if (notice) {
      var msg = clearNoticeText(clearNotice.kind)
      notice.textContent = msg
      notice.className = "clear-notice" + (clearNotice.tone ? " " + clearNotice.tone : "")
      notice.hidden = !msg
    }
  }

  function armConfirm(btn, key, run) {
    if (!btn || clearPending[key]) return
    if (armed[btn.id]) {
      clearTimeout(armed[btn.id])
      delete armed[btn.id]
      btn.classList.remove("armed")
      run()
      return
    }
    armed[btn.id] = setTimeout(function () {
      delete armed[btn.id]
      paintClearControls()
    }, 3000)
    paintClearControls()
  }

  function sendClearCommand(key, btnId, id) {
    var btn = $(btnId)
    if (btn) btn.disabled = true
    return magpie.options
      .get()
      .then(function (fresh) {
        // 与 installCcr 同一原则：以最新 options 为底只叠一个键，不整包盖。
        var next = Object.assign({}, fresh && typeof fresh === "object" ? fresh : {})
        next[key] = { id: id, action: "clear" }
        return magpie.options.set(next)
      })
      .then(function () {
        clearPending[key] = { id: id, capSig: capturesSignature(), statsSig: statsSignature() }
        clearNotice = {
          kind: (clearPending.captureCommand && clearPending.telemetryCommand)
            ? "queued-both"
            : (key === "captureCommand" ? "queued-capture" : "queued-telemetry"),
          tone: "",
        }
        paintClearControls()
        setMessage(T.clearSent || "已提交，下一次本地请求时执行")
      })
      .catch(function () {
        clearPending[key] = null
        clearNotice = { kind: "err", tone: "err" }
        paintClearControls()
        setMessage(T.failedWrite, "err")
      })
  }

  function wireClearButtons() {
    var capBtn = $("clearCaptures")
    if (capBtn)
      capBtn.addEventListener("click", function () {
        armConfirm(capBtn, "captureCommand", function () {
          sendClearCommand("captureCommand", "clearCaptures", "capture-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8))
        })
      })
    var logBtn = $("clearTelemetry")
    if (logBtn)
      logBtn.addEventListener("click", function () {
        armConfirm(logBtn, "telemetryCommand", function () {
          sendClearCommand("telemetryCommand", "clearTelemetry", "telemetry-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8))
        })
      })
  }

  // ═══ 初始化 ═══

  function init() {
    bindViewButtons();

    var saveBtn = $("saveOptions")
    if (saveBtn) saveBtn.addEventListener("click", flushNow)
    var ccrBtn = $("installCcr")
    if (ccrBtn) ccrBtn.addEventListener("click", installCcr)
    wireClearButtons()
    // 防抖内的改动在面板被关掉/切走时会整个丢掉——离开前补一次立即写。
    window.addEventListener("pagehide", flushNow)
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") flushNow()
    })

    // 高级设置绑定
    var budget = $("budget")
    var lastTurns = $("lastTurns")
    var preserveSystem = $("preserveSystem")

    if (budget) {
      budget.addEventListener("change", function () {
        save({ budgetMs: parseInt(budget.value, 10) || 600 })
      })
    }

    if (lastTurns) {
      lastTurns.addEventListener("change", function () {
        var p = Object.assign({}, options.preserve)
        var n = parseInt(lastTurns.value, 10)
        p.lastTurns = Number.isFinite(n) ? Math.max(0, Math.min(50, n)) : 0
        save({ preserve: p })
      })
    }

    if (preserveSystem) {
      preserveSystem.addEventListener("click", function () {
        var p = Object.assign({}, options.preserve)
        p.system = preserveSystem.getAttribute("aria-checked") !== "true"
        save({ preserve: p })
      })
    }

    var captureFull = $("captureFull")
    if (captureFull) {
      captureFull.addEventListener("click", function () {
        save({ capture: captureFull.getAttribute("aria-checked") !== "true" })
      })
    }

    // 加载选项
    magpie.options.get().then(function (fresh) {
      if (fresh) options = fresh
      lastOptions = JSON.stringify(withoutStats(options))
      paintSaveBtn()
      safePaint()
      loadPublished()

      // 初始化审计模块
      if (globalThis.CompressAudit) {
        globalThis.CompressAudit.init({
          lang: lang,
          getOptions: function () { return options },
          saveOptions: function (next) { options = next; save(next) },
        })
      }
    })

    // 轮询更新
    setInterval(function () {
      // 数字和列表都在页面同目录的脚本里，不在 options 里：两边都取一次，谁变了就重绘。
      loadPublished()
      magpie.options.get().then(function (fresh) {
        if (!fresh) return
        var s = JSON.stringify(fresh.stats || {})
        // 有未保存的改动时只更新数字：不能用 fresh 整份替换 options，
        // 会把用户在防抖窗口里的编辑冲掉。
        if (pendingPatch) {
          if (s !== lastStats) {
            lastStats = s
            options.stats = fresh.stats
            paintMeter()
            paintRows()
            paintSessions()
          }
          return
        }
        var o = JSON.stringify(withoutStats(fresh))
        if (s !== lastStats || o !== lastOptions) {
          lastStats = s
          lastOptions = o
          options = fresh
          safePaint()
        }
      })
    }, 5000)
  }

  // 启动
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init)
  } else {
    init()
  }
})()
