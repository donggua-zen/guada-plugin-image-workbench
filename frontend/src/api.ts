import type {
  AgentStartResult,
  AgentThread,
  BootstrapPayload,
  GalleryItem,
  GalleryPage,
  GenerationRound,
  ImageModelTarget,
  JobSnapshot,
  PluginHost,
  Preferences,
  PromptModelOption,
  ProviderOption,
  RoundPage,
  SaveSettingsPayload,
  SettingsConfig,
  TemplateIndex,
  UploadResult,
} from "./types";

declare global {
  interface Window {
    __GuaDaShared__?: {
      pluginApi?: {
        call: (pluginId: string, method: string, args?: unknown) => Promise<unknown>;
        baseURL?: string;
      };
    };
    __GuaDaModuleLoader__?: {
      register: (id: string, exports: { default: unknown }) => void;
    };
  }
}

export function createApi(pluginId: string, host?: PluginHost | null) {
  const id = pluginId || "image-workbench";

  async function call<T = unknown>(method: string, args?: unknown): Promise<T> {
    if (host?.call) return host.call<T>(id, method, args);
    const shared = window.__GuaDaShared__;
    if (!shared?.pluginApi?.call) {
      throw new Error("插件宿主 API 不可用");
    }
    return shared.pluginApi.call(id, method, args) as Promise<T>;
  }

  function url(path: string): string {
    if (host?.url) return host.url(id, path);
    const base = String(window.__GuaDaShared__?.pluginApi?.baseURL || "/api/v1").replace(/\/$/, "");
    return `${base}/plugins/${id}/http/${String(path || "").replace(/^\/+/, "")}`;
  }

  async function upload(file: File): Promise<UploadResult> {
    const response = await fetch(url("upload"), {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-File-Name": encodeURIComponent(file.name || "reference"),
      },
      body: file,
    });
    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      throw new Error(data?.error || text || `上传失败（HTTP ${response.status}）`);
    }
    return data as UploadResult;
  }

  return {
    call,
    url,
    upload,
    bootstrap: () => call<BootstrapPayload>("bootstrap"),
    listGallery: (args: { offset?: number; limit?: number; query?: string }) =>
      call<GalleryPage>("list_gallery", args),
    deleteGalleryItem: (id: string) => call<{ success: boolean; id: string }>("delete_gallery_item", { id }),
    startGeneration: (args: Record<string, unknown>) =>
      call<{
        jobId: string;
        job: JobSnapshot | null;
        jobIds: string[];
        jobs: JobSnapshot[];
        roundId: string;
        round: GenerationRound;
      }>("start_generation", args),
    startInpaint: (args: {
      sourceImageId: string;
      maskDataUrl: string;
      prompt?: string;
      imageModelId?: string;
    }) =>
      call<{
        jobId: string;
        job: JobSnapshot | null;
        jobIds: string[];
        jobs: JobSnapshot[];
        roundId: string;
        round: GenerationRound;
      }>("start_inpaint", args),
    retryBatch: (roundId: string, batchIndex: number) =>
      call<{
        jobId: string;
        job: JobSnapshot | null;
        jobIds: string[];
        jobs: JobSnapshot[];
        roundId: string;
        round: GenerationRound;
      }>("retry_batch", { roundId, batchIndex }),
    listRounds: (args: { limit?: number } = {}) => call<RoundPage>("list_rounds", args),
    deleteRound: (id: string, deleteImages = false) =>
      call<{
        success: boolean;
        id: string;
        deleteImages: boolean;
        deletedImageIds: string[];
      }>("delete_round", { id, deleteImages }),
    roundEventsUrl: () => url("round-events"),
    getAgentThread: () => call<AgentThread>("get_agent_thread"),
    startAgentTurn: (args: Record<string, unknown>) =>
      call<AgentStartResult>("start_agent_turn", args),
    cancelAgentTurn: (turnId: string) =>
      call<AgentThread["activeTurn"]>("cancel_agent_turn", { turnId }),
    clearAgentThread: () => call<AgentThread>("clear_agent_thread"),
    agentEventsUrl: (turnId: string) => url(`agent/events/${encodeURIComponent(turnId)}`),
    getJob: (jobId: string) => call<JobSnapshot>("get_job", { jobId }),
    cancelJob: (jobId: string) => call<JobSnapshot>("cancel_job", { jobId }),
    cancelRound: (roundId: string) =>
      call<{ success: boolean; roundId: string; round: GenerationRound }>("cancel_job", {
        roundId,
      }),
    listModels: (target?: ImageModelTarget) =>
      call<{ models: string[]; error?: string | null; cached?: boolean }>("list_models", target),
    listPromptModels: () =>
      call<{ models: PromptModelOption[]; error?: string | null }>("list_prompt_models"),
    testConnection: (target?: ImageModelTarget) =>
      call<{ ok: boolean; latencyMs: number; modelCount: number; models: string[] }>(
        "test_connection",
        target,
      ),
    enhancePrompt: (prompt: string, modelId?: string, images: string[] = []) =>
      call<{ text: string; model?: string; modelId?: string }>("enhance_prompt", {
        prompt,
        modelId,
        images,
      }),
    getPreferences: () => call<Preferences>("get_preferences"),
    savePreferences: (values: Partial<Preferences>) =>
      call<Preferences>("save_preferences", values),
    getSettings: () =>
      call<{ settings: SettingsConfig; providers: ProviderOption[] }>("get_settings"),
    listTemplates: (args: { refresh?: boolean } = {}) =>
      call<TemplateIndex>("list_templates", args),
    templateImageUrl: (id: string) => url(`template-media/${encodeURIComponent(id)}`),
    saveSettings: (payload: SaveSettingsPayload) =>
      call<{
        config: BootstrapPayload["config"];
        settings: SettingsConfig;
        providers: ProviderOption[];
        preferences: Preferences;
      }>("save_settings", payload),
  };
}

export type WorkbenchApi = ReturnType<typeof createApi>;
