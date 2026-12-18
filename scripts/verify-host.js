"use strict";

/**
 * 宿主真实契约验收：
 * 1) manifest 能被 validateManifest 接受
 * 2) configSchema 能被 normalizeConfigSchema 解析
 * 3) main slot / RPC / HTTP 路由注册进真实 PluginRegistry
 * 4) 不注册 image_generate，避免与 image-gen 冲突
 */

const path = require("path");
const Module = require("module");
const fs = require("fs");
const os = require("os");

const BACKEND = "D:/AI/ai_chat/backend-ts";
const PLUGIN = path.resolve(__dirname, "..");

require(path.join(BACKEND, "node_modules/reflect-metadata"));

const { ExternalPluginLoader } = require(
  path.join(BACKEND, "dist/modules/plugins/external/external-plugin-loader"),
);
const { normalizeConfigSchema } = require(
  path.join(BACKEND, "dist/modules/plugins/config-schema.util"),
);
const { PluginRegistry } = require(
  path.join(BACKEND, "dist/modules/plugins/registry/plugin-registry"),
);
const { PluginHttpRegistry } = require(
  path.join(BACKEND, "dist/modules/plugins/http/plugin-http.registry"),
);
const { PluginContextImpl } = require(
  path.join(BACKEND, "dist/modules/plugins/runtime/plugin-context"),
);
const { EffectScope } = require(
  path.join(BACKEND, "dist/modules/plugins/runtime/effect-scope"),
);
const { ServiceRegistry } = require(
  path.join(BACKEND, "dist/modules/plugins/runtime/service-registry"),
);
const { LlmService } = require(
  path.join(BACKEND, "dist/modules/plugins/llm/llm-service"),
);
const { ProviderHttpService } = require(
  path.join(BACKEND, "dist/modules/plugins/runtime/provider-http.service"),
);

(async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, "manifest.json"), "utf8"));

  try {
    ExternalPluginLoader.prototype.validateManifest.call({}, manifest);
    console.log("[manifest] OK", manifest.id, "apiVersion", manifest.apiVersion);
  } catch (error) {
    console.error("[manifest] FAILED:", error.message);
    process.exit(1);
  }

  const schema = normalizeConfigSchema(manifest.configSchema);
  console.log("[config] 字段数:", schema.fields.length);
  for (const field of schema.fields) {
    const opt = field.options ? ` options=${field.options.length}` : "";
    console.log(`   - ${field.key}: ${field.type}${opt} default=${JSON.stringify(field.default)}`);
  }

  const fallback = [
    ...(process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean),
    path.resolve(BACKEND, "node_modules"),
  ];
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    try {
      return original.call(this, request, parent, isMain, options);
    } catch {
      return original.call(
        this,
        request,
        { ...parent, paths: [...(parent?.paths || []), ...fallback] },
        isMain,
        options,
      );
    }
  };

  let PluginClass;
  try {
    PluginClass = require(path.join(PLUGIN, "index.js"));
  } finally {
    Module._resolveFilename = original;
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "iw-verify-"));
  const httpRegistry = new PluginHttpRegistry();
  const instance = new PluginClass();

  // v6：apply(ctx)。使用真实 PluginContextImpl 的原生注册服务；
  // 不再依赖 v5 PluginApiImpl。
  PluginRegistry.registerManifest(manifest);
  const services = new ServiceRegistry();
  const effects = new EffectScope();
  const ctx = new PluginContextImpl({
    pluginId: manifest.id,
    pluginName: manifest.name,
    manifest,
    pluginDir: PLUGIN,
    dataDir,
    services,
    effects,
    httpRegistry,
    llm: new LlmService(),
    providerHttp: new ProviderHttpService(),
  });
  await instance.apply(ctx);

  const slots = PluginRegistry.getSlots(manifest.id);
  const rpcMethods = PluginRegistry.getRpcMethods(manifest.id);
  const routes = httpRegistry.listRoutes(manifest.id);
  const tools = PluginRegistry.getTools(manifest.id);

  console.log("\n[register] slots:", slots.map((s) => `${s.name}/${s.component}`).join(","));
  console.log("[register] rpc:", rpcMethods.join(","));
  console.log("[register] routes:", routes.map((r) => `${r.method} ${r.path}`).join(","));
  console.log("[register] tools:", tools.map((t) => t.name).join(",") || "(none)");

  const failures = [];
  if (!slots.some((s) => s.name === "main" && s.component === "ImageWorkbench")) {
    failures.push("main/ImageWorkbench slot 未注册");
  }
  for (const method of [
    "bootstrap",
    "list_gallery",
    "start_generation",
    "get_job",
    "cancel_job",
    "list_models",
    "list_prompt_models",
    "enhance_prompt",
    "test_connection",
    "get_agent_thread",
    "start_agent_turn",
    "cancel_agent_turn",
    "clear_agent_thread",
    "list_templates",
  ]) {
    if (!rpcMethods.includes(method)) failures.push(`RPC ${method} 未注册`);
  }
  for (const route of ["media/:id", "upload", "events/:jobId", "agent/events/:turnId"]) {
    if (!routes.some((r) => r.path === route)) failures.push(`route ${route} 未注册`);
  }
  if (tools.length) failures.push(`不应注册聊天工具，实际: ${tools.map((t) => t.name).join(",")}`);

  PluginRegistry.clearPlugin(manifest.id);
  fs.rmSync(dataDir, { recursive: true, force: true });

  if (failures.length) {
    console.error("\nFAILED:\n- " + failures.join("\n- "));
    process.exit(1);
  }
  console.log("\nOK");
})().catch((error) => {
  console.error("验收失败:", error);
  process.exit(1);
});
