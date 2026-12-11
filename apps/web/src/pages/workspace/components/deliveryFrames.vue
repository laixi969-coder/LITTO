<template>
  <video ref="player" class="renderPlayer" :src="src" controls preload="metadata" />
  <details class="deliveryFrames" @toggle="toggle">
    <summary>抽帧检查构图与烧录字幕</summary>
    <template v-if="opened">
      <video hidden muted playsinline preload="auto" :src="src" @loadedmetadata="sample" @seeked="capture" @error="failed = true" />
      <label v-if="vertical">遮挡参考
        <select v-model="platform">
          <option value="">原画面</option>
          <option v-for="(_, name) in safeInsets" :key="name" :value="name">{{ name }}</option>
        </select>
      </label>
      <p v-if="failed" role="alert">抽帧失败，可关闭后重试或在播放器内逐段查看。</p>
      <p v-else-if="completed < 6" role="status">正在读取成片画面…</p>
      <div ref="strip" class="frameStrip">
        <button v-for="(time, index) in times" :key="index" type="button" :disabled="index >= completed" @click="seek(time)">
          <span class="frameImage"><canvas></canvas><i v-if="vertical && platform" aria-hidden="true" :style="{ inset: safeInsets[platform] }"></i></span>
          {{ time.toFixed(2) }} 秒
        </button>
      </div>
    </template>
  </details>
</template>

<script setup lang="ts">
import { nextTick, ref } from "vue";

defineProps<{ src: string }>();
const player = ref<HTMLVideoElement>();
// 手机界面遮挡估算取自 ffmpeg-skill/scripts/_platforms.py；只在 9:16 审片缩略图上绘制。
const safeInsets = { TikTok: "12.5% 17% 22% 6%", Reels: "13% 17% 22% 6%", Shorts: "15% 15% 22% 5%" };
const platform = ref<keyof typeof safeInsets | "">("");
const strip = ref<HTMLDivElement>();
const opened = ref(false), failed = ref(false), vertical = ref(false);
const times = ref<number[]>([]), completed = ref(0);

function seek(time: number) {
  if (player.value) {
    player.value.pause();
    player.value.currentTime = time;
  }
}

function toggle(event: Event) {
  opened.value = (event.currentTarget as HTMLDetailsElement).open;
  completed.value = 0;
  times.value = [];
  failed.value = false;
  vertical.value = false;
}

async function sample(event: Event) {
  const video = event.currentTarget as HTMLVideoElement;
  if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
    failed.value = true;
    return;
  }
  vertical.value = Math.abs(video.videoWidth / video.videoHeight - 9 / 16) < 0.005;
  times.value = Array.from({ length: 6 }, (_, index) => video.duration * (index + 0.5) / 6);
  await nextTick();
  if (video.isConnected && opened.value) video.currentTime = times.value[0]!;
}

function capture(event: Event) {
  const video = event.currentTarget as HTMLVideoElement;
  const canvas = strip.value?.querySelectorAll("canvas")[completed.value];
  const context = canvas?.getContext("2d");
  if (!canvas || !context || video.readyState < 2) { failed.value = true; return; }
  const scale = Math.min(1, 320 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  completed.value++;
  const next = times.value[completed.value];
  if (next !== undefined) video.currentTime = next;
}
</script>

<style scoped lang="scss">
.renderPlayer { width: 100%; max-height: 420px; background: black; }
.deliveryFrames {
  .frameStrip {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 110px), 1fr)); gap: 8px; margin-top: 8px;
    button { min-width: 0; padding: 4px; }
    .frameImage {
      display: block; position: relative; overflow: hidden;
      canvas { display: block; width: 100%; }
      i { position: absolute; border: 1px dashed white; box-shadow: 0 0 0 300px rgb(0 0 0 / 45%); pointer-events: none; }
    }
  }
}
</style>
