import aliyunMark from "./assets/brand/aliyun.svg?raw";
import openaiMark from "./assets/brand/openai.svg?raw";
import type { ImageProtocol } from "./types";

/**
 * 服务商预设。
 *
 * 插件只支持两种接口协议（OpenAI 兼容 / 阿里云百炼 DashScope），
 * 而绝大多数服务商的地址是固定的，因此把「协议 + 默认地址 + 品牌图标」
 * 打包成预设：AI 端无需了解模型，用户端少填两项。
 */
export type ProviderPresetId = "openai" | "aliyun" | "custom";

export interface ProviderPreset {
  id: ProviderPresetId;
  label: string;
  /** 卡片上的一行说明。 */
  hint: string;
  protocol: ImageProtocol;
  /** 选中预设时自动填入的地址；空串表示不预填，只给占位符。 */
  prefillBaseUrl: string;
  /** API 地址输入框的占位符。 */
  placeholder: string;
  /** 供应商名称的默认值；空串表示沿用「手动供应商 N」。 */
  defaultName: string;
  /** 品牌 SVG 源码，null 表示没有品牌图形（自定义供应商）。 */
  icon: string | null;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI 官方",
    hint: "官方地址，已预填",
    protocol: "openai-images",
    prefillBaseUrl: "https://api.openai.com/v1",
    placeholder: "https://api.openai.com/v1",
    defaultName: "OpenAI",
    icon: openaiMark,
  },
  {
    id: "aliyun",
    label: "阿里云百炼",
    hint: "DashScope 原生协议，官方地址已预填",
    protocol: "dashscope-images",
    prefillBaseUrl: "https://dashscope.aliyuncs.com",
    placeholder: "https://dashscope.aliyuncs.com",
    defaultName: "阿里云百炼",
    icon: aliyunMark,
  },
  {
    id: "custom",
    label: "自定义 OpenAI 兼容",
    hint: "填写任意兼容 /v1 的地址",
    protocol: "openai-images",
    prefillBaseUrl: "",
    placeholder: "https://api.example.com/v1",
    defaultName: "",
    icon: null,
  },
];

export const DEFAULT_PRESET_ID: ProviderPresetId = "openai";

export function presetById(id: ProviderPresetId): ProviderPreset {
  return PROVIDER_PRESETS.find((preset) => preset.id === id) || PROVIDER_PRESETS[0];
}

/** 按协议与地址反推该供应商属于哪个预设。 */
export function matchPresetId(input: {
  protocol?: string | null;
  baseUrl?: string | null;
}): ProviderPresetId {
  if (input.protocol === "dashscope-images") return "aliyun";
  const baseUrl = String(input.baseUrl || "").trim();
  if (!baseUrl) return "custom";
  return /(^|\.)api\.openai\.com/i.test(baseUrl) ? "openai" : "custom";
}

function hostLooksLike(label: string, keywords: string[]): boolean {
  const text = label.toLowerCase();
  return keywords.some((keyword) => text.includes(keyword));
}

/**
 * 供应商行左侧的图标。
 * host 供应商拿不到厂商字段时退回调用方自己的图标。
 */
export function brandIconFor(input: {
  kind?: string | null;
  protocol?: string | null;
  baseUrl?: string | null;
  label?: string | null;
}): { preset: ProviderPresetId; markup: string } | null {
  const label = String(input.label || "");
  if (input.kind === "host") {
    if (hostLooksLike(label, ["openai", "azure openai"])) {
      return { preset: "openai", markup: openaiMark };
    }
    if (hostLooksLike(label, ["aliyun", "alibaba", "dashscope", "百炼", "阿里"])) {
      return { preset: "aliyun", markup: aliyunMark };
    }
    return null;
  }
  const preset = matchPresetId(input);
  const markup = presetById(preset).icon;
  return markup ? { preset, markup } : null;
}
