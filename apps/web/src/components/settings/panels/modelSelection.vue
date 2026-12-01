<template>
  <div class="modelSelection">
    <p v-if="providerId">选择接下来要用的模型，选定后即可返回创作。</p>
    <p v-else-if="isDesktopShare()">选择这台 Mac 创作时使用的默认模型。</p>
    <p v-else>{{ isAuthDisabled() ? "分别选择当前工作区使用的平台和模型。用户、节点和 Agent 共用这些选择。" : "由超级管理员统一设置平台默认模型，白名单账号、节点和 Agent 直接使用，无需各自选择或配置。" }}未设置或调用失败时停止，不会自动切换到其他平台。</p>
    <p v-if="!providerId">带参考图的图像任务（溶图、局部编辑、多图参考）自动使用「图片编辑 / 溶图」模型，纯文字生图使用「图片」模型；编辑模型留空则跟随图片模型，无需在节点上手动切换。</p>
    <p v-if="!providerId">视频审阅可单独选择支持视频与声音理解的模型，留空则跟随对话模型。可在需要时检查实际声画读取能力。</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-form labelPosition="top" @submit.prevent="save()">
      <el-form-item v-for="kind in visibleKinds" :key="kind.id" :label="kind.label">
        <el-select v-model="draft[kind.id]" :aria-label="`${kind.label}默认模型`" filterable clearable :disabled="loading || saving || !modelsReady" :placeholder="kind.id === 'imageEdit' ? '留空：跟随图片模型' : kind.id === 'videoReview' ? '留空：跟随对话模型' : '未设置，请选择平台和模型'" noDataText="没有可用模型，请先配置 API Key 并检查连接和余额" @change="save(kind.id)">
          <el-option v-if="draft[kind.id] && !choices(kind.id).some(item => keyOf(item) === draft[kind.id])" :value="draft[kind.id]" :label="`${modelsReady ? '已不可用' : '待确认'}：${unavailableLabel(draft[kind.id])}`" disabled />
          <el-option v-for="model in choices(kind.id)" :key="keyOf(model)" :value="keyOf(model)" :label="`${model.providerLabel} · ${model.label}`" />
        </el-select>
      </el-form-item>
      <el-space>
        <el-button :loading="loading" :disabled="saving" @click="load">刷新可用模型</el-button>
        <el-button v-if="saveFailed" type="primary" :loading="saving" :disabled="loading || !modelsReady" @click="save()">重试保存</el-button>
      </el-space>
    </el-form>
    <p class="note">只列出已配置 Key 且未被停用的模型。免费可用模型同样可以选择；已有会话或节点中的旧选择不能覆盖这里的设置。</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import axios from "axios";
import { ElMessage } from "element-plus";
import { settings, saveSettings } from "@/stores/settings";
import { isAuthDisabled, isDesktopShare } from "@/lib/session";

type Kind = "text" | "videoReview" | "image" | "imageEdit" | "video" | "audio" | "music" | "soundEffect";
import { supportsAudioPurpose } from "@toonflow/tools-scaffold/runtime";

type Choice = { providerId: string; modelId: string; providerLabel: string; label: string; type: "text" | "image" | "video" | "audio"; purpose?: "text" | "videoReview"; mode?: unknown; audioTasks?: string[]; audioTask?: "speech" | "music" | "soundEffect" };
const kinds: { id: Kind; label: string }[] = [{ id: "text", label: "对话与文本" }, { id: "videoReview", label: "视频审阅（视频与声音理解）" }, { id: "image", label: "图片" }, { id: "imageEdit", label: "图片编辑 / 溶图（带参考图）" }, { id: "video", label: "视频" }, { id: "audio", label: "角色配音" }, { id: "music", label: "配乐" }, { id: "soundEffect", label: "音效" }];
const props = defineProps<{ focus?: "text" | "media"; providerId?: string }>();
const visibleKinds = computed(() => kinds.filter(kind => !props.focus || (props.focus === "text") === ["text", "videoReview"].includes(kind.id)));
const models = ref<Choice[]>([]);
const draft = ref<Record<Kind, string>>({ text: "", videoReview: "", image: "", imageEdit: "", video: "", audio: "", music: "", soundEffect: "" });
const loading = ref(false);
const modelsReady = ref(false);
const saving = ref(false);
const saveFailed = ref(false);
const error = ref("");
const pendingKind = ref<Kind>();
const keyOf = (model: { providerId: string; modelId: string }) => JSON.stringify([model.providerId, model.modelId]);
function supportsImageEdit(model: Choice) {
  // 只列真正能接收参考图的模型，避免把文生图模型选进编辑槽后每次带图都报错。
  const modes = Array.isArray(model.mode) ? model.mode : [];
  return modes.some(mode => mode !== "text") || /\/edit$|image-to-image/i.test(model.modelId);
}
const choices = (kind: Kind) => models.value.filter(model => !props.providerId || model.providerId === props.providerId).filter(model => kind === "imageEdit" ? model.type === "image" && supportsImageEdit(model) : kind === "audio" || kind === "music" || kind === "soundEffect" ? model.type === "audio" && supportsAudioPurpose(model, kind === "audio" ? "speech" : kind) : model.type === (kind === "videoReview" ? "text" : kind) && (kind !== "text" || model.purpose !== "videoReview"));
function unavailableLabel(value: string) { try { return JSON.parse(value).join(" / "); } catch { return "请重新选择"; } }
function currentSelection() { return settings.value.modelSelection as Partial<Record<Kind, { providerId: string; modelId: string }>> | undefined; }

async function load() {
  if (loading.value) return;
  loading.value = true;
  modelsReady.value = false;
  error.value = "";
  try {
    const [text, media] = await Promise.all([axios.get("/api/ai/models?all=true", { timeout: 15000 }), axios.get("/api/ai/media/models?all=true", { timeout: 15000 })]);
    if (text.data.code !== 200 || media.data.code !== 200 || !Array.isArray(text.data.data) || !Array.isArray(media.data.data)) throw new Error("读取可用模型失败");
    models.value = [...text.data.data.map((model: Choice) => ({ ...model, type: "text" })), ...media.data.data];
    modelsReady.value = true;
  } catch (cause) {
    // 读取失败不能证明模型失效，保留上次列表与已保存的选择。
    error.value = axios.isAxiosError(cause) && (!cause.response || [502, 503, 504].includes(cause.response.status))
      ? "无法连接 MILI MILI 服务或请求超时，模型状态暂时无法确认。已保留原设置，请在服务恢复后刷新可用模型。"
      : axios.isAxiosError(cause) ? cause.response?.data?.message || cause.message : "读取可用模型失败";
  }
  finally { loading.value = false; }
}

async function save(kind = pendingKind.value) {
  if (!kind || !modelsReady.value || loading.value || saving.value) return;
  pendingKind.value = kind;
  saving.value = true;
  saveFailed.value = false;
  error.value = "";
  try {
    const model = choices(kind).find(item => keyOf(item) === draft.value[kind]);
    if (draft.value[kind] && !model) throw new Error("所选模型当前不可用，请重新选择");
    const selection = model ? { providerId: model.providerId, modelId: model.modelId } : null;
    await saveSettings(current => ({ modelSelection: { ...current.modelSelection as Record<string, unknown>, [kind]: selection } }));
    pendingKind.value = undefined;
    ElMessage.success("已保存，后续调用只使用你选定的平台和模型");
  } catch (cause) { saveFailed.value = true; error.value = `${axios.isAxiosError(cause) ? cause.response?.data?.message || cause.message : cause instanceof Error ? cause.message : "保存失败"}。选择已保留，请重试保存。`; }
  finally { saving.value = false; }
}

watch(() => settings.value.modelSelection, () => {
  const selection = currentSelection();
  for (const { id } of kinds) if (id !== pendingKind.value) draft.value[id] = selection?.[id] ? keyOf(selection[id]!) : "";
}, { immediate: true, deep: true });

onMounted(load);
</script>

<style scoped lang="scss">
.modelSelection {
  max-width: 680px;
  p { margin: 0 0 24px; line-height: 1.7; color: var(--el-text-color-secondary); }
  .el-select { width: 100%; }
  .note { margin-top: 24px; font-size: 12px; }
}
</style>
