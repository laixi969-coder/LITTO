<template>
  <section class="productionEdit" :aria-busy="busy">
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="message" role="status">{{ message }}</p>
    <fieldset :disabled="busy">
      <div class="editFields">
        <label>序列<select v-model="sequenceId"><option v-for="item in sequences" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
        <button type="button" @click="run(load)">刷新时间线</button>
        <button type="button" :disabled="!edit?.historyDepth" @click="run(() => history('undo'))">撤销</button>
        <button type="button" :disabled="!edit?.futureDepth" @click="run(() => history('redo'))">重做</button>
      </div>
      <template v-if="edit">
        <details v-if="adPlan?.readiness.required" class="adPlan">
          <summary>整片创意与视觉定标 · {{ adPlan.readiness.ready ? '样镜已定标' : '等待样镜检查与采用' }}</summary>
          <template v-if="adPlan.sequence.adDirection">
            <p>{{ adPlan.sequence.adDirection.concept }}</p>
            <p>观众感受：{{ adPlan.sequence.adDirection.audienceFeeling }} · 产品作用：{{ adPlan.sequence.adDirection.productRole }}</p>
            <p>结尾记忆：{{ adPlan.sequence.adDirection.brandRecall }}</p>
            <ol><li v-for="beat in adPlan.sequence.adDirection.emotionalArc" :key="beat.id">{{ beat.emotion }}：{{ beat.visibleAction }}；{{ beat.productBeat }}</li></ol>
            <p v-for="(value, key) in adPlan.sequence.adDirection.visualRules" :key="key">{{ visualLabels[key] || key }}：{{ value }}</p>
            <p>剪辑：{{ adPlan.sequence.adDirection.editRhythm }}</p>
            <p>声音：{{ adPlan.sequence.adDirection.soundDesign }}</p>
            <ul><li v-for="pilot in adPlan.readiness.pilots" :key="pilot.key">{{ pilot.purpose }}：{{ pilot.reason }}</li></ul>
          </template>
          <p v-else>请在对话中确定广告创意，助手会保存方案并安排先行样镜。</p>
          <details v-for="(study, id) in adPlan.sequence.referenceStudies" :key="id">
            <summary>{{ references.find(item => item.id === id)?.name || '参考片观察' }} · {{ study.timestamps.length }} 个样本</summary>
            <p>仅分析所列画面，未试听声音。</p>
            <p v-for="(observation, index) in study.observations" :key="index">{{ study.timestamps[observation.frameIndex] }} 秒：{{ observation.composition }}；{{ observation.color }}；{{ observation.light }}；{{ observation.action }}；{{ observation.product }}；{{ observation.cut }}</p>
            <p>可借鉴：{{ study.borrow.join('；') }}</p><p>不照搬：{{ study.avoidCopying.join('；') }}</p>
            <p>未确认：{{ study.unknowns.join('；') }}</p>
          </details>
        </details>
        <details>
          <summary>整片调色</summary>
          <div class="editFields">
            <label>曝光（档）<input v-model.number="grade.exposureStops" type="number" min="-4" max="4" step="0.1" /></label>
            <label>色温偏移<input v-model.number="grade.temperature" type="number" min="-100" max="100" step="1" /></label>
            <label>饱和度<input v-model.number="grade.saturation" type="number" min="0" max="3" step="0.05" /></label>
            <label>对比度<input v-model.number="grade.contrast" type="number" min="0.5" max="2" step="0.05" /></label>
            <button type="button" @click="run(saveGrade)">保存调色并用于下次导出</button>
          </div>
          <p>对照样镜检查产品本色、肤色和邻镜光色。保存后重新导出，使用下方真实文件比较；素材播放器显示原片。</p>
        </details>
        <h3>素材使用区间</h3>
        <p>入出点为原素材秒数。保留首尾余量可用于动作匹配和声音桥，编辑不改变已采用源文件。</p>
        <div class="clipList">
          <article v-for="clip in videoClips" :key="clip.id">
            <strong>{{ clip.label || '视频片段' }} · {{ clip.duration.toFixed(2) }} 秒</strong>
            <video v-if="clip.source.media" :src="url(clip.source.media.url)" controls preload="metadata" />
            <div class="editFields">
              <label>素材入点<input v-model.number="ranges[clip.id].in" type="number" min="0" step="0.04" /></label>
              <label>素材出点<input v-model.number="ranges[clip.id].out" type="number" min="0" step="0.04" /></label>
              <button type="button" @click="run(() => trim(clip))">保存区间并顺排</button>
            </div>
          </article>
        </div>
        <h3>接缝与声音</h3>
        <label>相邻片段<select v-model="rightId"><option value="">选择接缝</option><option v-for="(clip, index) in videoClips.slice(1)" :key="clip.id" :value="clip.id">{{ videoClips[index].label }} → {{ clip.label }}</option></select></label>
        <template v-if="pair">
          <div class="editFields">
            <label>画面连接<select v-model="transition"><option value="cut">硬切</option><option value="dissolve">溶解</option><option value="fade_black">淡黑</option></select></label>
            <label>转场秒数<input v-model.number="transitionDuration" type="number" min="0" max="10" step="0.1" /></label>
            <button type="button" @click="run(setTransition)">应用画面连接</button>
            <button type="button" @click="run(suggest)">分析剪点候选</button>
            <button type="button" @click="run(previewCut)">生成接缝声画预览</button>
          </div>
          <p v-if="suggestionNote">{{ suggestionNote }}</p>
          <ul><li v-for="(candidate, index) in candidates" :key="index">候选 {{ index + 1 }}：前镜出点 {{ candidate.sourceOut.toFixed(2) }}s，后镜入点 {{ candidate.sourceIn.toFixed(2) }}s <button type="button" @click="run(() => useCut(candidate))">应用并预览</button></li></ul>
          <div class="editFields">
            <label>声音连接<select v-model="soundMode"><option value="jCut">后镜声音提前进入（J-cut）</option><option value="lCut">前镜声音延续（L-cut）</option><option value="crossfade">环境声交叉淡化</option><option value="none">恢复与画面同步</option></select></label>
            <label>声音桥秒数<input v-model.number="soundDuration" type="number" min="0" max="3" step="0.05" /></label>
            <button type="button" @click="run(bridge)">应用声音桥</button>
          </div>
          <p>声音桥会重设这两个片段的原生音轨区间并保持关联。交叉淡化适合环境声；混合音轨不会自动分离对白。请听音确认没有截字或重叠说话。</p>
          <video v-if="preview" class="seamPreview" :src="url(preview.url)" controls autoplay />
        </template>
        <details>
          <summary>独立声音素材</summary>
          <div class="editFields">
            <label>素材<select v-model="audioMediaId"><option value="">选择已导入音频</option><option v-for="item in references.filter(item => item.kind === 'audio')" :key="item.id" :value="item.mediaId">{{ item.name }}</option></select></label>
            <label>用途<select v-model="audioRole"><option value="dialogue">对白</option><option value="narration">旁白</option><option value="sfx">环境与音效</option><option value="music">音乐</option></select></label>
            <label v-if="audioRole === 'dialogue'">对应台词<select v-model="dialogueKey"><option value="">选择当前剪辑中的画外对白</option><option v-for="line in dialogueWindows" :key="line.key" :value="line.key">{{ line.start }} 秒 · {{ line.text }}</option></select></label>
            <template v-else>
              <label>时间线起点<input v-model.number="audioStart" type="number" min="0" step="0.1" /></label>
              <label>使用时长<input v-model.number="audioDuration" type="number" min="0.1" step="0.1" /></label>
            </template>
            <button type="button" :disabled="!audioMediaId || (audioRole === 'dialogue' && !selectedDialogue)" @click="run(addAudio)">加入声音轨</button>
            <p v-if="audioRole === 'dialogue' && !dialogueWindows.length">可见人物说话请使用“配音与口型”。画外对白需先在镜头中安排台词窗口。</p>
          </div>
        </details>
        <details>
          <summary>声音轨音量与淡化</summary>
          <article v-for="clip in audioClips" :key="clip.id">
            <strong>{{ clip.label || '声音片段' }}{{ clip.linkedClipId ? ' · 随镜头移动' : ' · 独立时间位置' }}</strong>
            <div class="editFields">
              <label>音量（dB）<input v-model.number="clip.gainDb" type="number" min="-60" max="24" /></label>
              <label>淡入（秒）<input v-model.number="clip.fadeIn" type="number" min="0" :max="clip.duration" step="0.05" /></label>
              <label>淡出（秒）<input v-model.number="clip.fadeOut" type="number" min="0" :max="clip.duration" step="0.05" /></label>
              <button type="button" @click="run(() => ops([{ type: 'set_gain', id: clip.id, gainDb: clip.gainDb, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut }]))">保存声音</button>
              <button type="button" @click="run(() => ops([{ type: 'delete_clip', id: clip.id }]))">移除声音片段</button>
            </div>
          </article>
        </details>
        <details>
          <summary>多镜视频分段</summary>
          <p>选择已有视频，将真实区间映射到镜头。本操作替换主轨排片及其关联声音，可撤销；不会自动批准镜头。独立音乐保留。</p>
          <label>视频素材<select v-model="segmentMediaId"><option value="">选择素材</option><option v-for="item in videoMedia" :key="item.id" :value="item.id">{{ item.name }}</option></select></label>
          <div v-for="(segment, index) in segments" :key="index" class="editFields">
            <label>镜头<select v-model="segment.shotId"><option v-for="shot in shots.filter(item => item.sequenceId === sequenceId)" :key="shot.id" :value="shot.id">{{ shot.title }}</option></select></label>
            <label>入点<input v-model.number="segment.in" type="number" min="0" step="0.04" /></label>
            <label>出点<input v-model.number="segment.out" type="number" min="0" step="0.04" /></label>
            <button type="button" @click="segments.splice(index, 1)">移除此段</button>
          </div>
          <button type="button" @click="segments.push({ shotId: '', in: 0, out: 1 })">添加区间</button>
          <button type="button" :disabled="!segments.length || !segmentMediaId" @click="run(mapSegments)">映射并替换主轨</button>
        </details>
        <h3>导出成片</h3>
        <div class="editFields">
          <label>尺寸<select v-model="exportSize"><option value="source">沿用首个主轨素材</option><option value="1920x1080">1920×1080</option><option value="1080x1920">1080×1920</option></select></label>
          <button type="button" @click="run(() => render(true))">导出粗剪预览</button>
          <button type="button" @click="run(() => render(false))">导出定稿</button>
          <button type="button" @click="run(loadRenders)">刷新导出状态</button>
        </div>
        <p>先预览接缝并调整剪点或声音，准备交付时导出定稿。粗剪用于看片调整；定稿导出后再检测最终文件并完整看听验收。</p>
        <article v-for="item in renders" :key="item.id" class="finalReview">
          <p>{{ item.draft ? '粗剪预览' : '定稿导出' }} · {{ item.status === 'SUCCEEDED' ? '文件已生成' : item.status }} · {{ item.draft ? '待剪辑与看听' : qualityLabels[item.quality?.status] || '未验收' }} <span v-if="item.error">{{ item.error }}</span></p>
          <template v-if="item.media">
            <deliveryFrames :key="item.media.id" :src="url(item.media.url)" />
            <div class="editFields">
              <button type="button" @click="run(() => download(item))">{{ item.draft ? '下载粗剪' : '下载 / 另存成片' }}</button>
              <button type="button" @click="run(() => publish(item))">{{ published.has(item.id) ? '定位画布视频' : '放到画布' }}</button>
            </div>
            <p v-if="publishErrors[item.id]" role="alert">{{ publishErrors[item.id] }}（文件已导出，可直接下载或重试放到画布）</p>
            <button v-if="!item.draft" type="button" @click="run(() => analyzeQuality(item.id))">检测成片规格、响度与声音接缝</button>
            <p v-if="item.quality?.delivery">
              实测 {{ item.quality.delivery.width }}×{{ item.quality.delivery.height }} · {{ item.quality.delivery.frameRate?.toFixed(2) ?? '未知' }} fps · {{ item.quality.duration.toFixed(2) }} 秒
              <template v-if="item.quality.hasAudio">
                · 综合响度 {{ item.quality.delivery.integratedLufs == null ? '低于测量门限' : item.quality.delivery.integratedLufs + ' LUFS' }}
                <template v-if="item.quality.delivery.targetLufs != null">（目标 {{ item.quality.delivery.targetLufs }} LUFS）</template>
                · 真峰值 {{ item.quality.delivery.truePeakDbtp == null ? '无可测峰值' : item.quality.delivery.truePeakDbtp + ' dBTP' }}
              </template>
              <template v-else> · 无音轨</template>
            </p>
            <details v-if="!item.draft && item.quality?.musicAlignment">
              <summary>原曲对齐检测</summary>
              <p>区间显示成片是否有音轨，采样点显示原曲波形的比对结果。可逐点复听，再记录最终验收。</p>
              <ul>
                <li v-for="(range, index) in item.quality.musicAlignment.ranges" :key="index">
                  成片 {{ range.start.toFixed(3) }}–{{ range.end.toFixed(3) }} 秒 · {{ musicCoverageLabels[range.status] }}
                </li>
              </ul>
              <ul>
                <li v-for="(sample, index) in item.quality.musicAlignment.windows" :key="index">
                  <button type="button" @click="run(() => replayRender($event, sample.time))">复听成片 {{ sample.time.toFixed(3) }} 秒</button>
                  {{ sample.sourceLabel || "原曲" }} {{ sample.sourceTime.toFixed(3) }} 秒 · {{ musicOffsetLabel(sample) }}<span v-if="sample.reason">（{{ sample.reason }}）</span>
                </li>
              </ul>
            </details>
            <details v-if="!item.draft && item.quality?.speechAlignment?.lines?.length">
              <summary>对白与旁白逐句检测</summary>
              <p>逐句比较成片与对照声音的波形。镜头原声可能包含配乐，波形对齐时仍需复听每个字。口型和混音听感须播放成片确认。</p>
              <ul>
                <li v-for="(line, index) in item.quality.speechAlignment.lines" :key="index">
                  <strong>{{ line.shotTitle || line.shotId }} · 第 {{ line.lineIndex + 1 }} 句<span v-if="line.speaker"> · {{ line.speaker }}</span></strong>
                  <p>{{ line.text }}</p>
                  <p>对照来源 · {{ speechReferenceLabels[line.referenceKind] || (line.referenceKind === null ? '无可用对照声音' : '历史记录未标注') }}</p>
                  <button v-if="line.time != null" type="button" @click="run(() => replayRender($event, line.time, line.offsetMs))">复听第 {{ line.lineIndex + 1 }} 句</button>
                  <span v-if="line.time != null">预计 {{ line.time.toFixed(3) }}<template v-if="line.end != null">–{{ line.end.toFixed(3) }}</template> 秒</span>
                  <span v-else-if="line.end != null">预计结束于 {{ line.end.toFixed(3) }} 秒</span>
                  <span v-else>预期时间未知</span>
                  · {{ speechOffsetLabel(line) }}
                  <span v-if="line.missingStart"> · {{ line.referenceKind === 'recording' ? '缺句首' : '声音区间开头缺失' }}</span><span v-if="line.missingEnd"> · {{ line.referenceKind === 'recording' ? '缺句尾' : '声音区间末尾缺失' }}</span><span v-if="line.reason"> · {{ line.reason }}</span>
                </li>
              </ul>
            </details>
            <details v-if="item.quality?.advertising">
              <summary>广告表达抽帧审片</summary>
              <p>覆盖 {{ item.quality.advertising.timestamps.length }} 个样本；{{ item.quality.advertising.omittedCuts }} 个切点未专项采样。声音需完整试听。</p>
              <p v-for="field in adQualityFields" :key="field[0]">{{ field[1] }}：{{ item.quality.advertising[field[0]].evidence.map((evidence: any) => `${evidence.frameIndex < item.quality.advertising.timestamps.length ? item.quality.advertising.timestamps[evidence.frameIndex] + " 秒" : "参考图 " + (evidence.frameIndex + 1)}：${evidence.observation}`).join('；') }}。{{ item.quality.advertising[field[0]].repair }}</p>
            </details>
            <p v-if="item.quality?.coverage === 'fileIntegrity'" role="alert">{{ item.quality.findings[0]?.message }}</p>
            <p v-else-if="item.quality?.status === 'stale' && item.quality.review?.note">此版本的验收记录 · {{ item.quality.review.note }}</p>
            <details v-else-if="!item.draft && qualityDrafts[item.id] && item.quality?.analysisId && item.quality.status !== 'stale'">
              <summary>最终声画验收</summary>
              <p>每项记录实际观察；有意静默或声音进入需解释告警，未解决则选返修。剪辑或素材改变后须重新导出。</p>
              <label v-for="field in item.quality.plan.fields" :key="field.id">{{ field.label }}<select v-model="qualityDrafts[item.id].checks[field.id]"><option value="unverified">未验证</option><option value="fail">需要返修</option><option value="pass">已检查通过</option></select></label>
              <template v-for="technique in item.quality.techniques ?? []" :key="technique.shotId + ':' + technique.id">
                <p>{{ technique.criterion }}</p>
                <template v-if="qualityDrafts[item.id].techniques[technique.shotId + ':' + technique.id]">
                  <label>技法执行<select v-model="qualityDrafts[item.id].techniques[technique.shotId + ':' + technique.id].verdict"><option value="unverified">未验证</option><option value="pass">实际检查通过</option><option value="revise">需要返修</option></select></label>
                  <label>实际时间点与看听依据<textarea v-model="qualityDrafts[item.id].techniques[technique.shotId + ':' + technique.id].note" rows="2" /></label>
                </template>
              </template>
              <template v-for="cut in item.quality.plan.cuts" :key="cut.id">
                <p>{{ cut.seconds.toFixed(3) }} 秒 · 邻镜声画交接</p>
                <p v-if="cut.pairIntent?.outgoingEnd">前镜计划落幅 · {{ cut.pairIntent.outgoingEnd }}</p>
                <p v-if="cut.pairIntent?.cutToNext">剪出意图 · {{ cut.pairIntent.cutToNext }}</p>
                <p v-if="cut.pairIntent?.incomingStart">后镜计划起幅 · {{ cut.pairIntent.incomingStart }}</p>
                <p v-if="cut.pairIntent && cut.continuity?.visual">计划画面衔接 · {{ cut.continuity.visual }}</p>
                <p v-if="cut.pairIntent && cut.continuity?.audio">计划声音衔接 · {{ cut.continuity.audio }}</p>
                <p>{{ cut.criterion }}</p>
                <label>衔接结论<select v-model="qualityDrafts[item.id].cuts[cut.id].verdict"><option value="unverified">未验证</option><option value="pass">已检查通过</option><option value="fail">需要返修</option></select></label>
                <label>动作阶段、视线方向、光色与声音的实际依据；返修注明问题和保留项<textarea v-model="qualityDrafts[item.id].cuts[cut.id].note" rows="2" /></label>
              </template>
              <label><input v-model="qualityDrafts[item.id].fullPlayback" type="checkbox" />已完整播放并试听此导出文件</label>
              <label>时间码、观察证据与复查结论<textarea v-model="qualityDrafts[item.id].note" rows="3" /></label>
              <div v-for="finding in item.quality.findings" :key="finding.id">
                <p>{{ finding.seconds === undefined ? '' : `${finding.seconds.toFixed(3)} 秒：` }}{{ finding.message }}</p>
                <label v-if="finding.severity !== 'block'">复听/复核依据（通过前必填）<textarea v-model="qualityDrafts[item.id].reasons[finding.id]" rows="2" /></label>
              </div>
              <button type="button" :disabled="!qualityDrafts[item.id].fullPlayback || item.quality.status === 'stale'" @click="run(() => saveQuality(item))">记录最终验收</button>
            </details>
          </template>
        </article>
      </template>
    </fieldset>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, onScopeDispose, ref, watch } from "vue";
import axios from "axios";
import saveFile from "@/lib/saveFile";
import deliveryFrames from "./deliveryFrames.vue";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import type { CanvasContext } from "@toonflow/tool-canvas/runtime";
import { ElMessageBox } from "element-plus";

const props = defineProps<{ directory: string; sequences: any[]; shots: any[]; references: any[]; request: (path: string, method?: string, body?: unknown) => Promise<any> }>();
const sequenceId = ref(""), edit = ref<any>(null), busy = ref(false), error = ref(""), message = ref("");
const ranges = ref<Record<string, { in: number; out: number }>>({});
const rightId = ref(""), candidates = ref<any[]>([]), suggestionNote = ref(""), preview = ref<any>(null);
const transition = ref("cut"), transitionDuration = ref(0.3), soundMode = ref("jCut"), soundDuration = ref(0.2);
const audioMediaId = ref(""), audioRole = ref("sfx"), dialogueKey = ref(""), audioStart = ref(0), audioDuration = ref(1);
const segmentMediaId = ref(""), segments = ref<{ shotId: string; in: number; out: number }[]>([]);
const exportSize = ref("source"), renders = ref<any[]>([]);
const adQualityFields = [["emotion", "情绪与创意表达"], ["product", "产品识别与结尾品牌记忆"], ["composition", "构图与视觉主次"], ["color", "整片色调、肤色与产品本色"], ["editing", "节奏、留白与邻镜连接"]];
const adPlan = ref<any>(null);
const visualLabels: Record<string, string> = { palette: "色彩", light: "用光", materials: "材质", composition: "构图", motion: "运动" };
const grade = ref({ exposureStops: 0, temperature: 0, saturation: 1, contrast: 1 });
const qualityLabels: Record<string, string> = { unverified: "未验收", fail: "需要返修", pass: "人工验收通过", stale: "版本已改变，须重新导出验收" };
const musicCoverageLabels: Record<string, string> = { covered: "音轨已覆盖", missing: "音轨缺失或覆盖不足", uncertain: "无法判断音轨覆盖" };
const speechReferenceLabels: Record<string, string> = { recording: "已采用的逐句录音", takeAudio: "已采用镜头在该区间的原声（可能含配乐）" };
const speechStatusLabels: Record<string, string> = { aligned: "波形已对齐", early: "波形提前", late: "波形延后", truncated: "声音区间被截断", uncertain: "无法判断" };
const qualityDrafts = ref<Record<string, { analysisId: string; checks: Record<string, string>; fullPlayback: boolean; note: string; techniques: Record<string, { verdict: string; note: string }>; cuts: Record<string, { verdict: string; note: string }>; reasons: Record<string, string> }>>({});
let disposed = false;
let renderTimer: ReturnType<typeof setTimeout> | undefined;
let renderLoading = false;
let renderRefreshPending = false;
const lifetime = new AbortController();
const getCanvas = inject<() => CanvasContext | undefined>("canvas");
const published = ref(new Set<string>());
const publishErrors = ref<Record<string, string>>({});
const renderCanvases = new Map<string, { context: CanvasContext; id: string }>();
onScopeDispose(() => { disposed = true; lifetime.abort(); clearTimeout(renderTimer); });
const videoClips = computed<any[]>(() => {
  const track = edit.value?.tracks.find((item: any) => item.kind === "video");
  return (edit.value?.clips ?? []).filter((clip: any) => clip.trackId === track?.id).sort((a: any, b: any) => a.start - b.start);
});
type EditDialogue = { start: number; text: string; lineIndex: number; lipSync: string; truncated?: boolean; audio?: { mediaId: string } };
const dialogueWindows = computed(() => videoClips.value.flatMap(clip => ((clip.dialogue ?? []) as EditDialogue[]).flatMap(line =>
  line.lipSync === "offscreen" && !line.truncated && (!line.audio || line.audio.mediaId === audioMediaId.value)
    ? [{ ...line, key: clip.id + ":" + line.lineIndex, clipId: clip.id, shotId: clip.shotId }] : [])));
const selectedDialogue = computed(() => dialogueWindows.value.find(line => line.key === dialogueKey.value));
watch(audioMediaId, id => {
  dialogueKey.value = "";
  const item = props.references.find(ref => ref.mediaId === id);
  if (item?.media?.duration > 0) audioDuration.value = item.media.duration;
  if (item?.media?.source === "speechReference") audioRole.value = "dialogue";
  else if (item?.media?.source === "narrationReference") audioRole.value = "narration";
  else if (item?.source === "workspace" && ["music", "sfx"].includes(item.sourceRef)) audioRole.value = item.sourceRef;
});
const audioClips = computed<any[]>(() => (edit.value?.clips ?? []).filter((clip: any) => edit.value.tracks.find((track: any) => track.id === clip.trackId)?.kind === "audio"));
const pair = computed(() => { const index = videoClips.value.findIndex(item => item.id === rightId.value); return index > 0 ? { left: videoClips.value[index - 1], right: videoClips.value[index] } : null; });
const videoMedia = computed(() => [...new Map([
  ...props.references.filter(item => item.kind === "video" && item.mediaId).map(item => ({ id: item.mediaId, name: item.name })),
  ...videoClips.value.filter(item => item.source.mime?.startsWith("video/")).map(item => ({ id: item.source.mediaId, name: item.label })),
].map(item => [item.id, item])).values()]);
const url = (value: string) => value.startsWith("/") ? `/cloud${value}` : value;
const path = () => `/sequences/${sequenceId.value}/edit`;
const pairInput = () => { if (!pair.value) throw new Error("请选择接缝"); return { leftId: pair.value.left.id, rightId: pair.value.right.id, leftMediaId: pair.value.left.source.mediaId, rightMediaId: pair.value.right.source.mediaId, expectedVersion: edit.value.version }; };
async function run(action: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true; error.value = ""; message.value = "";
  try { await action(); } catch (cause) { if (!disposed && cause !== "cancel" && cause !== "close") error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.value = false; }
}
function accept(value: any) {
  edit.value = value; candidates.value = []; suggestionNote.value = ""; preview.value = null;
  grade.value = { exposureStops: value.grade?.exposureStops ?? 0, temperature: value.grade?.temperature ?? 0, saturation: value.grade?.saturation ?? 1, contrast: value.grade?.contrast ?? 1 };
  ranges.value = Object.fromEntries(value.clips.map((clip: any) => [clip.id, { in: clip.in, out: clip.out }]));
  if (!value.clips.some((clip: any) => clip.id === rightId.value)) rightId.value = "";
}
async function load() {
  const id = sequenceId.value;
  if (!id) return;
  const [value, direction] = await Promise.all([props.request(`/sequences/${id}/edit`), props.request(`/sequences/${id}/adDirection`)]);
  if (!disposed && id === sequenceId.value) { accept(value); adPlan.value = direction; }
  await loadRenders();
}
async function ops(operations: any[]) { accept(await props.request(`${path()}/ops`, "POST", { expectedVersion: edit.value.version, ops: operations })); }
async function saveGrade() {
  await props.request(`/sequences/${sequenceId.value}/grade`, "PUT", { grade: { ...edit.value.grade, ...grade.value, lutCube: undefined }, keepLut: true, expectedVersion: edit.value.version });
  await load(); message.value = "整片调色已保存，请重新导出并比较实际文件";
}
async function history(direction: string) { accept(await props.request(`${path()}/${direction}`, "POST", {})); }
watch(() => props.sequences, values => { if (!sequenceId.value && values.length) sequenceId.value = values[0].id; }, { immediate: true });
watch(sequenceId, () => { edit.value = null; adPlan.value = null; renders.value = []; clearTimeout(renderTimer); void load().catch(cause => { if (!disposed) error.value = String(cause); }); }, { immediate: true });
watch(() => props.shots.map(shot => shot.approvedTakeId).join(","), () => { void loadRenders().catch(cause => { if (!disposed) error.value = String(cause); }); });
watch(rightId, () => { candidates.value = []; suggestionNote.value = ""; preview.value = null; transition.value = pair.value?.right.transition.type ?? "cut"; });
async function trim(clip: any) {
  if (clip.transition.type !== "cut") throw new Error("请先将该片段设为硬切，再修剪区间");
  const range = ranges.value[clip.id];
  await ops([{ type: "trim_clip", id: clip.id, in: range.in, out: range.out, start: clip.start, ripple: true }]);
}
async function suggest() { const result = await props.request(`${path()}/suggestCuts`, "POST", pairInput()); candidates.value = result.candidates; suggestionNote.value = result.note; }
async function previewCut() { preview.value = (await props.request(`${path()}/previewCut`, "POST", pairInput())).media; }
async function useCut(candidate: any) { await ops([{ type: "set_cut", ...pairInput(), sourceOut: candidate.sourceOut, sourceIn: candidate.sourceIn }]); await previewCut(); }
async function setTransition() { if (!pair.value) return; await ops([{ type: "set_transition", id: pair.value.right.id, transition: { type: transition.value, duration: transition.value === "cut" ? 0 : transitionDuration.value } }]); }
async function bridge() { accept(await props.request(`${path()}/soundBridge`, "POST", { ...pairInput(), mode: soundMode.value, duration: soundDuration.value })); await previewCut(); }
async function addAudio() {
  const role = audioRole.value;
  if (role === "narration" && !edit.value.tracks.some((item: any) => item.role === role)) await ops([{ type: "add_track", kind: "audio", role, name: "旁白" }]);
  const track = edit.value.tracks.find((item: any) => item.kind === "audio" && item.role === role && !item.locked);
  if (!track) throw new Error("该用途的声音轨不存在或已锁定");
  const clip = { trackId: track.id, type: "media", mediaId: audioMediaId.value };
  if (role === "dialogue") {
    const line = selectedDialogue.value;
    if (!line) throw new Error("请选择对应的画外对白");
    await ops([{ type: "add_clip", clip: { ...clip, shotId: line.shotId, linkedClipId: line.clipId, dialogueLineIndex: line.lineIndex, dialogueText: line.text, start: line.start, label: line.text } }]);
  } else {
    await ops([{ type: "add_clip", clip: { ...clip, start: audioStart.value, duration: audioDuration.value, fadeIn: 0.05, fadeOut: 0.05 } }]);
  }
}
async function mapSegments() {
  await ElMessageBox.confirm("将用所列区间替换当前主轨及其关联声音，独立音乐保留；可通过撤销恢复。", "替换主轨", { confirmButtonText: "替换", cancelButtonText: "取消" });
  await ops([{ type: "map_segments", mediaId: segmentMediaId.value, segments: segments.value }]);
}
async function download(item: any) {
  await saveFile(() => axios.get<Blob>(url(item.media.url), { responseType: "blob", signal: lifetime.signal }).then(result => result.data), `${item.draft ? "粗剪" : "成片"}${item.id}.mp4`);
}
async function publish(item: any, focus = true) {
  const directory = props.directory;
  const context = renderCanvases.get(item.id)?.context ?? getCanvas?.();
  if (!context) throw new Error("请先打开目标画布");
  const canvasId = renderCanvases.get(item.id)?.id ?? context.id;
  renderCanvases.set(item.id, { context, id: canvasId });
  const files = useWorkspaceFiles(directory);
  const path = `render${item.id}.mp4`;
  const { entries } = await files.list();
  lifetime.signal.throwIfAborted();
  if (!entries.some(entry => entry.path === path && entry.type === "file")) {
    const { data } = await axios.get<Blob>(url(item.media.url), { responseType: "blob", signal: lifetime.signal });
    lifetime.signal.throwIfAborted();
    if (!data.size) throw new Error("导出视频为空");
    await files.write(path, data, true, lifetime.signal);
  }
  lifetime.signal.throwIfAborted();
  const result = await context.call({ name: "publishVideo", args: { path, canvasId, label: `${item.draft ? "粗剪" : "成片"} · ${props.sequences.find(sequence => sequence.id === sequenceId.value)?.name ?? "影片"}` } }, lifetime.signal) as { node: { id: string } };
  published.value.add(item.id);
  delete publishErrors.value[item.id];
  if (focus) await context.call({ name: "fitCanvas", args: { nodeIds: [result.node.id] } }, lifetime.signal);
}
async function loadRenders() {
  const id = sequenceId.value;
  if (!id || disposed) return;
  if (renderLoading) { renderRefreshPending = true; return; }
  renderLoading = true;
  clearTimeout(renderTimer);
  try {
    const values = await props.request(`/sequences/${id}/renders`);
    if (disposed || id !== sequenceId.value) return;
    renders.value = values;
    for (const item of values) if (item.quality?.analysisId && item.quality.coverage !== "fileIntegrity" && item.quality.status !== "stale" && qualityDrafts.value[item.id]?.analysisId !== item.quality.analysisId) {
      qualityDrafts.value[item.id] = { analysisId: item.quality.analysisId, checks: Object.fromEntries(item.quality.plan.fields.map((field: any) => [field.id, "unverified"])), fullPlayback: false, note: "", cuts: Object.fromEntries(item.quality.plan.cuts.map((cut: any) => [cut.id, { verdict: "unverified", note: "" }])), techniques: Object.fromEntries((item.quality.techniques ?? []).map((technique: any) => { const prior = item.quality.review?.techniqueReview?.find((check: any) => check.shotId === technique.shotId && check.id === technique.id); return [technique.shotId + ":" + technique.id, { verdict: prior?.verdict ?? "unverified", note: prior?.note ?? "" }]; })), reasons: {} };
    }
    const latest = values.find((item: any) => item.status === "SUCCEEDED" && item.media);
    if (latest && !published.value.has(latest.id) && !publishErrors.value[latest.id]) {
      try { await publish(latest, false); }
      catch (cause) { if (!disposed) publishErrors.value[latest.id] = cause instanceof Error ? cause.message : String(cause); }
    }
  } finally {
    renderLoading = false;
    if (renderRefreshPending) {
      renderRefreshPending = false;
      await loadRenders();
    } else if (!disposed && (id !== sequenceId.value || renders.value.some(item => item.status === "RUNNING" || item.status === "QUEUED"))) {
      renderTimer = setTimeout(() => { void loadRenders().catch(cause => { if (!disposed) error.value = String(cause); }); }, 3000);
    }
  }
}
async function analyzeQuality(id: string) { await props.request(`/renders/${id}/quality/analyze`, "POST", {}); await loadRenders(); }
function offsetLabel(milliseconds: number) {
  if (milliseconds === 0) return "0 毫秒";
  return `${milliseconds > 0 ? "延后" : "提前"} ${Math.abs(milliseconds)} 毫秒`;
}
function musicOffsetLabel(sample: { status: string; offsetMs: number | null }) {
  if (sample.status === "missing") return "该时段缺少音轨";
  if (sample.status === "uncertain" || sample.offsetMs === null) return "无法判断偏移";
  if (sample.offsetMs === 0) return "对齐（0 毫秒）";
  const offset = `成片音乐${offsetLabel(sample.offsetMs)}`;
  return sample.status === "aligned" ? `${offset}（不足一帧）` : offset;
}
function speechOffsetLabel(line: { status: string; offsetMs: number | null }) {
  const status = speechStatusLabels[line.status];
  if (line.offsetMs === null) return status;
  const offset = offsetLabel(line.offsetMs);
  if (line.status === "uncertain") return `已匹配片段${line.offsetMs === 0 ? "偏移 " : ""}${offset}，整句待复听`;
  return line.status === "early" || line.status === "late" ? `波形${offset}` : `${status}（${offset}）`;
}
async function replayRender(event: MouseEvent, time: number, offsetMs: number | null = 0) {
  const player = (event.currentTarget as HTMLButtonElement).closest("article")?.querySelector("video");
  if (!player) throw new Error("未找到这份成片的播放器");
  player.currentTime = Math.max(0, time + Math.min(0, offsetMs ?? 0) / 1000);
  await player.play();
}
async function saveQuality(item: any) {
  const draft = qualityDrafts.value[item.id];
  await props.request(`/renders/${item.id}/quality/review`, "POST", { analysisId: draft.analysisId, checks: draft.checks, fullPlayback: draft.fullPlayback, note: draft.note, cutReview: item.quality.plan.cuts.map((cut: any) => ({ id: cut.id, seconds: cut.seconds, ...draft.cuts[cut.id] })), techniqueReview: (item.quality.techniques ?? []).map((technique: any) => ({ shotId: technique.shotId, id: technique.id, ...draft.techniques[technique.shotId + ":" + technique.id] })), acknowledgements: Object.entries(draft.reasons).filter(([, reason]) => reason.trim()).map(([id, reason]) => ({ id, reason })) });
  await loadRenders();
}
async function trackRender(id: string, targetSequence: string, binding?: { context: CanvasContext; id: string }) {
  if (binding) renderCanvases.set(id, binding);
  if (sequenceId.value !== targetSequence) sequenceId.value = targetSequence;
  else await loadRenders();
}
async function openSequence(id: string) { if (sequenceId.value === id) await load(); else sequenceId.value = id; }
defineExpose({ trackRender, openSequence });
async function render(draft: boolean) {
  const [width, height] = exportSize.value.split("x").map(Number);
  const context = getCanvas?.();
  const canvasId = context?.id;
  const item = await props.request(`/sequences/${sequenceId.value}/render`, "POST", { draft, ...(exportSize.value === "source" ? {} : { width, height }) });
  if (context && canvasId) renderCanvases.set(item.id, { context, id: canvasId });
  message.value = `${draft ? "正在导出粗剪预览" : "正在导出定稿"}，完成后自动展示到画布，可直接播放和下载`; await loadRenders();
}
</script>

<style scoped lang="scss">
.productionEdit {
  fieldset { border: 0; padding: 0; min-width: 0; }
  label { display: flex; flex-direction: column; gap: 6px; }
  input, select, button { min-height: 40px; padding: 8px; border: 1px solid var(--studioBorder); border-radius: var(--ui-radius); background: var(--studioSurface); color: var(--studioInk); font: inherit; }
  button { cursor: pointer; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  :is(button, input, select, summary):focus-visible { outline: 2px solid var(--studioDone); outline-offset: 2px; }
  .editFields { display: flex; gap: 12px; flex-wrap: wrap; align-items: end; margin: 12px 0; label { flex: 1; min-width: 140px; } }
  .clipList { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; article { border: 1px solid var(--studioBorder); padding: 12px; video { display: block; width: 100%; max-height: 220px; margin-top: 8px; } } }
  .seamPreview { width: 100%; max-height: 420px; background: black; }
  details { margin: 20px 0; summary { cursor: pointer; padding: 10px 0; } }
  p { line-height: 1.6; color: var(--studioMuted); }
  [role="alert"] { color: var(--studioAttention); }
}
</style>
