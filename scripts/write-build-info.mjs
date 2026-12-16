import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 构建元信息：
 * - buildId 给开发模式做前端模块 rev（每次构建变化，日期格式）；
 * - hash 只存作后续完整性校验，不参与 rev 判断；
 * - version 与 package.json / manifest.version 对齐。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, "..", "frontend");
const distDir = path.join(frontendDir, "dist");
const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, "package.json"), "utf8"));

const assets = ["ImageWorkbench.js", "ImageWorkbench.css"]
  .map((name) => path.join(distDir, name))
  .filter((file) => fs.existsSync(file));

if (!assets.length) throw new Error("no built frontend assets found");

const hash = crypto.createHash("sha256");
for (const file of assets.sort()) {
  hash.update(path.basename(file));
  hash.update(fs.readFileSync(file));
}
const digest = hash.digest("hex");

const now = new Date();
const pad = (value, length = 2) => String(value).padStart(length, "0");
const buildId =
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
  `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}` +
  `-${pad(now.getMilliseconds(), 3)}`;

const info = {
  version: String(pkg.version || "0.0.0"),
  buildId,
  builtAt: now.toISOString(),
  hash: digest.slice(0, 16),
  assets: assets.map((file) => ({
    name: path.basename(file),
    bytes: fs.statSync(file).size,
  })),
};

const target = path.join(distDir, "build.json");
fs.writeFileSync(target, `${JSON.stringify(info, null, 2)}\n`, "utf8");
console.log(`[image-workbench] build info: ${info.buildId} (${info.hash})`);
