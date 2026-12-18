import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * 把预览 CSS 的选择器全部收进 .iw-root。
 *
 * 插件 CSS 由宿主以 <link> 全局注入；如果不做作用域化，body/:root/button
 * 等规则会污染整个宿主。这里用 PostCSS 规则访问器做一次前缀化，
 * 并把 :root / html / body 映射到根节点本身。
 */
const scopePlugin = {
  postcssPlugin: "guada-image-workbench-scope",
  Rule(rule: any) {
    const parent = rule.parent;
    if (parent?.type === "atrule" && /keyframes/i.test(String(parent.name || ""))) return;
    if (!Array.isArray(rule.selectors)) return;
    rule.selectors = rule.selectors.map((selector: string) => {
      const value = selector.trim();
      if (!value) return value;
      if (value === ":root" || value === "html" || value === "body") return ".iw-root";
      if (value.startsWith("html.dark")) return value;
      if (value.startsWith("body.")) return `.iw-root${value.slice(4)}`;
      if (value.startsWith("html.")) return `.iw-root${value.slice(4)}`;
      if (value.startsWith(".iw-root")) return value;
      // 模板市场弹窗用 Teleport 到 body，不在 .iw-root 里；tpl- 前缀的类保持全局选择器
      if (value.startsWith(".tpl-")) return value;
      return `.iw-root ${value}`;
    });
  },
};

export default defineConfig({
  root: here,
  plugins: [vue()],
  css: {
    postcss: {
      plugins: [scopePlugin],
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    lib: {
      entry: path.join(here, "src/index.ts"),
      formats: ["cjs"],
      fileName: () => "ImageWorkbench.cjs.js",
      cssFileName: "ImageWorkbench",
    },
    rollupOptions: {
      external: ["vue"],
      output: { inlineDynamicImports: true },
    },
  },
});
