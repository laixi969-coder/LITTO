<template>
  <div class="mcpPanel">
    <div class="settingSection">
      <p v-if="workspaceName" class="workspaceContext"><span>当前工作区</span> <bdi>{{ workspaceName }}</bdi></p>
      <div v-if="!accounts" class="settingHeader">
        <label for="mcpEnabled">开启 MCP</label>
        <el-switch id="mcpEnabled" :modelValue="mcpSettings.enabled" :loading="saving" :disabled="!status" aria-label="开启 MCP" @change="(value) => setEnabled(value === true)" />
      </div>
      <el-alert v-if="statusError || status?.error" class="listenerError" :title="statusError || status?.error || ''" type="error" :closable="false" showIcon />
      <el-button v-if="statusError" text :icon="IconRefresh" :loading="loading" @click="refreshStatus">重试</el-button>
      <p v-else-if="!status" class="description" role="status">正在读取连接设置…</p>
      <p v-if="status && !accounts && !enabled" class="description">打开 MCP 开关后，即可复制连接指令。</p>
      <ol v-else-if="status" class="setupSteps">
        <li>
          <h3>在助手中添加 MILI MILI</h3>
          <p class="description">把连接指令粘贴到 Codex 等助手的聊天框，然后发送。</p>
          <el-button type="primary" :icon="IconCopy" :disabled="saving || !(status.stdio || status.endpoint)" @click="copySetup">复制连接指令</el-button>
        </li>
        <li v-if="!status.stdio">
          <h3>在客户端填写访问凭证</h3>
          <p v-if="accounts && enabled && !accountToken" class="description">关闭面板后无法再次查看原凭证。已配置的客户端可直接验证。若找不到原凭证，可在这里更换。</p>
          <p v-else-if="accounts && !enabled" class="description">先点「生成访问凭证」，再从这里复制到助手指定的凭证输入框。</p>
          <p v-else-if="!accounts && !accessToken" class="description">请在运行 MILI MILI 的电脑上复制访问凭证。</p>
          <p v-else class="description">收到助手提示时，把凭证粘贴到客户端的凭证框或终端的隐藏输入处。</p>
          <el-input v-if="accessToken" class="credentialField" :modelValue="accessToken" :type="credentialVisible ? 'text' : 'password'" readonly autocomplete="off" dir="ltr" aria-label="访问凭证">
            <template #append>
              <el-button :aria-pressed="credentialVisible" @click="credentialVisible = !credentialVisible">{{ credentialVisible ? "隐藏凭证" : "查看凭证" }}</el-button>
            </template>
          </el-input>
          <div class="actions">
            <el-button v-if="accessToken" :icon="IconCopy" :disabled="saving" @click="copyText(accessToken, t`访问凭证`, true)">复制访问凭证</el-button>
            <el-button v-else-if="accounts" :loading="saving" :disabled="loading || !!statusError" @click="updateCredential(true)">{{ enabled ? "更换凭证" : "生成访问凭证" }}</el-button>
            <span v-if="accountToken" class="credentialHint" role="status">请在关闭面板前复制凭证。</span>
          </div>
          <details class="authHelp">
            <summary>助手提示凭证无效或 401？</summary>
            <p v-if="accounts" class="description">云端访问凭证以 mcp_ 开头。</p>
            <p class="description">请更新客户端保存的工作区凭证并重新连接。Codex 使用 MILIMILI_MCP_TOKEN。</p>
          </details>
        </li>
        <li>
          <h3>验证连接</h3>
          <p class="description">把下面这句话发给助手。它能返回工作区目录，就表示连接成功。</p>
          <div class="verificationPrompt">
            <span>{{ verificationPrompt }}</span>
            <el-button text :icon="IconCopy" aria-label="复制验证指令" @click="copyText(verificationPrompt, t`验证指令`)">复制</el-button>
          </div>
        </li>
      </ol>
    </div>

    <details class="manualSettings">
      <summary>MCP 地址与手动配置</summary>
      <div class="manualContent">
        <section class="settingSection" aria-labelledby="mcpEndpointTitle">
          <h3 id="mcpEndpointTitle">服务地址</h3>
          <el-input :modelValue="status?.endpoint ?? ''" dir="ltr" readonly aria-label="MCP 服务地址">
            <template v-if="status?.endpoint" #append>
              <el-button :icon="IconCopy" @click="copyText(status.endpoint, t`服务地址`)">复制地址</el-button>
            </template>
          </el-input>
          <div v-if="!accounts" class="portSetting">
            <label for="mcpPort">首选本地端口</label>
            <el-input-number id="mcpPort" v-model="portDraft" :min="1" :max="65535" :precision="0" controlsPosition="right" size="small" :disabled="saving" />
            <el-button size="small" :loading="saving" :disabled="portDraft === undefined || portDraft === (status?.preferredPort ?? mcpSettings.port)" @click="savePort">保存</el-button>
          </div>
          <p v-if="!accounts && status?.port && status.port !== status.preferredPort && !status.error" class="description">首选端口已被占用，当前使用 {{ status.port }}。</p>
          <p v-if="status?.expiresAt" class="description">凭证有效期至 {{ new Date(status.expiresAt).toLocaleString() }}。更换凭证后，旧配置会失效。</p>
          <div class="actions">
            <el-button v-if="accessToken" :icon="IconCopy" :disabled="!enabled || !status?.endpoint || saving" @click="copyConfig('http')">复制 HTTP 配置</el-button>
            <el-button v-if="status?.stdio" :icon="IconTerminal2" :disabled="!enabled || saving" @click="copyConfig('stdio')">复制 stdio 配置</el-button>
            <template v-if="accounts && enabled">
              <el-button v-if="accountToken" :disabled="saving || loading || !!statusError" @click="updateCredential(true)">更换凭证</el-button>
              <el-button :disabled="saving || loading || !!statusError" @click="updateCredential(false)">撤销凭证</el-button>
            </template>
          </div>
        </section>

        <section class="settingSection" aria-labelledby="mcpConnectionTitle">
          <div class="settingHeader">
            <h3 id="mcpConnectionTitle">MILI MILI 页面</h3>
            <el-button text :icon="IconRefresh" :loading="loading" :disabled="saving" @click="refreshStatus">刷新</el-button>
          </div>
          <template v-if="status">
            <div class="connectionState">
              <span v-if="status.enabled">助手可操作 {{ status.connections.length }} 个 MILI MILI 页面</span>
              <span v-else>已关闭</span>
            </div>
            <ul v-if="status.enabled && status.connections.length" class="connectionList">
              <li v-for="connection in status.connections" :key="connection.id">
                <span>{{ connection.state.directory || "首页" }}</span>
                <small v-if="connection.state.directory">{{ connection.state.panel === "document" ? "文档" : "画布" }}</small>
              </li>
            </ul>
          </template>
          <p class="description">操作画布或文档时，请打开对应页面。</p>
        </section>

        <section class="settingSection" aria-labelledby="mcpSkillTitle">
          <h3 id="mcpSkillTitle">MILI MILI Skill</h3>
          <div class="actions">
            <el-button :icon="IconFileText" :loading="skillAction === 'view'" :disabled="!!skillAction" @click="handleSkill('view')">查看 Skill</el-button>
            <el-button :icon="IconCopy" :loading="skillAction === 'copy'" :disabled="!!skillAction" @click="handleSkill('copy')">复制</el-button>
            <el-button :icon="IconDownload" :loading="skillAction === 'download'" :disabled="!!skillAction" @click="handleSkill('download')">导出 Skill</el-button>
          </div>
        </section>
      </div>
    </details>

    <el-dialog v-model="skillVisible" title="MILI MILI Skill" width="min(760px, calc(100vw - 32px))" alignCenter appendToBody>
      <div class="skillContent"><messageMarkdown :content="skillContent" /></div>
    </el-dialog>
    <el-dialog v-model="copyVisible" :title="`复制 ${copyTitle}`" width="min(680px, calc(100vw - 32px))" alignCenter appendToBody @opened="copyInput?.select()">
      <p class="copyHint">浏览器无法自动复制，请选中文本后手动复制。{{ copyHasCredential ? "此配置包含访问凭证，请仅提供给可信的客户端。" : "" }}</p>
      <el-input ref="copyInput" :modelValue="copyContent" type="textarea" dir="ltr" :autosize="{ minRows: 8, maxRows: 18 }" readonly :aria-label="copyTitle" />
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import axios from "axios";
import { ElMessage, ElMessageBox, type InputInstance } from "element-plus";
import { t } from "@toonflow/i18n/vue";
import { IconCopy, IconDownload, IconFileText, IconRefresh, IconTerminal2 } from "@tabler/icons-vue";
import { saveSettings, settings } from "@/stores/settings";
import saveFile from "@/lib/saveFile";
import { writeClipboardText } from "@/lib/clipboard";
import { accountMcpEnabled } from "@/lib/mcpControl";
import { getMe, isAuthDisabled } from "@/lib/session";
import messageMarkdown from "@/components/messageMarkdown.vue";

type McpStatus = {
  enabled: boolean;
  connections: { id: string; state: { directory?: string; panel?: string; canvasId?: string } }[];
  endpoint: string | null;
  stdio: { command: string; args: string[] } | null;
  preferredPort: number | null;
  port: number | null;
  error: string | null;
  expiresAt?: string | null;
};

const headers = { "x-toonflow-workspace": "1" };
const accounts = !isAuthDisabled();
const account = getMe();
const workspaceName = account?.workspaces.find(workspace => workspace.id === account.workspaceId)?.name;
const props = defineProps<{ visible: boolean }>();
const accountToken = ref("");
const mcpSettings = computed(() => {
  const raw = settings.value.mcp;
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    enabled: value.enabled === true,
    token: typeof value.token === "string" ? value.token : "",
    port: typeof value.port === "number" && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535 ? value.port : 10588,
  };
});
const portDraft = ref<number | undefined>(mcpSettings.value.port);
watch(() => mcpSettings.value.port, port => { portDraft.value = port; });
const status = ref<McpStatus>();
const enabled = computed(() => accounts ? status.value?.enabled === true : mcpSettings.value.enabled);
const accessToken = computed(() => {
  if (accounts) return accountToken.value;
  return mcpSettings.value.token.length >= 32 ? mcpSettings.value.token : "";
});
const credentialVisible = ref(false);
watch(accessToken, () => { credentialVisible.value = false; });
const verificationPrompt = computed(() => t`用 milimili 查看当前工作区`);
const statusError = ref("");
const loading = ref(false);
const saving = ref(false);
const skillContent = ref("");
const skillVisible = ref(false);
const skillAction = ref<"view" | "copy" | "download" | "">("");
const copyVisible = ref(false);
const copyContent = ref("");
const copyTitle = ref("");
const copyHasCredential = ref(false);
const copyInput = ref<InputInstance>();
watch(() => props.visible, visible => {
  if (visible) void refreshStatus();
  else {
    credentialVisible.value = false;
    accountToken.value = "";
    copyContent.value = "";
    copyVisible.value = false;
  }
});

function errorMessage(error: unknown) {
  return axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || error.message : error instanceof Error ? error.message : "操作失败";
}

async function refreshStatus() {
  loading.value = true;
  statusError.value = "";
  try {
    const { data } = await axios.get<{ code: number; data: McpStatus; message?: string }>("/api/mcp/status", { headers });
    if (data.code !== 200) throw new Error(data.message || "读取 MCP 状态失败");
    if (portDraft.value === (status.value?.preferredPort ?? mcpSettings.value.port)) portDraft.value = data.data.preferredPort ?? undefined;
    status.value = data.data;
    if (accounts) {
      accountMcpEnabled.value = data.data.enabled;
      if (!data.data.enabled) accountToken.value = "";
    }
  } catch (error) {
    statusError.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function updateCredential(issue: boolean) {
  if (!status.value || statusError.value || loading.value || saving.value) return;
  saving.value = true;
  try {
    if (enabled.value) {
      const title = issue ? t`更换凭证` : t`撤销凭证`;
      try {
        await ElMessageBox.confirm("继续后，所有使用原凭证的客户端都需要重新配置。", title, { type: "warning", confirmButtonText: title, cancelButtonText: "取消" });
      } catch { return; }
      if (!props.visible) return;
    }
    if (issue) {
      const { data } = await axios.post<{ data: { token: string } }>("/api/mcp/credential/issue", {}, { headers });
      if (props.visible) accountToken.value = data.data.token;
    } else {
      await axios.delete("/api/mcp/credential/revoke", { headers });
      accountToken.value = "";
    }
    status.value.enabled = issue;
    accountMcpEnabled.value = issue;
    await refreshStatus();
  } catch (error) {
    ElMessage.error(errorMessage(error));
  } finally {
    saving.value = false;
  }
}

async function setEnabled(enabled: boolean) {
  saving.value = true;
  try {
    await saveSettings(current => {
      const raw = current.mcp;
      const mcp = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      let token = typeof mcp.token === "string" ? mcp.token : "";
      if (enabled && !token) token = Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, "0")).join("");
      return { mcp: { ...mcp, enabled, token } };
    });
    await refreshStatus();
  } catch (error) {
    ElMessage.error(errorMessage(error));
  } finally {
    saving.value = false;
  }
}

async function savePort() {
  const port = portDraft.value;
  if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
    ElMessage.error("端口必须是 1 到 65535 的整数");
    return;
  }
  saving.value = true;
  try {
    await saveSettings(current => {
      const raw = current.mcp;
      const mcp = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      return { mcp: { ...mcp, port } };
    });
    await refreshStatus();
  } catch (error) {
    ElMessage.error(errorMessage(error));
  } finally {
    saving.value = false;
  }
}

async function copySetup() {
  const connection = status.value;
  if (!connection || !(connection.stdio || connection.endpoint)) return;
  const config = connection.stdio
    ? `使用这份 stdio 配置，按当前客户端的格式写入：${JSON.stringify({ mcpServers: { milimili: connection.stdio } })}`
    : `使用 Streamable HTTP 连接 ${connection.endpoint}，用 MILIMILI_MCP_TOKEN 环境变量进行 Bearer 认证。\n若变量为空或服务返回 401，请引导我回到 MILI MILI 的「连接 AI 助手」复制当前工作区的访问凭证，只在客户端的凭证框或终端隐藏输入处填写。`;
  const instructions = [
    "请在当前客户端添加名为 milimili 的 MCP 服务，保留已有配置。",
    config,
    "若需要我信任连接或重开会话，请告诉我操作入口。",
    "接好后调用 milimiliMcp（参数 {}）验证。以后我说「用 milimili」，先调用 milimiliMcp 确认工作区，再按任务选用工具。",
  ].join("\n");
  await copyText(instructions, t`连接指令`);
}

async function copyConfig(transport: "http" | "stdio") {
  if (!status.value || !enabled.value) return;
  if (transport === "http" && (!accessToken.value || !status.value.endpoint)) return;
  const config = transport === "stdio" ? status.value.stdio : {
    ...(accounts ? { type: "http" } : {}),
    url: status.value.endpoint,
    headers: { Authorization: `Bearer ${accessToken.value}` },
  };
  if (!config) return;
  await copyText(JSON.stringify({ mcpServers: { milimili: config } }, null, 2), "MCP 配置", transport === "http");
}

async function copyText(content: string, title: string, hasCredential = false) {
  try {
    await writeClipboardText(content);
    ElMessage.success(`${title}已复制`);
    return;
  } catch {
    // ACT: HTTP 页面或剪贴板权限受限时保留手动复制入口。
  }
  if (!props.visible) return;
  copyContent.value = content;
  copyTitle.value = title;
  copyHasCredential.value = hasCredential;
  copyVisible.value = true;
}

async function handleSkill(action: "view" | "copy" | "download") {
  skillAction.value = action;
  try {
    const readSkill = () => axios.get<Blob>("/api/mcp/skill", { headers, responseType: "blob" }).then(({ data }) => data);
    if (action === "download") {
      await saveFile(readSkill, "SKILL.md");
      return;
    }
    skillContent.value ||= await (await readSkill()).text();
    if (action === "view") skillVisible.value = true;
    else await copyText(skillContent.value, "Skill");
  } catch (error) {
    ElMessage.error(errorMessage(error));
  } finally {
    skillAction.value = "";
  }
}

onMounted(refreshStatus);
</script>

<style lang="scss" scoped>
.mcpPanel {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding: 0 4px 8px;

  .manualSettings {
    > summary {
      width: fit-content;
      color: var(--el-text-color-regular);
      font-size: 13px;
      cursor: pointer;
    }

    .manualContent {
      display: grid;
      gap: 20px;
      margin-top: 16px;
    }
  }

  .settingSection {
    min-width: 0;

    .workspaceContext {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5em;
      margin: 0;
      font-size: 13px;
      overflow-wrap: anywhere;

      span { color: var(--el-text-color-regular); }
      bdi { font-weight: 600; }
    }

    h3 {
      margin: 0 0 12px;
      color: var(--el-text-color-primary);
      font-size: 14px;
      font-weight: 600;
    }

    .settingHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;

      h3 { margin: 0; }
    }

    .description {
      margin: 6px 0 0;
      color: var(--el-text-color-regular);
      font-size: 13px;
      line-height: 1.6;
    }

    .setupSteps {
      display: grid;
      gap: 20px;
      margin: 16px 0 0;
      padding-inline-start: 1.6em;

      > li {
        min-width: 0;
        padding-inline-start: 4px;

        &::marker { color: var(--el-color-primary); font-weight: 600; }
        h3 { margin: 0; line-height: 1.5; }
        > .el-button, .actions, .verificationPrompt { margin-top: 8px; }

        .authHelp {
          margin-top: 8px;
          font-size: 13px;
          overflow-wrap: anywhere;

          > summary { width: fit-content; cursor: pointer; }
        }

        .credentialField { display: flex; max-width: 34rem; margin-top: 8px; }
        .credentialHint { color: var(--el-text-color-regular); font-size: 12px; }
        .verificationPrompt {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          width: fit-content;
          max-width: 100%;
          box-sizing: border-box;
          padding-inline: 10px 2px;
          border: 1px solid var(--el-border-color-light);
          border-radius: var(--el-border-radius-base);
          font-size: 13px;
          overflow-wrap: anywhere;

          .el-button { flex-shrink: 0; }
        }
      }
    }

    .portSetting {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;

      .el-input-number { width: 120px; }
    }

    .el-input + .portSetting { margin-top: 12px; }

    .listenerError { margin-top: 8px; }

    .connectionState, .actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
      font-size: 13px;

      .el-button { margin-left: 0; }
    }

    .connectionList {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 0;
      margin: 12px 0 0;
      list-style: none;

      li {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        font-size: 12px;
        overflow-wrap: anywhere;

        small { flex-shrink: 0; color: var(--el-text-color-secondary); }
      }
    }
  }
}

.skillContent {
  max-height: 65vh;
  overflow: auto;
}

.copyHint {
  margin: 0 0 12px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.6;
}
</style>
