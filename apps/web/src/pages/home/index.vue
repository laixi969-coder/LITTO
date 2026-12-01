<template>
  <main class="home">
    <aside class="homeRail" aria-label="工作台导航">
      <div class="railBrand">
        <brandLogo class="railLogo" theme="dark" />
      </div>
      <nav>
        <a class="railLink selected" href="#/home" aria-current="page">
          <icon-layout-grid :size="18" />
          开拍台
        </a>
        <a class="railLink" href="#/home" @click.prevent="showProjects">
          <icon-folder :size="18" />
          我的项目
        </a>
      </nav>
      <div class="railFooter">
        <el-button tag="a" href="#/pricing" text>套餐与积分</el-button>
        <el-button v-if="canManageModels()" text :icon="IconPlugConnected" @click="openConnectModel()">{{ accounts && !shared ? "API 配置" : "接入模型" }}</el-button>
        <el-badge isDot :hidden="!hasDesktopUpdate"><el-button text :icon="IconSettings" @click="openSettings('ui')">设置</el-button></el-badge>
        <span>好戏，都在里头。</span>
      </div>
    </aside>
    <div class="homeBody">
      <header class="pageHeader">
        <span>创作工作台</span>
        <div class="accountBar">
          <el-button plain :icon="IconPlugConnected" @click="openSettings('mcp')">连接 Coding Agent</el-button>
          <template v-if="accounts && !shared">
            <usageSummary />
            <el-text class="accountEmail" :title="me?.user.email">{{ me?.user.email }}</el-text>
            <el-button v-if="me?.user.isAdmin" text @click="router.push('/admin')">管理后台</el-button>
            <el-button text @click="logout()">退出登录</el-button>
          </template>
        </div>
      </header>
      <div class="pageContent">
        <el-alert v-if="accounts && !me?.modelAccess.canUse" class="connectBanner" type="info" showIcon :closable="false" title="尚未获得模型使用权限，请联系超级管理员加入模型使用白名单" />
        <el-alert v-else-if="usingTrial" class="connectBanner" type="success" showIcon :closable="false">
          <template #title>平台送你 {{ platformTrial.credits }} 积分，现在就能开始写故事</template>
          <div class="connectBannerBody">
            <span>写故事和剧本先用平台试用额度；生成图片和视频需要接入自己的模型。</span>
            <el-button size="small" @click="openConnectModel('text')">接入自己的模型</el-button>
          </div>
        </el-alert>
        <el-alert v-else-if="!shared && canManageModels() && needsModels && !bannerDismissed" class="connectBanner" type="warning" showIcon @close="dismissBanner">
          <template #title>{{ trialExhausted ? "试用额度已用完，接入模型继续创作" : "接入模型，准备开拍" }}</template>
          <div class="connectBannerBody">
            <span>
              {{
                !hasTextModel && !hasMediaModel
                  ? "还需要接入文本和图片 / 视频模型。"
                  : !hasTextModel
                    ? "还需要接入文本模型。"
                    : "还需要接入图片 / 视频模型。"
              }}
            </span>
            <el-button size="small" @click="openConnectModel(!hasTextModel ? 'text' : 'media')">接入模型</el-button>
          </div>
        </el-alert>
        <section class="creationPanel" aria-label="创建项目">
          <div class="creationHeading">
            <div class="creationTitle">
              <h1>今天，想拍点什么？</h1>
              <el-button v-if="accounts" type="primary" plain :icon="IconUsers" :disabled="creating || opening" @click="castingVisible = true">角色库{{ selectedCharacters.length ? ' · 已选 ' + selectedCharacters.length : '' }}</el-button>
            </div>
            <p>从一句想法开始，让剧本、角色和画面在同一张画布上成形。</p>
          </div>
          <el-card class="promptCard" shadow="never" :bodyStyle="{ padding: '20px 24px' }" :footerStyle="{ padding: '12px 24px' }">
            <attachmentList
              v-if="promptAttachments.length"
              :attachments="promptAttachments"
              removable
              restorable
              :disabled="creating || opening"
              @remove="promptAttachments.splice($event, 1)"
              @restore="restoreAttachment" />
            <el-input
              ref="promptInput"
              v-model="prompt"
              type="textarea"
              :rows="3"
              resize="none"
              :disabled="creating || opening"
              :placeholder="promptPlaceholder"
              aria-label="创作描述"
              @paste.capture="pasteText" />
            <template #footer>
              <mediaPreferences v-model="mediaPreferencesValue" :disabled="creating || opening" />
              <div class="composerFooter">
                <workspacePicker v-if="!accounts" ref="promptWorkspacePicker" v-model="workspaceDirectory" :disabled="creating || opening" />
                <span v-else class="composerHint">先写想法，再一起细化。</span>
                <div class="sendActions">
                  <modelPopover
                    v-model="selectedModel"
                    v-model:reasoningEffort="reasoningEffort"
                    class="modelSelect"
                    :disabled="creating || opening"
                    @saving="modelSaving = $event" />
                  <el-button
                    type="primary"
                    :icon="canSend ? IconArrowUp : IconFolder"
                    :loading="creating"
                    :disabled="creating || opening || modelSaving || (canSend && !prompt.trim() && !promptAttachments.length)"
                    @click="canSend ? createProject() : promptWorkspacePicker?.chooseDirectory()">
                    {{ canSend ? "开始创作" : "选择工作目录" }}
                  </el-button>
                </div>
              </div>
              <p v-if="!accounts && !workspaceDirectory" class="workspaceHint">先选择一个空文件夹，保存画布和素材。</p>
            </template>
          </el-card>
          <div class="creationChoices">
            <button
              v-for="lane in creationLanes"
              :key="lane.kind"
              type="button"
              class="creationChoice"
              :disabled="creating || opening"
              @click="openBrief(lane.kind)">
              <component :is="lane.icon" :size="28" />
              <span>
                <strong>{{ lane.title }}</strong>
                <span>{{ lane.desc }}</span>
              </span>
              <icon-arrow-up-right :size="20" />
            </button>
          </div>
        </section>
        <section class="projectList" aria-labelledby="projectListTitle">
          <div class="sectionHeader">
            <h2 id="projectListTitle">
              我的项目
              <span>{{ projectList.length }}</span>
            </h2>
            <el-space wrap>
              <el-button :icon="IconFolderOpen" :disabled="creating || opening" @click="openProject()">导入项目</el-button>
              <el-button :icon="IconFolderPlus" :disabled="creating || opening" @click="createProject(false)">新建空项目</el-button>
              <el-button
                circle
                :icon="sortDescending ? IconSortDescending : IconSortAscending"
                :aria-label="sortDescending ? '按时间降序' : '按时间升序'"
                @click="sortDescending = !sortDescending" />
              <el-radio-group v-model="viewMode" aria-label="项目视图">
                <el-radio-button value="grid" aria-label="网格视图"><icon-layout-grid :size="16" /></el-radio-button>
                <el-radio-button value="list" aria-label="列表视图"><icon-list :size="16" /></el-radio-button>
              </el-radio-group>
            </el-space>
          </div>
          <div v-if="!projectList.length" class="projectEmpty">
            <icon-folder :size="28" />
            <h3>你的第一部作品，从这里开始。</h3>
            <p>写下想法，或选择上面的创作方式。</p>
          </div>
          <div class="projectItems" :class="{ listView: viewMode === 'list' }">
            <article v-for="project in sortedProjects" :key="project.directory" class="projectCard">
              <button
                class="projectEntry"
                type="button"
                :disabled="creating || opening"
                :aria-label="'打开项目 ' + project.name"
                @click="openProject(project)">
                <workspacePreview
                  :directory="project.directory"
                  :path="projectSummaries[project.directory]?.preview?.path"
                  :mimeType="projectSummaries[project.directory]?.preview?.mimeType"
                  :label="project.name" />
                <span class="projectInfo">
                  <strong class="projectName">{{ project.name }}</strong>
                  <span class="projectProgress">
                    {{
                      projectSummaries[project.directory]?.error ||
                      (projectSummaries[project.directory]
                        ? projectSummaries[project.directory].count + " 个画面 · 已生成 " + projectSummaries[project.directory].generated + " 个"
                        : "读取项目…")
                    }}
                  </span>
                  <span class="projectTime">最近打开 {{ new Date(project.lastOpenedAt).toLocaleDateString(locale) }}</span>
                </span>
              </button>
              <div class="projectActions">
                <el-button
                  text
                  :icon="IconEdit"
                  :disabled="creating || opening"
                  :aria-label="'重命名项目 ' + project.name"
                  title="重命名"
                  @click="renameProject(project)" />
                <el-button
                  text
                  :icon="IconTrash"
                  :disabled="creating || opening"
                  :aria-label="'移除项目 ' + project.name"
                  title="从列表移除，不删除文件"
                  @click="workspaceStore.removeProject(project.directory)" />
              </div>
            </article>
          </div>
        </section>
      </div>
    </div>
    <el-dialog v-model="castingVisible" title="角色库" width="min(780px, 94vw)" top="6vh" destroyOnClose :showClose="!castingBusy" :closeOnClickModal="!castingBusy" :closeOnPressEscape="!castingBusy">
      <characterPicker v-model="selectedCharacters" alwaysOpen @busy="castingBusy = $event" />
      <template #footer><el-button type="primary" :disabled="castingBusy" @click="castingVisible = false">完成选角</el-button></template>
    </el-dialog>
    <el-dialog
      v-model="briefVisible"
      :title="currentLane.title"
      :class="{ musicBrief: briefKind === 'musicFilm', sourceBrief: briefKind !== 'musicFilm' }"
      :width="briefKind === 'musicFilm' ? 'min(720px, calc(100vw - 24px))' : 'min(560px, calc(100vw - 32px))'"
      alignCenter
      :closeOnClickModal="!castingBusy && !creating && !musicBusy && !readingMusicFiles && !readingSourceFiles"
      :closeOnPressEscape="!castingBusy && !creating && !musicBusy && !readingMusicFiles && !readingSourceFiles"
      :showClose="!castingBusy && !creating && !musicBusy && !readingMusicFiles && !readingSourceFiles"
      @close="musicAnalysisRef?.stopPreview()">
      <el-form class="briefForm" labelPosition="top" @submit.prevent="startBrief">
        <template v-if="briefKind === 'shortDramaCommerce' || briefKind === 'creative'">
          <el-form-item label="商品图片">
            <label class="musicUpload" :class="{ uploadDisabled: creating || readingSourceFiles }">
              <input type="file" accept="image/png,image/jpeg,image/webp" multiple :disabled="creating || readingSourceFiles" aria-label="上传商品图片" @change="addSourceFiles($event, true)" />
              <strong>{{ readingSourceFiles ? '正在读取图片…' : productImages.length ? '继续添加商品图片' : '上传商品图片' }}</strong>
              <span>PNG · JPG · WEBP，可上传包装、正面与不同角度</span>
            </label>
          </el-form-item>
          <attachmentList v-if="productImages.length" class="musicAttachments" :attachments="productImages" removable :disabled="creating || readingSourceFiles" @remove="productImages.splice($event, 1)" />
          <p class="briefHint">用于保持商品外观、包装和结构一致。单张最多 100 MB，与参考资料合计最多 20 个附件。</p>
          <el-form-item label="商品准备方式">
            <el-select v-model="productPreparation" :disabled="creating || readingSourceFiles || !productImages.length" aria-label="商品准备方式">
              <el-option value="original" label="保留原图" />
              <el-option value="cutout" label="抠图，保留原视角" />
              <el-option value="threeViews" label="三视图参考板" />
            </el-select>
          </el-form-item>
          <p v-if="productPreparation !== 'original'" class="briefHint">开始创作后处理，保留原图；抠图和补图会使用图片生成额度。单图补出的侧面、背面属于 AI 推测，需核对。</p>
        </template>
        <template v-if="briefKind === 'musicFilm'">
          <el-form-item label="歌曲与歌词文件">
            <label class="musicUpload" :class="{ uploadDisabled: creating || readingMusicFiles || musicBusy }">
              <input type="file" accept=".mp3,.txt,.lrc,.srt" multiple :disabled="creating || readingMusicFiles || musicBusy" aria-label="上传 MP3 或歌词文件" @change="addMusicFiles" />
              <strong>{{ readingMusicFiles ? '正在读取文件…' : musicAttachments.length ? '继续添加文件' : '选择歌曲或歌词' }}</strong>
              <span>MP3 · TXT · LRC · SRT，可一次选择多个文件</span>
            </label>
          </el-form-item>
          <p v-if="musicFileError" class="musicFileError" role="alert">{{ musicFileError }}</p>
          <attachmentList v-if="musicAttachments.length" class="musicAttachments" :attachments="musicAttachments" removable :disabled="creating || readingMusicFiles || musicBusy" @remove="musicAttachments.splice($event, 1); musicFileError = ''" />
          <p class="briefHint">支持一首 MP3（最多 100 MB）和 UTF-8 歌词 TXT / LRC / SRT（最多 400 KB）。</p>
          <musicAnalysis ref="musicAnalysisRef" :attachments="musicAttachments" :disabled="creating || readingMusicFiles" @busy="musicBusy = $event" @ready="musicHasLyrics = $event" />
        </template>
        <template v-if="briefKind !== 'musicFilm'">
          <el-form-item :label="briefKind === 'shortDramaCommerce' ? '商品资料与剧情参考' : briefKind === 'creative' ? '产品、品牌与广告参考资料' : briefKind === 'existing' ? '剧本与参考素材' : '故事资料与参考素材'">
            <label class="musicUpload" :class="{ uploadDisabled: creating || readingSourceFiles }">
              <input type="file" accept=".txt,.md,.docx,.pdf,.srt,.lrc,image/*,video/*" multiple :disabled="creating || readingSourceFiles" aria-label="上传文档、PDF、图片或参考片" @change="addSourceFiles" />
              <strong>{{ readingSourceFiles ? '正在读取文档…' : sourceFiles.length ? '继续添加素材' : '选择文档、图片或参考片' }}</strong>
              <span>TXT · MD · DOCX · PDF · 图片 · 视频，可多选</span>
            </label>
          </el-form-item>
          <p v-if="sourceFileError" class="musicFileError" role="alert">{{ sourceFileError }}</p>
          <attachmentList v-if="sourceFiles.length" class="musicAttachments" :attachments="sourceFiles.map(items => items[0]!)" removable :disabled="creating || readingSourceFiles" @remove="sourceFiles.splice($event, 1); sourceFileError = ''" />
          <p class="briefHint">文档最多 20 MB，正文最多 10 万字；UTF-8 文本最多 400 KB，图片或参考片最多 100 MB。PDF / DOCX 保留原件与提取正文，各占两个附件名额，总计最多 20 个。扫描 PDF 请先 OCR 或上传图片。</p>
        </template>
        <el-form-item :label="currentLane.label" :required="briefKind !== 'musicFilm' && briefKind !== 'existing' && !sourceFiles.length && !(['shortDramaCommerce', 'creative'].includes(briefKind) && productImages.length)">
          <el-input
            v-model="brief.subject"
            type="textarea"
            :rows="3"
            :disabled="creating"
            :placeholder="currentLane.placeholder" />
        </el-form-item>
        <characterPicker v-if="accounts" v-model="selectedCharacters" :disabled="creating || readingSourceFiles || readingMusicFiles || musicBusy" @busy="castingBusy = $event" />
        <mediaPreferences v-model="mediaPreferencesValue" :disabled="creating" />
        <p class="briefHint">受众、时长和画面风格不用现在想好，助手会在需要时再问你。</p>
      </el-form>
      <template #footer>
        <div class="briefActions" :class="{ musicFooter: briefKind === 'musicFilm' }">
          <span v-if="briefKind === 'musicFilm'" class="footerHint">{{ musicBusy ? '处理完成或停止后，即可继续创作' : '歌曲、歌词、想法，任选一项即可开始' }}</span>
          <el-button :disabled="castingBusy || creating || readingMusicFiles || musicBusy || readingSourceFiles" @click="briefVisible = false">取消</el-button>
          <el-button type="primary" :loading="creating" :disabled="castingBusy || readingSourceFiles || readingMusicFiles || musicBusy || !canStartBrief" @click="startBrief">开始创作</el-button>
        </div>
      </template>
    </el-dialog>
    <settings v-model="settingsVisible" :initialPanel="settingsPanel" />
    <workspacePicker ref="relocationPicker" hideTrigger />
  </main>
</template>

<script setup lang="ts">
import { locale } from "@toonflow/i18n/vue";
import axios from "axios";
import { storeToRefs } from "pinia";
import { computed, nextTick, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, ElMessageBox, type InputInstance } from "element-plus";
import {
  IconSettings,
  IconPlugConnected,
  IconArrowUp,
  IconLayoutGrid,
  IconUsers,
  IconMovie,
  IconCube,
  IconDeviceTv,
  IconSpeakerphone,
  IconShoppingBag,
  IconMusic,
  IconFileImport,
  IconArrowUpRight,
  IconList,
  IconSortDescending,
  IconSortAscending,
  IconFolder,
  IconEdit,
  IconTrash,
  IconFolderPlus,
  IconFolderOpen,
} from "@tabler/icons-vue";
import modelPopover from "@/components/modelPopover.vue";
import attachmentList from "@/components/agent/attachmentList.vue";
import { createPastedTextFile, readTextAttachment } from "@/components/agent/textAttachments";
import { createSourceAttachments } from "@/components/agent/sourceAttachments";
import { newStoryProject, type StoryProject } from "@toonflow/tool-scene-list/storyProject";
import { updateStory } from "@/lib/storyClient";
import type { AgentAttachment } from "@/components/agent/types";
import brandLogo from "@/components/brandLogo.vue";
import { useWorkspaceStore, type Project } from "@/stores/workspace";
import { hasDesktopUpdate } from "@/stores/desktopUpdate";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import settings from "@/components/settings/index.vue";
import usageSummary from "@/components/usageSummary.vue";
import workspacePreview from "@/components/workspacePreview.vue";
import { getCanvasShots, type CanvasShot } from "@/lib/canvasShots";
import { isCanvasFile } from "@/pages/workspace/canvasFile";
import { canManageModels, getMe, isAuthDisabled, isDesktopShare, logout } from "@/lib/session";
import { openConnectModel } from "@/components/connectModel/state";
import { customProviders, loadPlatformTrial, modelChoices, platformTrial, settings as settingsStore } from "@/stores/settings";
import workspacePicker from "./workspacePicker.vue";
import mediaPreferences from "@/components/mediaPreferences.vue";
import musicAnalysis from "./musicAnalysis.vue";
import characterPicker from "@/components/characterPicker.vue";
import { importCharacters, type CharacterSelection } from "@/lib/characterAssets";

const settingsVisible = ref(false);
const settingsPanel = ref<"ui" | "mcp">("ui");

function openSettings(panel: "ui" | "mcp") {
  settingsPanel.value = panel;
  settingsVisible.value = true;
}

const me = getMe();
const accounts = !isAuthDisabled();
const shared = isDesktopShare();
const canSend = computed(() => accounts || !!workspaceDirectory.value);
// 创作入口与对话使用同一份可用模型列表，供应商目录也可能包含当前无法调用的模型。
const hasOwnTextModel = computed(() => customProviders.value.some((item) => item.models.length > 0));
const trialReady = computed(() => !shared && platformTrial.value.models.length > 0 && platformTrial.value.credits > 0);
const usingTrial = computed(() => !hasOwnTextModel.value && trialReady.value);
const trialExhausted = computed(() => !hasOwnTextModel.value && platformTrial.value.models.length > 0 && platformTrial.value.credits <= 0);
const hasTextModel = computed(() => modelChoices.value.length > 0);
// 每次回到首页刷新一次剩余积分。
if (!shared) void loadPlatformTrial();
const hasMediaModel = computed(() => {
  const configs = settingsStore.value.mediaProviderConfigs;
  return (
    !!configs &&
    typeof configs === "object" &&
    Object.values(configs as Record<string, { apiKey?: unknown } | undefined>).some((item) => typeof item?.apiKey === "string" && item.apiKey.trim())
  );
});
const needsModels = computed(() => !hasTextModel.value || !hasMediaModel.value);
const bannerKey = "milimili:connect-banner-dismissed";
const bannerDismissed = ref(
  (() => {
    try {
      return localStorage.getItem(bannerKey) === "1";
    } catch {
      return false;
    }
  })(),
);
function dismissBanner() {
  bannerDismissed.value = true;
  try {
    localStorage.setItem(bannerKey, "1");
  } catch {
    /* per-viewer convenience only */
  }
}
const router = useRouter();
const creating = ref(false);
const opening = ref(false);
const promptWorkspacePicker = ref<InstanceType<typeof workspacePicker>>();
const relocationPicker = ref<InstanceType<typeof workspacePicker>>();
// 首页想法按账号存在本机浏览器：刷新、返回或进项目后回来都不丢，开始创作成功后清除。
const draftKey = `milimiliHomeDraft:${me?.user.id ?? "local"}`;
const prompt = ref(
  (() => {
    try {
      return localStorage.getItem(draftKey) ?? "";
    } catch {
      return "";
    }
  })(),
);
watch(prompt, (value) => {
  try {
    if (value) localStorage.setItem(draftKey, value);
    else localStorage.removeItem(draftKey);
  } catch {
    /* per-viewer convenience only */
  }
});
const promptInput = ref<InputInstance>();
const promptAttachments = ref<AgentAttachment[]>([]);
const workspaceStore = useWorkspaceStore();
const { project, projectList } = storeToRefs(workspaceStore);
const workspaceDirectory = ref(project.value?.directory ?? "");
// 支持用链接直接打开项目：/?directory=<绝对路径>，方便把后台生成的结果直接发给别人看。
const linkDirectory = new URLSearchParams(location.search).get("directory");
if (linkDirectory) {
  window.setTimeout(() => {
    void openProject({ directory: linkDirectory, name: "", lastOpenedAt: Date.now() }).catch(() => {
      ElMessage.error("链接指向的项目打不开：请确认目录存在，且当前账号是该项目所在工作区的成员");
    });
  }, 1500);
}
const promptPlaceholder = "描述你的故事、产品或镜头想法…";

const selectedModel = ref("");
const modelSaving = ref(false);
const reasoningEffort = ref("");
const sortDescending = ref(true);
const viewMode = ref("grid");
const sortedProjects = computed(() =>
  [...projectList.value].sort((left, right) =>
    sortDescending.value ? right.lastOpenedAt - left.lastOpenedAt : left.lastOpenedAt - right.lastOpenedAt,
  ),
);

function pasteText(event: ClipboardEvent) {
  if (creating.value || opening.value) return;
  try {
    const file = createPastedTextFile(event.clipboardData?.getData("text/plain") ?? "");
    if (!file) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (promptAttachments.value.length >= 20) return ElMessage.warning("每条消息最多添加 20 个附件");
    promptAttachments.value.push({ name: file.name, path: "", mimeType: file.type, file });
  } catch (error) {
    event.preventDefault();
    event.stopImmediatePropagation();
    ElMessage.error(error instanceof Error ? error.message : "添加文本附件失败，请重试");
  }
}

async function restoreAttachment(index: number) {
  const attachment = promptAttachments.value[index];
  if (!attachment || creating.value || opening.value) return;
  try {
    const text = await readTextAttachment(attachment);
    const currentIndex = promptAttachments.value.indexOf(attachment);
    if (currentIndex < 0 || creating.value || opening.value) return;
    prompt.value += `${prompt.value ? "\n" : ""}${text}`;
    promptAttachments.value.splice(currentIndex, 1);
    await nextTick();
    promptInput.value?.focus();
    promptInput.value?.textarea?.setSelectionRange(prompt.value.length, prompt.value.length);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "取回文本失败，请重试");
  }
}

async function openProject(project?: Project) {
  if (creating.value || opening.value) return;
  opening.value = true;
  try {
    const directory = project?.directory ?? (await relocationPicker.value?.chooseDirectory());
    if (!directory) return;
    try {
      await workspaceStore.openProject(directory);
    } catch (err) {
      if (!project || !axios.isAxiosError(err) || err.response?.status !== 404) throw err;
      const reselect = await ElMessageBox.confirm(`项目“${project.name}”的文件夹不存在，是否重新选择文件夹？`, "工作目录不存在", {
        confirmButtonText: "重新选择",
        cancelButtonText: "取消",
        type: "warning",
      }).then(
        () => true,
        () => false,
      );
      if (!reselect) return;
      const directory = await relocationPicker.value?.chooseDirectory();
      if (!directory) return;
      await workspaceStore.openProject(directory, project.directory);
    }
    await router.push("/workspace");
  } catch (err) {
    ElMessage.error(
      axios.isAxiosError<{ message?: string }>(err)
        ? err.response?.data.message || "无法打开项目，请重试"
        : err instanceof Error
          ? err.message
          : "无法打开项目，请重试",
    );
  } finally {
    opening.value = false;
  }
}

async function renameProject(project: Project) {
  const result = await ElMessageBox.prompt("请输入项目名称", "重命名项目", {
    inputValue: project.name,
    confirmButtonText: "保存",
    cancelButtonText: "取消",
    inputValidator: (value) => !!value?.trim() || "项目名称不能为空",
  }).catch(() => null);
  if (result) workspaceStore.renameProject(project.directory, result.value);
}

// message 默认取首页输入框；通道弹窗传入带技能指令的消息，不能写回输入框，否则用户会看到内部指令。
const mediaPreferencesValue = ref({ imageRatio: "", imageSize: "", videoRatio: "", videoResolution: "" });
const selectedCharacters = ref<CharacterSelection[]>([]);
const castingVisible = ref(false), castingBusy = ref(false);
async function createProject(fromPrompt = true, message = prompt.value, attachments = promptAttachments.value, storyBrief?: StoryProject["brief"]) {
  if (modelSaving.value) return;
  if (creating.value || opening.value || (fromPrompt && !accounts && !workspaceDirectory.value)) return;
  // Sending an idea without a text model would just fail: take the person to the one-minute wizard instead.
  if (fromPrompt && (message.trim() || attachments.length) && !hasTextModel.value) {
    if (!canManageModels()) return ElMessage.warning(me?.modelAccess.canUse ? "平台默认对话模型暂不可用，请联系超级管理员检查配置" : "尚未获得模型使用权限，请联系超级管理员加入模型使用白名单");
    if (accounts && !shared && storyBrief && brief.subject.trim()) prompt.value = brief.subject.trim();
    return openConnectModel("text");
  }
  creating.value = true;
  const characters = fromPrompt ? selectedCharacters.value.map(character => ({ ...character })) : [];
  try {
    let path = workspaceDirectory.value;
    if (accounts) {
      // Accounts mode: the server makes an empty project folder inside the caller's own workspace; no folder picking.
      const title = fromPrompt
        ? (storyBrief?.idea || message)
            .trim()
            .replace(/^\/skill:\S+\s*/, "")
            .split(/\n/)[0]
            ?.slice(0, 24)
        : "";
      path = (await axios.post<{ data: { directory: string } }>("/api/workspaces/createProject", { name: title, kind: storyBrief?.kind })).data.data.directory;
    } else if (!fromPrompt) {
      const confirmed = await ElMessageBox.confirm("请选择一个空文件夹作为项目目录，画布和素材将保存在其中。", "添加项目", {
        confirmButtonText: "选择空文件夹",
        cancelButtonText: "取消",
        type: "info",
      }).then(
        () => true,
        () => false,
      );
      if (!confirmed) return;
      path = (await relocationPicker.value?.chooseDirectory()) ?? "";
      if (!path) return;
    }
    const { directory, empty } = await useWorkspaceFiles(path).list();
    if (!empty) return ElMessage.warning("该文件夹不为空，请重新选择空文件夹；已有项目请使用“导入项目”或点击项目列表打开。");
    await useWorkspaceFiles(directory).writeJson(
      "画布1.json",
      { milimiliCanvas: true, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
      true,
    );
    if (storyBrief && ["shortDramaCommerce", "adfilm", "brandFilm"].includes(storyBrief.kind) && productImages.value.length) {
      const files = useWorkspaceFiles(directory);
      await files.mkdir("assets");
      await files.mkdir("assets/products");
      const uploaded = new Map<AgentAttachment, AgentAttachment>();
      for (const image of productImages.value) {
        if (!image.file) throw new Error("商品图片尚未就绪，请重新选择图片");
        const extension = image.mimeType === "image/png" ? "png" : image.mimeType === "image/webp" ? "webp" : "jpg";
        const path = `assets/products/${crypto.randomUUID()}.${extension}`;
        await files.write(path, image.file, true);
        uploaded.set(image, { name: image.name, mimeType: image.mimeType, path });
      }
      storyBrief = { ...storyBrief, productPreparation: productPreparation.value, productImages: [...uploaded.values()].map(({ name, mimeType, path }) => ({ name, mimeType: mimeType as "image/png" | "image/jpeg" | "image/webp", path })) };
      attachments = attachments.map(attachment => uploaded.get(attachment) ?? attachment);
    }
    if (fromPrompt && (mediaPreferencesValue.value.imageRatio || mediaPreferencesValue.value.videoRatio)) {
      await useWorkspaceFiles(directory).writeJson("mediaPreferences.json", {
        imageRatio: mediaPreferencesValue.value.imageRatio,
        videoRatio: mediaPreferencesValue.value.videoRatio,
      }, true);
    }
    await workspaceStore.openProject(directory);
    if (characters.length) {
      const projectId = workspaceStore.project?.projectId;
      if (!projectId) throw new Error("当前项目尚未关联角色库，未开始创作；已选角色已保留，请重试");
      const cast = await importCharacters(projectId, characters);
      storyBrief = { ...(storyBrief ?? { ...newStoryProject().brief, idea: message }), cast };
      message += `\n已选角色已导入本项目：${JSON.stringify(cast)}。以 assetId 复用身份和定妆参考，按 roleName 饰演；不重新选角或生成同名角色，人物关系与服装按本项目设定。`;
    }
    if (storyBrief) await updateStory(directory, 0, { type: "brief", value: storyBrief });
    if (fromPrompt && (message.trim() || attachments.length)) {
      workspaceStore.pendingAgentMessage = {
        directory: workspaceStore.project!.directory,
        prompt: message + (Object.values(mediaPreferencesValue.value).some(Boolean)
          ? `\n用户在开始创作前选择的媒体规格：${JSON.stringify(mediaPreferencesValue.value)}。imageRatio/imageSize 分别对应图片 ratio/size，videoRatio/videoResolution 分别对应视频 ratio/resolution。空值使用模型默认。生成及 productionSpec compile 必须遵循这些规格；先查询 listMediaModels，若当前模型不支持所选规格，先告知用户并确认，不能静默降级。`
          : ""),
        attachments: [...attachments],
        model: selectedModel.value,
        reasoningEffort: reasoningEffort.value,
      };
    }
    briefVisible.value = false;
    // 想法已交给项目里的助手，清掉首页草稿。
    if (fromPrompt) { prompt.value = ""; selectedCharacters.value = []; }
    await router.push("/workspace");
  } catch (err) {
    ElMessage.error(
      axios.isAxiosError<{ message?: string }>(err)
        ? err.response?.data.message || "创建项目失败，请重试"
        : err instanceof Error
          ? err.message
          : "创建项目失败，请重试",
    );
  } finally {
    creating.value = false;
  }
}
const briefVisible = ref(false);
const creationLanes = [
  { kind: "story", promptPrefix: "/skill:story", icon: IconMovie, title: "剧情片", desc: "从一句想法出发，打磨故事、剧本与镜头。", label: "故事想法", placeholder: "主角是谁？发生了什么？" },
  { kind: "serial", promptPrefix: "请创作一部连载短剧。", icon: IconDeviceTv, title: "短剧", desc: "构思贯穿全剧的冲突，写出每集的转折与悬念。", label: "短剧想法", placeholder: "主角想争取什么？也可以写下计划集数和每集时长。" },
  { kind: "cgAnimation", promptPrefix: "请创作一部 CG 动画。", icon: IconCube, title: "CG 动画", desc: "从故事或参考图出发，设计角色、场景和动画镜头。", label: "动画想法", placeholder: "想让谁动起来？可以描述一个动作、一段故事，或上传参考图。" },
  { kind: "creative", promptPrefix: "/skill:adfilm", icon: IconSpeakerphone, title: "商业广告", desc: "围绕产品与受众，把卖点拍清楚。", label: "产品与卖点", placeholder: "要介绍什么产品？最想让人记住什么？" },
  { kind: "shortDramaCommerce", promptPrefix: "/skill:workflow", icon: IconShoppingBag, title: "短剧广告（带货）", desc: "用钩子与反转留住观众，让商品顺着剧情出现。", label: "商品与剧情想法", placeholder: "想带什么商品？有哪些卖点，想拍怎样的冲突或反转？" },
  { kind: "musicFilm", promptPrefix: "/skill:musicfilm", icon: IconMusic, title: "MV", desc: "从歌曲与歌词出发，理解情绪，再设计影像。", label: "歌曲与想法（选填）", placeholder: "上传歌曲或歌词，补充你想要的情绪与画面感觉。也可以直接粘贴歌词。" },
  { kind: "existing", promptPrefix: "/skill:story", icon: IconFileImport, title: "已有剧本或素材", desc: "导入剧本、参考片或参考图，整理后继续。", label: "补充说明（选填）", placeholder: "粘贴剧本，或说明参考素材的用途。" },
] as const;
type LaneKind = (typeof creationLanes)[number]["kind"];
const briefKind = ref<LaneKind>("story");
const currentLane = computed(() => creationLanes.find((lane) => lane.kind === briefKind.value)!);
const brief = reactive({ subject: "" });
const sourceFiles = ref<AgentAttachment[][]>([]);
const productImages = ref<AgentAttachment[]>([]);
const productPreparation = ref<"original" | "cutout" | "threeViews">("original");
const readingSourceFiles = ref(false);
const sourceFileError = ref("");
const canStartBrief = computed(() => !!brief.subject.trim()
  || (["shortDramaCommerce", "creative"].includes(briefKind.value) && productImages.value.length > 0)
  || (briefKind.value !== "musicFilm" && sourceFiles.value.length > 0)
  || (briefKind.value === "musicFilm" && (musicAttachments.value.length > 0 || musicHasLyrics.value)));
async function addSourceFiles(event: Event, product = false) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (creating.value || readingSourceFiles.value) return;
  readingSourceFiles.value = true;
  const errors: string[] = [];
  sourceFileError.value = "";
  try {
    for (const file of files) {
      try {
        if (product && !["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("商品图片支持 PNG、JPG、WEBP");
        const attachments = await createSourceAttachments(file);
        const productCount = ["shortDramaCommerce", "creative"].includes(briefKind.value) ? productImages.value.length : 0;
        if (sourceFiles.value.flat().length + productCount + attachments.length > 20) throw new Error("每条消息最多添加 20 个附件（含商品图片与文档提取正文）");
        if (product) productImages.value.push(...attachments);
        else sourceFiles.value.push(attachments);
      } catch (cause) {
        errors.push(`${file.name}：${cause instanceof Error ? cause.message : "读取失败，请重试"}`);
      }
    }
    sourceFileError.value = errors.join("；");
  } finally {
    readingSourceFiles.value = false;
  }
}
const musicAttachments = ref<AgentAttachment[]>([]);
const musicAnalysisRef = ref<InstanceType<typeof musicAnalysis>>();
const musicBusy = ref(false);
const musicHasLyrics = ref(false);
const readingMusicFiles = ref(false);
const musicFileError = ref("");
async function addMusicFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (creating.value || readingMusicFiles.value || musicBusy.value) return;
  readingMusicFiles.value = true;
  musicFileError.value = "";
  try {
    for (const file of files) {
      if (musicAttachments.value.length >= 18) throw new Error("最多添加 18 个素材文件，另预留两个分析报告附件");
      const isAudio = /\.mp3$/i.test(file.name);
      if (isAudio && musicAttachments.value.some(item => item.mimeType === "audio/mpeg")) throw new Error("每次分析一首歌曲，更换歌曲请先移除原 MP3");
      if (!isAudio && !/\.(txt|lrc|srt)$/i.test(file.name)) throw new Error("请选择 MP3、TXT、LRC 或 SRT 文件");
      if (!file.size || file.size > (isAudio ? 100 * 1024 * 1024 : 400000)) throw new Error(`${file.name} 为空或超出大小限制`);
      if (!isAudio) {
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); }
        catch { throw new Error(`${file.name} 必须使用 UTF-8 编码`); }
        if (text.length > 100000) throw new Error("歌词不能超过 100000 个字符");
      }
      musicAttachments.value.push({ name: file.name, path: "", mimeType: isAudio ? "audio/mpeg" : "text/plain", file });
    }
  } catch (error) {
    musicFileError.value = error instanceof Error ? error.message : "添加文件失败，请重试";
  } finally {
    readingMusicFiles.value = false;
  }
}
function showProjects() {
  document.getElementById("projectListTitle")?.scrollIntoView();
}
function openBrief(kind: LaneKind) {
  briefKind.value = kind;
  brief.subject = prompt.value;
  if (kind !== "musicFilm" && !sourceFiles.value.length) sourceFiles.value = promptAttachments.value.map(item => [item]);
  briefVisible.value = true;
}
async function startBrief() {
  const kind = briefKind.value;
  const isMusic = kind === "musicFilm";
  if (creating.value || castingBusy.value || musicBusy.value || readingMusicFiles.value || readingSourceFiles.value || !canStartBrief.value) return;
  // 受众、时长、风格等由技能按需追问，弹窗只收核心想法。
  const defaultSubjects: Record<LaneKind, string> = {
    story: "根据上传的故事资料与参考素材创作故事",
    serial: "根据上传的故事资料与参考素材构思分集短剧",
    cgAnimation: "根据上传的故事与视觉参考创作 CG 动画",
    creative: "根据上传的产品、品牌与参考资料创作广告",
    shortDramaCommerce: "根据上传的商品与参考素材创作短剧带货视频",
    musicFilm: "根据上传的歌曲与歌词创作 MV",
    existing: "整理上传的剧本与参考素材，在保留原有内容的基础上继续创作",
  };
  const subject = brief.subject.trim() || defaultSubjects[kind];
  const message = `${currentLane.value.promptPrefix} ${subject}${isMusic && musicAttachments.value.length ? "\n以附件为创作依据。若附有 littoMusicAnalysis 报告，使用其中真实计算的时长、节拍、旋律候选和 cutPlan 帧剪点；musicLyrics 包含原歌词、转写时间戳和人工校正。以校正后的 cues 为逐句依据，未校准结果标为自动识别待复核。场次与镜头规划明确对应歌曲秒数和剪点帧号。没有分析报告才用可用的 ffprobe 读取时长。无法读取的信息明确说明，不编造听感、歌词或节拍。" : ""}\n开始前只追问必要的缺失信息，最多 4 个问题。`;
  readingMusicFiles.value = true;
  try {
    const reports = isMusic ? await musicAnalysisRef.value?.buildAttachments() ?? [] : [];
    const attachments = isMusic ? [...musicAttachments.value, ...reports] : [...(["shortDramaCommerce", "creative"].includes(kind) ? productImages.value : []), ...sourceFiles.value.flat()];
    if (!accounts && !workspaceDirectory.value) {
      workspaceDirectory.value = (await relocationPicker.value?.chooseDirectory()) ?? "";
      if (!workspaceDirectory.value) return;
    }
    const storyBrief = newStoryProject().brief;
    storyBrief.kind = kind === "creative" ? "adfilm" : kind === "existing" ? "story" : kind;
    storyBrief.idea = subject;
    if (kind === "serial") storyBrief.serialFormat = "short";
    if (kind === "creative") storyBrief.duration = 15;
    if (kind === "shortDramaCommerce") storyBrief.duration = 30;
    await createProject(true, message, attachments, storyBrief);
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : "创作准备失败");
  } finally {
    readingMusicFiles.value = false;
  }
}
const projectSummaries = ref<Record<string, { count: number; generated: number; preview?: CanvasShot; error?: string }>>({});
watch(
  () => projectList.value.map((item) => item.directory),
  async (directories, _previous, onCleanup) => {
    let active = true;
    onCleanup(() => {
      active = false;
    });
    // ACT: 项目和画布逐个读取，避免列表同时发起大量磁盘请求；大列表可改为按可见项目加载。
    for (const directory of directories) {
      try {
        const files = useWorkspaceFiles(directory);
        const { entries } = await files.list();
        if (!active) return;
        const shots: CanvasShot[] = [];
        for (const entry of entries) {
          if (entry.type !== "file" || !entry.name.endsWith(".json")) continue;
          if (!(await isCanvasFile(files, entry.path))) continue;
          const canvas = await files.readJson<unknown>(entry.path);
          if (canvas && typeof canvas === "object" && ((canvas as { milimiliCanvas?: boolean }).milimiliCanvas === true || (canvas as { littoCanvas?: boolean }).littoCanvas === true || (canvas as { toonflowCanvas?: boolean }).toonflowCanvas === true) && "nodes" in canvas)
            shots.push(...getCanvasShots(canvas.nodes));
          if (!active) return;
        }
        projectSummaries.value[directory] = {
          count: shots.length,
          generated: shots.filter((item) => item.path).length,
          preview: shots.find((item) => item.path),
        };
      } catch {
        if (active) projectSummaries.value[directory] = { count: 0, generated: 0, error: "项目暂时无法读取" };
      }
      if (!active) return;
    }
  },
  { immediate: true },
);
</script>

<style lang="scss" scoped>
.home {
  display: grid;
  grid-template-columns: 208px minmax(0, 1fr);
  min-height: 100dvh;
  background: var(--studioPage);
  color: var(--studioInk);
  .homeRail {
    position: sticky;
    top: 0;
    height: 100dvh;
    padding: 32px 20px 24px;
    display: flex;
    flex-direction: column;
    background: var(--studioRail);
    color: var(--studioRailInk);
    .railBrand {
      display: flex;
      align-items: center;
      gap: 10px;
      justify-content: center;
      margin: 0 8px 28px;
      .railLogo {
        width: 144px;
        height: 120px;
      }
    }
    nav {
      display: grid;
      gap: 8px;
      .railLink {
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 12px 16px;
        border-radius: var(--ui-radius);
        color: var(--studioRailMuted);
        text-decoration: none;
        font-size: 14px;
        &:hover,
        &.selected {
          background: var(--studioRailHover);
          color: var(--studioRailInk);
        }
      }
    }
    .railFooter {
      margin-top: auto;
      display: grid;
      gap: 8px;
      .el-button {
        // 文字按钮悬停默认用全局浅色填充，放在深色侧栏里会变成浅底浅字，改用侧栏自己的悬停色。
        --el-fill-color-light: var(--studioRailHover);
        --el-fill-color: var(--studioRailHover);
        --el-button-hover-text-color: var(--studioRailInk);
        --el-button-active-color: var(--studioRailInk);
        justify-content: flex-start;
        width: 100%;
        min-height: 44px;
        margin: 0;
        color: var(--studioRailInk);
      }
      > span {
        margin: 24px 12px 0;
        font-size: 12px;
        color: var(--studioRailMuted);
      }
    }
  }
  .homeBody {
    min-width: 0;
  }
  .pageHeader {
    min-height: 80px;
    padding: 16px 40px;
    border-bottom: 1px solid var(--studioBorder);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    > span {
      font-size: 13px;
      color: var(--studioMuted);
    }
    .accountBar {
      display: flex;
      align-items: center;
      gap: 16px;
      .accountEmail {
        max-width: 180px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 12px;
      }
    }
  }
  .pageContent {
    max-width: 1240px;
    padding: 24px 40px 64px;
    margin: auto;
    .connectBanner {
      margin-bottom: 32px;
      background: var(--studioAttentionSoft);
      color: var(--studioAttention);
      .connectBannerBody {
        display: flex;
        align-items: center;
        gap: 16px;
        font-size: 12px;
        margin-top: 4px;
      }
    }
    .creationPanel {
      margin: 24px 0 48px;
      .creationHeading {
        margin-bottom: 24px;
        .creationTitle {
          display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; margin-bottom: 12px;
          .el-button { min-height: 42px; margin: 0; }
        }
        h1 {
          font-size: 32px;
          font-weight: 600;
          letter-spacing: -0.04em;
          margin: 0;
        }
        p {
          margin: 0;
          font-size: 14px;
          line-height: 1.7;
          color: var(--studioMuted);
        }
      }
      .promptCard {
        border: 1px solid var(--studioBorder);
        box-shadow: var(--studioShadow);
        border-radius: var(--ui-radius-large);
        :deep(.el-textarea__inner) {
          padding: 0;
          box-shadow: none;
          background: transparent;
          font-size: 15px;
          line-height: 1.8;
        }
        :deep(.el-card__footer) {
          background: var(--studioSurface);
          border-top: 1px solid var(--studioBorder);
        }
        .composerFooter {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
          flex-wrap: wrap;
          .composerHint {
            font-size: 12px;
            color: var(--studioMuted);
          }
          .sendActions {
            display: flex;
            gap: 16px;
            align-items: center;
            margin-left: auto;
            .modelSelect {
              width: 180px;
            }
            .el-button {
              min-height: 40px;
            }
          }
        }
        .workspaceHint {
          font-size: 12px;
          color: var(--studioMuted);
        }
      }
      .creationChoices {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
        margin-top: 20px;
        .creationChoice {
          display: flex;
          align-items: center;
          gap: 16px;
          padding: 24px;
          text-align: left;
          background: var(--studioSurface);
          border: 1px solid var(--studioBorder);
          border-radius: var(--ui-radius-large);
          color: var(--studioInk);
          cursor: pointer;
          > svg:first-child {
            color: var(--studioDone);
            flex-shrink: 0;
          }
          > svg:last-child {
            margin-left: auto;
            color: var(--studioMuted);
            flex-shrink: 0;
          }
          > span {
            display: grid;
            gap: 8px;
            strong {
              font-size: 17px;
              font-weight: 600;
            }
            span {
              font-size: 12px;
              line-height: 1.6;
              color: var(--studioMuted);
            }
          }
          &:hover {
            border-color: var(--studioDone);
            box-shadow: var(--studioShadow);
          }
          &:disabled {
            opacity: 0.55;
            cursor: wait;
          }
        }
      }
    }
    .projectList {
      .sectionHeader {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 16px;
        h2 {
          margin: 0;
          font-size: 18px;
          font-weight: 600;
          span {
            margin-left: 8px;
            font-size: 13px;
            color: var(--studioMuted);
          }
        }
      }
      .projectEmpty {
        padding: 40px 16px;
        margin-top: 20px;
        border: 1px dashed var(--studioBorder);
        border-radius: var(--ui-radius-large);
        text-align: center;
        color: var(--studioMuted);
        h3 {
          font-size: 14px;
          font-weight: 500;
        }
        p {
          font-size: 12px;
        }
      }
      .projectItems {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(100%, 248px), 1fr));
        gap: 20px;
        margin-top: 20px;
        .projectCard {
          position: relative;
          background: var(--studioSurface);
          border: 1px solid var(--studioBorder);
          border-radius: var(--ui-radius-large);
          overflow: hidden;
          .projectEntry {
            display: flex;
            flex-direction: column;
            width: 100%;
            border: 0;
            background: transparent;
            color: inherit;
            font: inherit;
            text-align: left;
            padding: 0;
            cursor: pointer;
            &:disabled {
              opacity: 0.55;
              cursor: wait;
            }
            .workspacePreview {
              width: 100%;
            }
            .projectInfo {
              display: grid;
              gap: 8px;
              width: 100%;
              padding: 18px 16px 40px;
              min-width: 0;
              .projectName {
                font-size: 14px;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
              }
              .projectProgress,
              .projectTime {
                font-size: 12px;
                color: var(--studioMuted);
              }
              .projectProgress {
                color: var(--studioDone);
              }
            }
          }
          .projectActions {
            position: absolute;
            right: 8px;
            bottom: 8px;
            display: flex;
            .el-button {
              width: 32px;
              height: 32px;
              margin: 0;
            }
          }
        }
        &.listView {
          grid-template-columns: minmax(0, 1fr);
          .projectCard .projectEntry {
            flex-direction: row;
            align-items: center;
            .workspacePreview {
              width: 144px;
              flex-shrink: 0;
            }
            .projectInfo {
              padding: 16px 88px 16px 20px;
            }
          }
        }
      }
    }
  }
  @media (max-width: 1100px) {
    grid-template-columns: 176px minmax(0, 1fr);
    .pageHeader {
      padding: 16px 24px;
      .accountEmail {
        display: none;
      }
    }
    .pageContent {
      padding: 24px;
      .creationPanel .creationChoices .creationChoice {
        padding: 20px 16px;
        gap: 12px;
      }
    }
  }
  @media (max-width: 760px) {
    grid-template-columns: minmax(0, 1fr);
    .homeRail {
      position: static;
      height: auto;
      padding: 16px 20px;
      flex-direction: row;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      .railBrand {
        margin: 0 auto 0 0;
      }
      nav {
        display: none;
      }
      .railFooter {
        display: flex;
        gap: 8px;
        margin: 0;
        > span {
          display: none;
        }
        .el-button {
          padding: 8px;
        }
      }
    }
    .pageHeader {
      padding: 12px 20px;
      min-height: 64px;
      > span {
        display: none;
      }
      .accountBar {
        flex-wrap: wrap;
        gap: 8px;
        justify-content: space-between;
        width: 100%;
      }
    }
    .pageContent {
      padding: 20px;
      .creationPanel {
        margin-top: 16px;
        .creationHeading h1 {
          font-size: 26px;
        }
        .creationChoices {
          grid-template-columns: minmax(0, 1fr);
        }
        .promptCard .composerFooter {
          .composerHint {
            display: none;
          }
          .sendActions {
            gap: 8px;
            flex-wrap: wrap;
            .modelSelect {
              width: 150px;
            }
          }
        }
      }
      .projectList .projectItems.listView .projectCard .projectEntry .workspacePreview {
        width: 80px;
      }
    }
  }
}
.briefForm {
  .musicUpload {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    padding: 20px;
    border: 1px dashed var(--el-color-primary);
    border-radius: var(--ui-radius);
    background: var(--studioSurface);
    color: var(--studioInk);
    text-align: center;
    cursor: pointer;
    strong { font-size: 15px; font-weight: 600; }
    span { font-size: 12px; line-height: 1.6; color: var(--studioMuted); }
    input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
    &:hover { background: var(--el-fill-color-light); }
    &:focus-within { outline: 2px solid var(--el-color-primary); outline-offset: 3px; }
    &.uploadDisabled { opacity: 0.6; cursor: not-allowed; input { cursor: not-allowed; } }
  }
  .musicFileError { color: var(--studioAttention); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
  .musicAttachments {
    margin-bottom: 16px;
    :deep(.thumbnailItem.textAttachment) { width: 100%; padding: 0 48px 0 12px; min-height: 44px; }
    :deep(.textAttachmentButton) { min-height: 44px; font-size: 13px; }
    :deep(.removeAttachment) { opacity: 1; pointer-events: auto; width: 44px; height: 44px; top: 0; right: 0; border: none; background: transparent; svg { width: 16px; height: 16px; } }
  }
  .briefHint {
    margin: -4px 0 16px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--studioMuted);
  }
}
.briefActions { display: flex; justify-content: flex-end; }
</style>

<style lang="scss">
.el-dialog.musicBrief,
.el-dialog.sourceBrief {
  .el-dialog__body { max-height: calc(100dvh - 188px); overflow-y: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 4px; }
  .el-dialog__header { padding-bottom: 16px; }
  .el-dialog__footer { border-top: 1px solid var(--studioBorder); padding-top: 16px; }
  .el-dialog__headerbtn { width: 44px; height: 44px; }
  .musicFooter {
    align-items: center;
    gap: 8px;
    .footerHint { margin-right: auto; text-align: left; font-size: 12px; color: var(--studioMuted); }
    .el-button { min-height: 44px; margin-left: 0; }
    @media (max-width: 540px) {
      flex-wrap: wrap;
      .footerHint { flex-basis: 100%; }
      .el-button { flex: 1; }
    }
  }
}
</style>
