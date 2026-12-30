"use strict";

/**
 * 会话生图的参考图路径解析。
 *
 * 模型传的是**路径**（与内置 image_view 的习惯一致），插件负责：
 *   1) 把路径解析成物理文件；
 *   2) 白名单校验——只允许落在「当前会话目录」或「会话工作区」之内；
 *   3) 读字节交给 saveUpload 入库，拿到 uploadId 后走既有图生图链路。
 *
 * 宿主没有把消息附件传给插件工具，因此会话里粘贴的图片无法直接取用；
 * 这里补的是「按路径引用文件」这条路。
 */

const fs = require("node:fs");
const path = require("node:path");

/** 单张参考图上限：上游要 base64 内联，太大既慢又可能被拒。 */
const MAX_REF_BYTES = 10 * 1024 * 1024;

/** 会话数据根目录，与宿主 session-path.util 的环境变量优先级保持一致。 */
function resolveSessionsRoot() {
  const explicit = process.env.SESSION_DATA_DIR;
  const userData = process.env.USERDATA_DIR;
  const uploadRoot = process.env.UPLOAD_ROOT_DIR;

  if (explicit) return path.join(explicit, "sessions");
  if (userData) return path.join(userData, "sessions");
  if (uploadRoot) return path.join(path.dirname(uploadRoot), "sessions");

  const home = process.env.USERPROFILE || process.env.HOME || "";
  const devHome = path.join(home, ".guada-dev");
  if (home && fs.existsSync(devHome)) return path.join(devHome, "sessions");
  return path.join(home, ".guada", "sessions");
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * 把模型给的路径解析成物理文件，并确保落在允许的根目录内。
 *
 * 支持写法：
 *   - 绝对路径（会话目录 / 工作区内）
 *   - `sessions/<sessionId>/images/...` 自包含引用
 *   - 相对路径（相对会话工作区）
 */
function resolveReferenceImagePath(input, ctx = {}) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("参考图路径为空");

  const workspacePath = ctx.workspacePath ? path.resolve(ctx.workspacePath) : null;
  const sessionsRoot = path.resolve(resolveSessionsRoot());
  const sessionDir = ctx.sessionId ? path.join(sessionsRoot, String(ctx.sessionId)) : null;

  const allowedRoots = [];
  if (sessionDir) allowedRoots.push(path.resolve(sessionDir));
  if (workspacePath) allowedRoots.push(workspacePath);
  if (!allowedRoots.length) {
    throw new Error("无法确定可读范围（缺少会话目录与会话工作区）");
  }

  let candidate;
  if (raw.startsWith("sessions/") || raw.startsWith("sessions\\")) {
    const rel = raw.replace(/\\/g, "/").replace(/^sessions\//, "");
    if (!rel) throw new Error("参考图路径为空");
    candidate = path.join(sessionsRoot, rel);
  } else if (path.isAbsolute(raw)) {
    candidate = path.resolve(raw);
  } else if (workspacePath) {
    candidate = path.join(workspacePath, raw.replace(/\\/g, "/"));
  } else {
    throw new Error("相对路径需要会话工作区，当前不可用");
  }

  const target = path.resolve(candidate);
  const allowed = allowedRoots.some((root) => isInside(root, target) || target === root);
  if (!allowed) {
    throw new Error("参考图路径超出可读范围（仅限当前会话目录与会话工作区）");
  }
  return target;
}

/** 读取参考图字节；图片格式与体积上限由后续 saveUpload 再校验一次。 */
async function readReferenceImage(input, ctx = {}) {
  const filePath = resolveReferenceImagePath(input, ctx);
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    throw new Error(`参考图不存在：${input}`);
  }
  if (!stat.isFile()) throw new Error("参考图路径不是文件");
  if (stat.size <= 0) throw new Error("参考图为空");
  if (stat.size > MAX_REF_BYTES) {
    throw new Error(`参考图过大，上限 ${Math.round(MAX_REF_BYTES / 1024 / 1024)}MB`);
  }
  const buffer = await fs.promises.readFile(filePath);
  return { buffer, name: path.basename(filePath) };
}

module.exports = {
  MAX_REF_BYTES,
  readReferenceImage,
  resolveReferenceImagePath,
};
