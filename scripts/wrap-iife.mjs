import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Vite 以 CJS 产出、Vue external，本脚本再包成宿主要求的经典 IIFE。
 *
 * 为什么不用 Vite 的 iife 格式：external 依赖在 IIFE 下需要全局变量映射，
 * 不同 Rollup 版本对 "window.__GuaDaShared__.vue" 这种点路径的处理不一致。
 * 这里显式提供一个 require('vue')，保证插件组件使用宿主同一个 Vue runtime。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, "..", "frontend", "dist");
const cjsFile = path.join(dist, "ImageWorkbench.cjs.js");
const outFile = path.join(dist, "ImageWorkbench.js");

if (!fs.existsSync(cjsFile)) {
  throw new Error(`missing build output: ${cjsFile}`);
}

const code = fs.readFileSync(cjsFile, "utf8");
const wrapped = `/* image-workbench — generated bundle, do not edit by hand */
(function () {
  "use strict";
  var module = { exports: {} };
  var exports = module.exports;
  var require = function (id) {
    if (id === "vue") return window.__GuaDaShared__.vue;
    throw new Error("image-workbench: unexpected external module: " + id);
  };
${code}
  var Component = module.exports && (module.exports.default || module.exports);
  if (!Component) throw new Error("image-workbench: component export missing");
  window.__GuaDaModuleLoader__.register("image-workbench:ImageWorkbench", {
    default: Component,
  });
})();
`;

fs.writeFileSync(outFile, wrapped, "utf8");
fs.rmSync(cjsFile, { force: true });
fs.rmSync(`${cjsFile}.map`, { force: true });
console.log(`[image-workbench] wrote ${outFile}`);
