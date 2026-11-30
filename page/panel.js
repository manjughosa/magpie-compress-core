// 面板版入口（设置面板与用量面板）：共享控制器在 page/shared.js
;(function () {
  "use strict"
  if (globalThis.CompressPage && globalThis.CompressPage.mount) {
    var which = (document.body && document.body.dataset && document.body.dataset.panel) || "settings"
    globalThis.CompressPage.mount(which)
  }
})()
