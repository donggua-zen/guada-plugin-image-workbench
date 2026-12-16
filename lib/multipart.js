"use strict";

const crypto = require("crypto");

/**
 * 最小 multipart/form-data 编码器。
 *
 * 只为 /images/edits 服务：字段值都是字符串，文件是单个 Buffer。
 * 不依赖 FormData / undici，保持 Node 18+ 与宿主环境一致。
 */
function buildMultipart(fields = {}, files = []) {
  const boundary = `----GuaDaImageWorkbench${crypto.randomBytes(12).toString("hex")}`;
  const chunks = [];

  const pushText = (name, value) => {
    if (value === undefined || value === null || value === "") return;
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${escapeName(name)}"\r\n\r\n` +
          `${String(value)}\r\n`,
        "utf8",
      ),
    );
  };

  for (const [name, value] of Object.entries(fields)) {
    if (Array.isArray(value)) {
      for (const item of value) pushText(name, item);
    } else {
      pushText(name, value);
    }
  }

  for (const file of files) {
    if (!file || !file.buffer) continue;
    const filename = String(file.filename || "image.png").replace(/["\r\n]/g, "_");
    const contentType = String(file.contentType || "application/octet-stream");
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${escapeName(file.field || "image")}"; filename="${filename}"\r\n` +
          `Content-Type: ${contentType}\r\n\r\n`,
        "utf8",
      ),
    );
    chunks.push(Buffer.from(file.buffer));
    chunks.push(Buffer.from("\r\n", "utf8"));
  }

  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function escapeName(value) {
  return String(value || "").replace(/["\r\n]/g, "_");
}

module.exports = { buildMultipart };
