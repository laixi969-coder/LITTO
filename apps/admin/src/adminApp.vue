<template>
  <el-config-provider :locale="elementLocales[locale]">
    <template v-if="state === 'ready'">
      <adminPage />
      <connectModel v-if="getMe()?.modelAccess.canManage" />
    </template>
    <main v-else class="adminAccess">
      <h1>MILI MILI 管理后台</h1>
      <p v-if="state === 'loading'" role="status">正在检查管理权限…</p>
      <p v-if="message" role="alert">{{ message }}</p>
      <form v-if="state === 'login'" @submit.prevent="signIn">
        <label>管理员邮箱<input v-model.trim="email" type="email" autocomplete="username" required /></label>
        <label>密码<input v-model="password" type="password" autocomplete="current-password" required /></label>
        <el-button type="primary" nativeType="submit" :loading="busy">登录后台</el-button>
      </form>
      <el-button v-if="state === 'denied'" :loading="busy" @click="switchAccount">退出并切换账号</el-button>
      <el-button v-if="state === 'error'" @click="checkSession">重试</el-button>
    </main>
  </el-config-provider>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onMounted, ref } from "vue";
import { elementLocales } from "@toonflow/i18n/elementPlus";
import { locale } from "@toonflow/i18n/vue";
import { getMe, isAuthDisabled, loadMe, logout, verifyPassword } from "@toonflow/web/session";
import { loadSettings } from "@toonflow/web/settings";

const adminPage = defineAsyncComponent(() => import("./index.vue"));
const connectModel = defineAsyncComponent(() => import("@toonflow/web/connectModel"));
const state = ref<"loading" | "login" | "denied" | "ready" | "error">("loading");
const message = ref("");
const email = ref("");
const password = ref("");
const busy = ref(false);

async function checkSession() {
  state.value = "loading";
  message.value = "";
  try {
    const account = await loadMe(true);
    if (isAuthDisabled()) throw new Error("后台需要连接已启用账号认证的业务服务。");
    if (!account) { state.value = "login"; return; }
    if (!account.user.isAdmin || account.desktopShare) {
      state.value = "denied";
      message.value = "当前账号无法进入平台管理后台。";
      return;
    }
    await loadSettings();
    state.value = "ready";
  } catch (cause) {
    state.value = "error";
    message.value = cause instanceof Error ? cause.message : "读取后台设置失败";
  }
}
async function signIn() {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  try {
    await verifyPassword(email.value, password.value);
    password.value = "";
    await checkSession();
  } catch (cause) { message.value = cause instanceof Error ? cause.message : "登录失败"; }
  finally { busy.value = false; }
}
async function switchAccount() {
  busy.value = true;
  try { await logout(); }
  catch (cause) { message.value = cause instanceof Error ? cause.message : "退出失败"; }
  finally { busy.value = false; }
}
onMounted(checkSession);
</script>

<style lang="scss">
html { background: var(--studioPage); }
.adminAccess {
  max-width: 440px;
  margin: 12vh auto;
  padding: 32px;
  color: var(--studioInk);
  background: var(--studioSurface);
  border: 1px solid var(--studioBorder);
  border-radius: var(--ui-radius);
  h1 { margin: 0 0 24px; font-size: 22px; }
  form, label { display: grid; gap: 8px; }
  form { gap: 18px; }
  input { padding: 10px; font: inherit; border: 1px solid var(--studioBorder); border-radius: 4px; }
  [role="alert"] { color: var(--studioAttention); }
}
</style>
