// 压缩整页入口：共享控制器在 page/shared.js
;(function () {
  "use strict"
  if (globalThis.CompressPage && globalThis.CompressPage.mount) {
    globalThis.CompressPage.mount("page")
  }
})()
