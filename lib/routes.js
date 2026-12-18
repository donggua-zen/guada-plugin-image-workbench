"use strict";

const { readRawBody, saveUpload, getUpload } = require("./uploads");

function sseWrite(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

/**
 * 注册插件自定义 HTTP 路由。
 *
 * - media/:id        图库图片（鉴权 Cookie，同源 <img> 可直接加载）
 * - upload/:id       上传的参考图预览
 * - events/:jobId    任务进度 SSE
 * - upload           原始字节上传（10MB 上限）
 */
function registerRoutes(routes, plugin) {
  routes.registerRoute({
    method: "GET",
    path: "media/:id",
    handler: async (req, res, ctx) => {
      try {
        await plugin.ensureReady();
        const filePath = plugin.store.getImagePath(ctx.params.id);
        if (!filePath) return res.status(404).json({ error: "图片不存在" });
        const meta = plugin.store.get(ctx.params.id);
        res.setHeader("Content-Type", meta.mediaType || "application/octet-stream");
        res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.sendFile(filePath, { dotfiles: "allow" }, (error) => {
          if (error && !res.headersSent) {
            res.status(404).json({ error: "图片读取失败" });
          }
        });
      } catch (error) {
        if (!res.headersSent) res.status(400).json({ error: error.message });
      }
    },
  });

  routes.registerRoute({
    method: "GET",
    path: "upload/:id",
    handler: async (req, res, ctx) => {
      try {
        await plugin.ensureReady();
        const { meta, filePath } = await getUpload(plugin.workDir, ctx.params.id);
        res.setHeader("Content-Type", meta.mediaType || "application/octet-stream");
        res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.sendFile(filePath, { dotfiles: "allow" }, (error) => {
          if (error && !res.headersSent) {
            res.status(404).json({ error: "参考图读取失败" });
          }
        });
      } catch (error) {
        if (!res.headersSent) res.status(404).json({ error: error.message });
      }
    },
  });

  routes.registerRoute({
    method: "POST",
    path: "upload",
    handler: async (req, res) => {
      try {
        await plugin.ensureReady();
        const buffer = await readRawBody(req);
        const meta = await saveUpload(plugin.workDir, buffer, req.headers["x-file-name"]);
        return res.json({
          id: meta.id,
          mediaType: meta.mediaType,
          bytes: meta.bytes,
          width: meta.width,
          height: meta.height,
          urlPath: `upload/${meta.id}`,
        });
      } catch (error) {
        const status = Number(error.statusCode) || 400;
        if (!res.headersSent) res.status(status).json({ error: error.message });
      }
    },
  });

  // 模板市场缩略图：本地缓存优先，缺失时按清单里的 image 地址下载并缓存
  routes.registerRoute({
    method: "GET",
    path: "template-media/:id",
    handler: async (req, res, ctx) => {
      try {
        const file = await plugin.resolveTemplateImageFile(ctx.params.id);
        res.setHeader("Content-Type", file.mime || "application/octet-stream");
        res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.sendFile(file.filePath, { dotfiles: "allow" }, (error) => {
          if (error && !res.headersSent) {
            res.status(404).json({ error: "模板图片读取失败" });
          }
        });
      } catch (error) {
        const status = Number(error.statusCode) || (error && error.name === "TemplateError" ? 404 : 404);
        if (!res.headersSent) res.status(status).json({ error: error.message || "模板图片不可用" });
      }
    },
  });

  routes.registerRoute({
    method: "GET",
    path: "agent/events/:turnId",
    handler: async (req, res, ctx) => {
      await plugin.ensureReady();
      const turn = plugin.agentRunner?.getTurn?.(ctx.params.turnId);
      if (!turn) return res.status(404).json({ error: "Agent 回合不存在" });

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          res.end();
        } catch {
          /* ignore */
        }
      };
      const send = (payload) => {
        if (closed) return;
        try {
          sseWrite(res, payload);
        } catch {
          /* 客户端已断开 */
        }
      };
      const unsubscribe = plugin.agentRunner.subscribe(
        ctx.params.turnId,
        (event) => {
          send(event);
          if (event.type === "done" || event.type === "error") {
            setTimeout(close, 50);
          }
        },
      );
      if (!unsubscribe) return close();
      if (
        ["completed", "failed", "cancelled", "interrupted"].includes(
          turn.status,
        )
      ) {
        setTimeout(close, 50);
      }

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          res.write(": ping\n\n");
        } catch {
          /* ignore */
        }
      }, 15000);
      heartbeat.unref?.();

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
      };
      req.on("close", cleanup);
      res.on("close", cleanup);
    },
  });

  routes.registerRoute({
    method: "GET",
    path: "round-events",
    handler: async (req, res) => {
      await plugin.ensureReady();

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      let closed = false;
      const send = (payload) => {
        if (closed) return;
        try {
          sseWrite(res, payload);
        } catch {
          /* 客户端已断开 */
        }
      };

      const unsubscribe = plugin.rounds.subscribeAll((round) => {
        send({ type: "round", round: plugin.publicRound(round) });
      });
      const recent = plugin.rounds.list({ limit: 20 });
      send({
        type: "snapshot",
        rounds: recent.rounds.map((round) => plugin.publicRound(round)),
      });

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          res.write(": ping\n\n");
        } catch {
          /* ignore */
        }
      }, 15000);
      heartbeat.unref?.();

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
      };
      req.on("close", cleanup);
      res.on("close", cleanup);
    },
  });

  routes.registerRoute({
    method: "GET",
    path: "events/:jobId",
    handler: async (req, res, ctx) => {
      await plugin.ensureReady();
      const job = plugin.jobs.get(ctx.params.jobId);
      if (!job) return res.status(404).json({ error: "任务不存在" });

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();

      let closed = false;
      const send = (snapshot) => {
        if (closed) return;
        try {
          sseWrite(res, snapshot);
        } catch {
          /* 客户端已断开 */
        }
      };
      const unsubscribe = plugin.jobs.subscribe(ctx.params.jobId, (snapshot) => {
        send(snapshot);
        if (["completed", "failed", "cancelled", "interrupted"].includes(snapshot.status)) {
          setTimeout(() => {
            if (!closed) {
              try {
                res.end();
              } catch {
                /* ignore */
              }
            }
          }, 50);
        }
      });

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          res.write(": ping\n\n");
        } catch {
          /* ignore */
        }
      }, 15000);
      heartbeat.unref?.();

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
      };
      req.on("close", cleanup);
      res.on("close", cleanup);
    },
  });
}

module.exports = { registerRoutes };
