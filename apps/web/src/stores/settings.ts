import axios from "axios";
import { isAuthDisabled } from "@/lib/session";
import { normalizeLocale } from "@toonflow/i18n";
import { computed, nextTick, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { invalidateNodeModels } from "@toonflow/nodes-scaffold/nodeAi";
import { canvasShortcutFields, defaultCanvasShortcuts, getShortcutBindings, isShortcutAllowed, normalizeShortcut, type CanvasShortcuts } from "@/lib/canvasShortcuts";
import "element-plus/es/components/message/style/css";

export const settings = ref<Record<string, unknown>>({});
// ACT: 页面在 loadSettings 完成后才挂载，加载标记仅保留在设置初始化与自动保存内部。
let settingsReady = false;
let settingsRevision: string | undefined;
let settingsBaseline = "";
function settingsWithoutSelection(value: Record<string, unknown>) {
  const { modelSelection, ...rest } = value;
  return JSON.stringify(rest);
}
let saveQueue = Promise.resolve();
let applyingSettings = false;

export const settingsStorage = {
  getItem(key: string) {
    const stores = settings.value.stores as Record<string, unknown> | undefined;
    if (stores && Object.hasOwn(stores, key)) return JSON.stringify(stores[key]);
    // 无租户归属的旧缓存仅供单机迁移，不能写入新登录账号的设置。
    if (!isAuthDisabled()) return null;
    // ACT: 只迁移当前来源可读取的旧缓存，保留原值；不同端口的 localStorage 不能互读。
    const value = localStorage.getItem(key);
    if (value !== null) settingsStorage.setItem(key, value);
    return value;
  },
  setItem(key: string, value: string) {
    settings.value.stores = { ...(settings.value.stores as Record<string, unknown> | undefined), [key]: JSON.parse(value) };
  },
};

export const defaultUiSettings = { theme: "light", language: "system", primaryColor: "#226b63", fontScale: 100, radius: 8, startupAnimation: true };
export const uiSettings = computed(() => {
  const raw = settings.value.ui;
  const ui = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    language: normalizeLocale(ui.language) ?? "system" as const,
    theme: ui.theme === "dark" || ui.theme === "system" ? ui.theme : "light",
    primaryColor: typeof ui.primaryColor === "string" && /^#[\da-f]{6}$/i.test(ui.primaryColor) ? ui.primaryColor : defaultUiSettings.primaryColor,
    fontScale: typeof ui.fontScale === "number" && Number.isFinite(ui.fontScale) ? Math.min(125, Math.max(85, ui.fontScale)) : defaultUiSettings.fontScale,
    radius: typeof ui.radius === "number" && Number.isFinite(ui.radius) ? Math.min(16, Math.max(0, ui.radius)) : defaultUiSettings.radius,
    startupAnimation: ui.startupAnimation !== false,
  };
});

export function updateUiSettings(patch: Partial<typeof defaultUiSettings>) {
  const current = settings.value.ui;
  settings.value = { ...settings.value, ui: { ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}), ...patch } };
}

export const generalSettings = computed(() => {
  const raw = settings.value.general;
  const general = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const shortcuts = general.canvasShortcuts && typeof general.canvasShortcuts === "object" && !Array.isArray(general.canvasShortcuts)
    ? general.canvasShortcuts as Record<string, unknown> : {};
  const savedBindings = new Map(canvasShortcutFields.flatMap(field => {
    const value = shortcuts[field.id];
    const binding = typeof value === "string" ? normalizeShortcut(value) : undefined;
    return binding !== undefined && isShortcutAllowed(field, binding) ? [[field.id, binding] as const] : [];
  }));
  return {
    canvasCompositingEnabled: general.canvasCompositingEnabled === true,
    canvasEdgeAnimationEnabled: general.canvasEdgeAnimationEnabled !== false,
    canvasEdgeColorMode: general.canvasEdgeColorMode === "none" || general.canvasEdgeColorMode === "custom" ? general.canvasEdgeColorMode : "theme",
    canvasEdgeColor: typeof general.canvasEdgeColor === "string" && /^#[\da-f]{6}$/i.test(general.canvasEdgeColor) ? general.canvasEdgeColor : defaultUiSettings.primaryColor,
    canvasShortcuts: Object.fromEntries(canvasShortcutFields.map(field => {
      if (savedBindings.has(field.id)) return [field.id, savedBindings.get(field.id)];
      const binding = defaultCanvasShortcuts[field.id];
      const conflicts = canvasShortcutFields.some(other => other.gesture === field.gesture
        && getShortcutBindings(savedBindings.get(other.id) ?? "").some(value => getShortcutBindings(binding).includes(value)));
      return [field.id, conflicts ? "" : binding];
    })) as CanvasShortcuts,
  };
});

export function updateGeneralSettings(patch: Partial<typeof generalSettings.value>) {
  const current = settings.value.general;
  settings.value = { ...settings.value, general: { ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}), ...patch } };
}

export const privacySettings = computed(() => {
  const raw = settings.value.privacy;
  const privacy = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    dataCollectionEnabled: false, // MILI MILI never collects usage data
    anonymousId: typeof privacy.anonymousId === "string" ? privacy.anonymousId : "",
  };
});

export type CustomProviderModel = { id: string; label: string; contextWindow?: number; maxOutputTokens?: number; createdAt?: string | number };
export type CustomProvider = { id: string; label: string; version?: string; purpose?: "text" | "videoReview"; apiUrl: string; apiKey: string; protocol: string; models: CustomProviderModel[] };
export const customProviders = computed<CustomProvider[]>(() => Array.isArray(settings.value.customProviders)
  ? settings.value.customProviders.filter((item): item is CustomProvider => !!item && typeof item.id === "string" && typeof item.label === "string" && Array.isArray(item.models)
    && item.models.every((model: CustomProviderModel) => !!model && typeof model.id === "string" && typeof model.label === "string"))
  : []);

// 平台试用：账号模式下平台提供的文本模型与剩余积分（服务端扣费，Key 不下发）；不写入用户设置。
export const platformTrial = ref<{ credits: number; models: CustomProviderModel[] }>({ credits: 0, models: [] });
export async function loadPlatformTrial() {
  try {
    const { data } = await axios.get("/api/ai/trial");
    if (data.code === 200 && data.data && Array.isArray(data.data.models)) platformTrial.value = data.data;
  } catch {
    // 试用不可用时只是少了平台模型，用户仍可接入自己的模型。
  }
}
export const platformTrialProvider = computed<CustomProvider | undefined>(() => platformTrial.value.credits > 0 && platformTrial.value.models.length
  ? { id: "littoPlatform", label: "平台试用", apiUrl: "", apiKey: "", protocol: "openai-completions", models: platformTrial.value.models }
  : undefined);
// 可选文本模型：用户自己的供应商在前，平台试用在后。
const availableModels = ref<{ providerId: string; modelId: string }[]>([]);
export async function loadAvailableModels() {
  try {
    const { data } = await axios.get("/api/ai/models", { headers: { "Cache-Control": "no-cache" }, timeout: 15000 });
    if (data.code === 200 && Array.isArray(data.data)) availableModels.value = data.data;
  } catch {
    // 连接失败时保留最后成功的列表；实际调用仍由服务端校验可用性。
  }
  invalidateNodeModels("language");
  invalidateNodeModels("media");
}
export async function reenableProvider(kind: "text" | "media", providerId: string) {
  await axios.post("/api/providers/reenable", { kind, providerId }, { headers: { "x-toonflow-workspace": "1" } });
  await loadAvailableModels();
  ElMessage.success("已允许重新尝试，若仍不可用会自动停用");
}
export const languageProviders = computed(() => {
  const configured = platformTrialProvider.value ? [...customProviders.value, platformTrialProvider.value] : customProviders.value;
  return configured.map(provider => ({ ...provider, models: provider.models.filter(model => availableModels.value.some(item => item.providerId === provider.id && item.modelId === model.id)) }))
    .filter(provider => provider.models.length);
});

export const modelChoices = computed(() => languageProviders.value.flatMap(provider => provider.models.map(model => ({
  value: JSON.stringify([provider.id, model.id]), providerId: provider.id, modelId: model.id, label: model.label, contextWindow: model.contextWindow,
}))));

export async function loadSettings() {
  if (settingsReady) return;
  const { data, headers } = await axios.get("/api/settings/get", { headers: { "Cache-Control": "no-cache", "x-toonflow-workspace": "1" } });
  if (settingsReady) return;
  if (data.code !== 200 || !data.data || typeof data.data !== "object" || Array.isArray(data.data)) {
    throw new Error("读取设置失败");
  }
  settingsRevision = headers["x-settings-revision"];
  settingsBaseline = settingsWithoutSelection(data.data);
  settings.value = data.data;
  // 等初始化引发的监听执行完，再允许自动保存。
  await nextTick();
  settingsReady = true;
  await loadPlatformTrial();
  await loadAvailableModels();
}

async function syncModelSelection() {
  const { data, headers } = await axios.get("/api/settings/get", { timeout: 15000, headers: { "Cache-Control": "no-cache", "x-toonflow-workspace": "1" } });
  if (data.code !== 200 || !data.data || typeof data.data !== "object") throw new Error("读取最新模型选择失败，未覆盖设置");
  const latestBaseline = settingsWithoutSelection(data.data);
  if (latestBaseline !== settingsBaseline) {
    if (settingsWithoutSelection(settings.value) !== settingsBaseline) throw new Error("设置或项目列表已在其他页面修改，当前修改仍保留，请重新打开核对");
    // ACT: 本页无本地修改时沿用服务端最新值；表单变更随后通过 update 计算，有本地修改仍拒绝覆盖。
    applyingSettings = true;
    try { settings.value = data.data; }
    finally { applyingSettings = false; }
    settingsBaseline = latestBaseline;
  }
  settingsRevision = headers["x-settings-revision"];
  const selection = data.data.modelSelection ?? {};
  if (JSON.stringify(settings.value.modelSelection ?? {}) === JSON.stringify(selection)) return;
  applyingSettings = true;
  try { settings.value = { ...settings.value, modelSelection: selection }; }
  finally { applyingSettings = false; }
  invalidateNodeModels("media");
  invalidateNodeModels("language");
}

export function refreshModelSelection() {
  const refreshing = saveQueue.then(syncModelSelection);
  saveQueue = refreshing.then(() => {}, () => {});
  return refreshing;
}

export function saveSettings(update?: (current: Record<string, unknown>) => Record<string, unknown> | undefined) {
  // ACT: 队列内读取最新配置再计算变更，确认成功后发布；仅协调当前页面的保存。
  const saving = saveQueue.then(async () => {
    // 聊天也可选模型；完整保存其他设置前读取此字段，避免旧页面把已确认的选择改回去。
    await syncModelSelection();
    const patch = update?.(settings.value);
    if (update && !patch) return false;
    const snapshot = JSON.parse(JSON.stringify({ ...settings.value, ...patch }));
    const { data, headers } = await axios.put("/api/settings/save", { settings: snapshot }, { headers: { "x-toonflow-workspace": "1", "x-settings-revision": settingsRevision } });
    if (data.code !== 200 || !data.data || typeof data.data !== "object" || Array.isArray(data.data)) throw new Error("保存设置失败");
    settingsRevision = headers["x-settings-revision"];
    settingsBaseline = settingsWithoutSelection(data.data);
    if (patch && Object.hasOwn(patch, "customProviders")) invalidateNodeModels("language");
    if (patch) {
      const confirmed = Object.fromEntries(Object.keys(patch).map(key => [key, data.data[key]]));
      applyingSettings = true;
      try { settings.value = { ...settings.value, ...confirmed }; }
      finally { applyingSettings = false; }
    }
    await loadAvailableModels();
    return true;
  });
  saveQueue = saving.then(() => {}, () => {});
  return saving;
}

watch(settings, () => {
  if (!settingsReady || applyingSettings) return;
  void saveSettings().catch(error => { ElMessage.error(axios.isAxiosError(error) ? error.response?.data?.message || "设置保存失败，请稍后重试" : error instanceof Error ? error.message : "设置保存失败，请稍后重试"); });
}, { deep: true, flush: "sync" });
