<template>
  <div class="castSelector">
    <el-button plain :icon="IconUsers" :disabled="disabled" @click="selectedActorId = ''; open = true">选演员</el-button>
    <button v-for="actor in selections" :key="actor.libraryId" class="castChip" type="button" :disabled="disabled" @click="selectedActorId = actor.libraryId; open = true">
      <img v-if="actor.imageUrl" :src="actor.imageUrl" alt="" />{{ actor.actorName }} 饰 {{ actor.roleName.trim() || actor.actorName }}
    </button>
    <el-dialog v-model="open" title="选演员" @opened="picker?.focusRole(selectedActorId)" appendToBody destroyOnClose width="min(780px, 94vw)" top="6vh" :showClose="!busy" :closeOnClickModal="!busy" :closeOnPressEscape="!busy">
      <p v-if="error || saveError" role="alert">{{ error || saveError }} <el-button v-if="error" text @click="loadProject">重新读取</el-button></p>
      <characterPicker ref="picker" v-model="selections" alwaysOpen deferImport :selectExisting="!!projectId" :disabled="disabled || loading || busy || !!error" :projectId="projectId" :projectAssets="assets" @busy="setBusy" />
      <template #footer><el-button type="primary" :disabled="busy || loading || !!error" @click="finish">{{ projectId && selections.length ? "加入本项目" : "完成选角" }}</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { cloudRequest } from "@/lib/session";
import { IconUsers } from "@tabler/icons-vue";
import characterPicker from "./characterPicker.vue";
import { importCharacters, type CharacterSelection } from "@/lib/characterAssets";
import { readStory, updateStory } from "@/lib/storyClient";

const props = defineProps<{ disabled?: boolean; projectId?: string; directory?: string }>();
const selections = defineModel<CharacterSelection[]>({ default: () => [] });
const emit = defineEmits<{ busy: [value: boolean]; applied: [] }>();
const open = ref(false);
const selectedActorId = ref("");
const busy = ref(false);
const picker = ref<InstanceType<typeof characterPicker>>();
const assets = ref<{ id: string; attributes?: { importedFrom?: string } }[]>([]);
const error = ref(""), saveError = ref("");
const loading = ref(false);
let revision = 0;

async function loadProject() {
  const current = ++revision;
  loading.value = false; error.value = ""; saveError.value = ""; assets.value = [];
  if (!open.value || !props.projectId) return;
  loading.value = true;
  try {
    const result = await cloudRequest<typeof assets.value>("/projects/" + encodeURIComponent(props.projectId) + "/assets");
    if (current === revision) assets.value = result;
  } catch (cause) { if (current === revision) error.value = cause instanceof Error ? cause.message : "无法读取项目演员"; }
  finally { if (current === revision) loading.value = false; }
}
watch([open, () => props.projectId], loadProject);
async function finish() {
  if (busy.value || loading.value) return;
  const { projectId, directory } = props;
  if (projectId && directory && selections.value.length) {
    setBusy(true);
    saveError.value = "";
    try {
      const story = await readStory(directory);
      const cast = new Map(story.brief.cast?.map(actor => [actor.libraryId, actor]));
      if (new Set([...cast.keys(), ...selections.value.map(actor => actor.libraryId)]).size > 20) throw new Error("项目选角表最多可指定 20 位演员");
      for (const actor of await importCharacters(projectId, selections.value)) cast.set(actor.libraryId, actor);
      const project = await updateStory(directory, story.version, { type: "brief", value: { ...story.brief, cast: [...cast.values()] } });
      selections.value = [];
      ElMessage.success("演员已加入项目选角表");
      window.dispatchEvent(new Event("milimiliProductionUpdated"));
      window.dispatchEvent(new CustomEvent("milimiliProjectCastUpdated", { detail: { directory, previousVersion: story.version, project } }));
      emit("applied");
    } catch (cause) {
      saveError.value = cause instanceof Error ? cause.message : "项目选角表保存失败，请重试";
      return;
    } finally { setBusy(false); }
  }
  open.value = false;
}
function setBusy(value: boolean) {
  busy.value = value;
  emit("busy", value);
}
</script>

<style scoped lang="scss">
.castSelector {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0;
  .castChip {
    display: inline-flex; align-items: center; gap: 6px; max-width: 100%; overflow-wrap: anywhere;
    padding: 3px 8px; border: 1px solid var(--studioBorder); border-radius: var(--ui-radius);
    background: var(--studioSurface); color: var(--studioInk); font: inherit; font-size: 13px; cursor: pointer;
    img { width: 26px; height: 30px; object-fit: cover; border-radius: 3px; }
  }
}
</style>
