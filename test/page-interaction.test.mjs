import { readFileSync } from "node:fs"
import vm from "node:vm"
import { check } from "./helpers.mjs"

const page = new URL("../page/", import.meta.url)
export const name = "page-interaction"

function element(tagName) {
  return {
    tagName, children: [], dataset: {}, attrs: {}, listeners: {},
    append(...children) { this.children.push(...children) },
    replaceChildren(...children) { this.children = children },
    setAttribute(key, value) { this.attrs[key] = value },
    getAttribute(key) { return this.attrs[key] },
    addEventListener(type, listener) { this.listeners[type] = listener },
  }
}

export function run() {
  for (const file of ["shared.js"]) {
    const source = readFileSync(new URL(file, page), "utf8")
    // Exercise the private function without adding a production export for tests.
    const start = source.indexOf("  function diffStats(")
    const end = source.indexOf("  function renderLines(", start)
    const windowSize = Number(source.match(/var DIFF_WINDOW = (\d+)/)[1])
    for (const lang of ["zh", "en"]) {
      const diff = vm.runInNewContext("(" + source.slice(start, end).trim() + ")", {
        DIFF_WINDOW: windowSize,
        pick: (zh, en) => lang === "zh" ? zh : en,
      })
      const reportStart = source.indexOf("  function renderStrategyReport(")
      const renderReport = vm.runInNewContext("(" + source.slice(reportStart, start).trim() + ")", {
        pick: (zh, en) => lang === "zh" ? zh : en,
        U: { el(tag, cls, text) { return { tag, cls, text: text || "", children: [], append(...items) { this.children.push(...items) } } } },
      })
      const imageReport = renderReport({ estimatedBeforeTokens: 4000, estimatedAfterTokens: null, tokenEstimation: "unavailable_for_images", strategies: [] })
      check(`${file}/${lang}: image totals render without a byte-based token estimate`, imageReport.children[0].children[1].text === (lang === "zh" ? "图像 token 另计" : "Image tokens estimated separately"))
      const identical = lang === "zh" ? "逐行一致" : "identical line by line"
      for (const [before, after] of [["A\nA\nB", "A\nB"], ["A\nB", "B\nA"], ["A\nB", "A\nA\nB"]]) {
        const result = diff(before, after)
        check(`${file}/${lang}: changed sequence is not identical (${JSON.stringify(before)})`, !result.note.includes(identical), result.note)
      }
      check(`${file}/${lang}: equal text remains identical`, diff("A\nB", "A\nB").note.includes(identical))
      const prefix = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n")
      const changed = diff(prefix + "\nA\nA\nB", prefix + "\nA\nB")
      check(`${file}/${lang}: repeated-line change beyond line 40 stays in the window`, changed.start > 0 && changed.start <= 61 && changed.end > 61)
      const added = diff("A\nB", "A\nC")
      check(`${file}/${lang}: new and removed lines are still counted`, added.added === 1 && added.removed === 1 && added.prefix === 1)
    }
  }

  const sandbox = { document: { createElement: element } }
  vm.runInNewContext(readFileSync(new URL("ui.js", page), "utf8"), sandbox)
  const host = element("div")
  let toggles = 0
  let switches = 0
  sandbox.CompressUI.rows(host, [{ id: "lite", on: false, label: "Lite", why: "Cleanup", badge: "Lossless", description: "Cleanup" }], {
    open: {}, config: {}, T: {},
    onToggle() { toggles++ },
    onSwitch(id, next) { if (id === "lite" && next === true) switches++ },
    onField() {},
  })
  const row = host.children[0]
  const button = row.children[2].children[0]
  for (const key of [" ", "Enter"]) {
    let prevented = false
    const before = toggles
    row.listeners.keydown({ key, target: button, preventDefault() { prevented = true } })
    check(`switch ${JSON.stringify(key)}: native activation is not cancelled`, !prevented && toggles === before)
    const beforeSwitch = switches
    button.listeners.click({ stopPropagation() {} })
    check(`switch ${JSON.stringify(key)}: activation changes the strategy`, switches === beforeSwitch + 1)
    const beforeRow = toggles
    prevented = false
    row.listeners.keydown({ key, target: row, preventDefault() { prevented = true } })
    check(`row ${JSON.stringify(key)}: keyboard still expands details`, prevented && toggles === beforeRow + 1)
  }

  // Grouped custom view emits .group-head headers while preserving pipeline order numbers.
  const groupedHost = element("div")
  const sampleCards = [
    { id: "lite", on: true, label: "Lite", why: "Cleanup", badge: "Lossless", description: "Cleanup", group: "lossless" },
    { id: "rtk", on: false, label: "RTK", why: "Tools", badge: "Lossless", description: "Tools", group: "tools" },
    { id: "caveman", on: false, label: "Caveman", why: "Prose", badge: "Lossy", description: "Prose", group: "lossy" },
  ]
  sandbox.CompressUI.rows(groupedHost, sampleCards, {
    open: {}, config: {}, grouped: true,
    T: { groups: { lossless: "无损常开", tools: "工具输出", lossy: "有损" }, groupHints: { lossless: "安全" } },
    onToggle() {}, onSwitch() {}, onField() {},
  })
  const heads = groupedHost.children.filter(c => c.className === "group-head")
  const rowsList = groupedHost.children.filter(c => String(c.className).startsWith("row "))
  check("grouped rows: renders section headers per non-empty group", heads.length === 3 && rowsList.length === 3)
  check("grouped rows: preserves pipeline ordinal numbers", rowsList.map(r => r.children[0].textContent).join(",") === "01,02,03")

  for (const [htmlFile, entry] of [["index.html", "app.js"], ["settings.html", "panel.js"], ["usage.html", "panel.js"]]) {
    const html = readFileSync(new URL(htmlFile, page), "utf8")
    const sharedPos = html.indexOf('<script src="shared.js"></script>')
    const entryPos = html.indexOf(`<script src="${entry}"`)
    check(`${htmlFile}: loads shared.js before ${entry}`, sharedPos >= 0 && entryPos > sharedPos)
  }
  for (const entry of ["app.js", "panel.js"]) {
    const src = readFileSync(new URL(entry, page), "utf8")
    check(`${entry}: delegates to CompressPage.mount`, src.includes("CompressPage.mount"))
  }
}
