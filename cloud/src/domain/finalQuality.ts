import { shotDialogueMode } from "./speechPlanning.ts";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, writeFile, rm } from "@toonflow/file";
import { z } from "zod";
import type { Scope } from "../db.ts";
import { storage } from "../storage.ts";
import { probeFile, readLoudness, runCmd } from "../media-tools.ts";
import { bad, conflict, notFound, now, sha256, HttpError } from "../util.ts";
import { end, getEdit, nativeDialogueWindows, resolveClip, validateTimeline } from "./nle.ts";
import { adContext, adReadiness, isAdSequence } from "./adDirection.ts";
import { needsLipSync, requireReviewed, shotFingerprint } from "./realism.ts";
import { techniquePlan, techniqueVersion } from "@toonflow/tool-media-generation/filmTechniques";
import { checkSequence, openHighIssues } from "./continuity.ts";
import { coversSpeechRanges, finalReviewFields, hasDialogueReactions } from "@toonflow/tool-media-generation/runtime";
import { validateMusicEdit } from "./music.ts";
import { inspectMusicAlignment, musicInspectionPlan, prepareInspectionSources, readAudioIntervals } from "./musicInspection.ts";
import { inspectSpeechAlignment, speechInspectionPlan } from "./speechInspection.ts";

export function assertSpeechExport(s: Scope, sequenceId: string) {
  const edit = getEdit(s, sequenceId, false);
  const { projectId } = s.get("sequences", sequenceId)!;
  validateTimeline(s, edit);
  validateMusicEdit(s, edit);
  const active = edit.clips.filter(clip => !edit.tracks.find(track => track.id === clip.trackId)?.muted);
  const pictures = active.filter(clip => edit.tracks.find(track => track.id === clip.trackId)?.kind === "video");
  const pictureRanges = pictures.map(clip => ({ start: clip.start, end: clip.start + clip.duration }));
  checkSequence(s, sequenceId);
  for (const shot of s.list("shots", { sequenceId, projectId })) {
    const lines = shot.creativeBrief?.dialogue?.lines ?? [];
    const clips = pictures.filter(clip => clip.shotId === shot.id);
    if (lines.length && shotDialogueMode(s, shot) === "native") {
      const windows = clips.flatMap(clip => nativeDialogueWindows(s, edit, clip, lines));
      for (const index of lines.keys()) {
        const matches = windows.filter(window => window.lineIndex === index);
        const [window] = matches;
        if (matches.length !== 1 || !window.complete || !window.synced || !coversSpeechRanges([window], pictureRanges)) throw conflict("原生对白须保留一遍完整、原速的同源声音并有画面承接；画内说话时还须与说话者嘴部同步", "speech_export_blocked");
      }
    } else for (const line of lines) {
      if (!clips.some(clip => clip.in <= line.start + 0.001 && clip.in + clip.duration * clip.speed >= line.end - 0.001)) throw conflict("定稿缺少完整的既定对白画面；删除、静音或裁走镜头不能绕过对白覆盖检查", "speech_export_blocked");
    }
  }
  for (const clip of pictures) {
    const shot = clip.shotId ? s.get("shots", clip.shotId) : null;
    const source = resolveClip(s, clip);
    const media = source.mediaId ? s.get("media", source.mediaId) : null;
    if (!shot || shot.sequenceId !== sequenceId || shot.projectId !== projectId || !media || media.projectId !== projectId) throw conflict("定稿镜头或素材归属与当前序列不符", "production_export_blocked");
    // 显式静态落版沿用已检查的主帧；不能把它当运动镜头、对白或演唱的替身。
    if (clip.type === "media" && source.mime?.startsWith("image/")) {
      const hero = shot.heroKeyframeId ? s.get("keyframes", shot.heroKeyframeId) : null;
      if (hero?.status === "hero" && hero.shotId === shot.id && hero.projectId === shot.projectId && hero.mediaId === source.mediaId && !shot.creativeBrief?.dialogue?.lines?.length && !needsLipSync(shot) && !techniquePlan(shot, "video").length) {
        if (openHighIssues(s, shot.id).length) throw conflict("静态落版仍有未解决的连续性问题", "continuity_blocked");
        requireReviewed(s, "keyframe", hero);
        continue;
      }
    }
    const take = shot?.approvedTakeId ? s.get("takes", shot.approvedTakeId) : null;
    if (!take || take.status !== "approved" || take.shotId !== shot.id || take.projectId !== shot.projectId || take.mediaId !== source.mediaId || !source.mime?.startsWith("video/")) throw conflict("定稿须使用本镜头已采用且经过检查的视频；工作版本可用 draft:true 预览", "production_export_blocked");
    if (openHighIssues(s, shot.id).length) throw conflict("本序列仍有未解决的高严重度连续性问题，请先处理后导出定稿", "continuity_blocked");
    requireReviewed(s, "take", take);
    const lines = shot.creativeBrief?.dialogue?.lines ?? [];
    if (!lines.length && !needsLipSync(shot)) continue;
    if (lines.length && shotDialogueMode(s, shot) === "native") continue;
    const relevant = lines.map((line: any, lineIndex: number) => ({ ...line, lineIndex })).filter((line: any) => line.start < clip.in + clip.duration * clip.speed && line.end > clip.in);
    if (relevant.some((line: any) => line.start < clip.in - 0.001 || line.end > clip.in + clip.duration * clip.speed + 0.001)) throw conflict("定稿剪辑截断了对白，须保留完整发声区间", "speech_export_blocked");
    if (!relevant.length && lines.length) continue;
    if (shot.musicVideo?.audioMode === "sourceTrack" && !lines.length) continue; // 原曲覆盖已由 validateMusicEdit 核对，口型由 requireReviewed 核对。
    if (relevant.length && shotDialogueMode(s, shot) === "post" && relevant.every((line: any) => line.lipSync !== "visible")) {
      const complete = relevant.every((line: any) => active.some(audio => audio.linkedClipId === clip.id && audio.dialogueLineIndex === line.lineIndex && audio.dialogueText === line.text
        && edit.tracks.find(track => track.id === audio.trackId)?.kind === "audio" && audio.gainDb + (edit.tracks.find(track => track.id === audio.trackId)?.gainDb ?? 0) > -60));
      if (complete) continue;
    }
    if (clip.audioDetached || clip.gainDb + (edit.tracks.find(track => track.id === clip.trackId)?.gainDb ?? 0) <= -60) throw conflict("对白缺少当前完整声音或声音已静音；只能导出 draft:true 预览，不能作为定稿", "speech_export_blocked");
    if (shotDialogueMode(s, shot) === "post" && relevant.some((line: any) => line.lipSync === "visible")) {
      const sync = take.meta?.speechSync;
      if (sync?.assemblyId) {
        const sourceMedia = s.get("media", sync.sourceMediaId), composed = s.get("media", take.mediaId);
        if (!sync.audioMatches || sync.specFingerprint !== shotFingerprint(s, shot.id) || !sourceMedia || !composed || sourceMedia.projectId !== shot.projectId
          || sourceMedia.hash !== sync.sourceVideoHash || composed?.hash !== sync.composedHash || composed.source !== `speechAssembly:${sync.assemblyId}`
          || s.get("media", sync.referenceMediaId)?.hash !== sync.audioHash || !Array.isArray(sync.segments) || sync.segments.length !== lines.length
          || new Set(sync.segments.map((part: any) => part.lineIndex)).size !== lines.length)
          throw conflict("整镜口型来源、声音或规格已失效，不能用旧合成记录定稿", "speech_export_blocked");
        for (const [lineIndex, line] of lines.entries()) {
          const part = sync.segments.find((part: any) => part.lineIndex === lineIndex), audio = line.audio && s.get("media", line.audio.mediaId);
          if (!part || part.text !== line.text || part.start !== line.start || part.visible !== (line.lipSync === "visible")
            || part.audioMediaId !== audio?.id || audio?.projectId !== shot.projectId || audio.hash !== part.audioHash
            || !Number.isFinite(part.duration) || part.duration <= 0 || Math.abs(audio.duration - part.duration) > 0.001 || part.start + part.duration > line.end + 0.001)
            throw conflict("逐句口型记录与当前原句、时间窗口或采用声音不一致", "speech_export_blocked");
          if (!part.visible) continue;
          const job = s.get("generation_jobs", part.jobId), request = job?.parameters?.request, inputs = request?.speechSyncInputs;
          if (job?.status !== "SUCCEEDED" || job.projectId !== shot.projectId || job.kind !== "video"
            || request?.speechSegment?.assemblyId !== sync.assemblyId || request.speechSegment.lineIndex !== lineIndex
            || inputs?.assemblyId !== sync.assemblyId || inputs.lineIndex !== lineIndex || inputs.start !== part.start
            || inputs.specFingerprint !== sync.specFingerprint || inputs.sourceVideoHash !== sync.sourceVideoHash
            || inputs.audioHash !== part.audioHash || inputs.videoHash !== part.segmentHash || inputs.lineId !== part.lineId || inputs.voiceSourceKey !== part.sourceKey
            || s.get("media", part.mediaId)?.hash !== part.hash || !s.list("generation_outputs", { jobId: job.id }).some(output => output.mediaId === part.mediaId))
            throw conflict("逐句口型任务或输入输出关联已失效，不能将未处理的片段混入定稿", "speech_export_blocked");
        }
        continue;
      }
      if (!sync?.jobId || !sync.audioMatches || sync.specFingerprint !== shotFingerprint(s, shot.id)) throw conflict("后配音口型缺少当前规格与真实处理任务的检查记录，不能把混音视频当作同步定稿", "speech_export_blocked");
      const job = s.get("generation_jobs", sync.jobId);
      const inputs = job?.parameters?.request?.speechSyncInputs;
      if (job?.status !== "SUCCEEDED" || job.projectId !== shot.projectId || job.kind !== "video" || !inputs || !sync.referenceMediaId || !sync.sourceMediaId
        || inputs.audioHash !== s.get("media", sync.referenceMediaId)?.hash || inputs.videoHash !== s.get("media", sync.sourceMediaId)?.hash
        || !s.list("generation_outputs", { jobId: job.id }).some(output => output.mediaId === take.mediaId)) throw conflict("口型任务或输入输出关联已失效，旧检查记录不能用于定稿", "speech_export_blocked");
    }
  }
}

function sourceReviews(s: Scope, mediaId: string | null) {
  if (!mediaId) return [];
  return s.list("takes", { mediaId }).map(take => s.list("qc_reports", { targetType: "take", targetId: take.id }, "created_at DESC, rowid DESC")[0]).filter(Boolean);
}

export function sequenceFingerprint(s: Scope, sequenceId: string) {
  const { history, future, ...edit } = getEdit(s, sequenceId, false);
  const sources = edit.clips.map(clip => {
    const source = resolveClip(s, clip);
    const shot = clip.shotId ? s.get("shots", clip.shotId) : null;
    const depthMapId = clip.stillPan?.depthMapMediaId;
    return { source, shot, fingerprint: shot ? shotFingerprint(s, shot.id) : null, reviews: sourceReviews(s, source.mediaId).map(report => report.id),
      ...(depthMapId && { depthHash: s.get("media", depthMapId)?.hash ?? null }) };
  });
  const sequence = s.get("sequences", sequenceId);
  const projectId = sequence?.projectId;
  // 保留既有剪辑指纹格式，使历史成片仍能按原时间线复查。编码算法版本在导出缓存中另行比较。
  return createHash("sha256").update(JSON.stringify({ renderVersion: 2, ...(sources.some(item => item.shot?.techniques?.length) ? { techniqueVersion } : {}), edit, sources, ...(sequence && isAdSequence(sequence) ? { advertising: adContext(s, { sequenceId, projectId }) } : {}) })).digest("hex");
}

export function finalRenderMedia(s: Scope, render: Record<string, any>) {
  if (render.status !== "SUCCEEDED" || !render.mediaId || s.get("sequences", render.sequenceId)?.projectId !== render.projectId) return null;
  const media = s.get("media", render.mediaId);
  if (!media || media.projectId !== render.projectId || media.source !== "render" || !media.mime?.startsWith("video/")) return null;
  const manifest = render.manifest;
  if (manifest?.encoderVersion >= 4 && (!manifest.outputMediaId || !manifest.outputHash)) return null;
  if ((manifest?.outputMediaId && manifest.outputMediaId !== media.id) || (manifest?.outputHash && manifest.outputHash !== media.hash)) return null;
  const quality = manifest?.quality;
  const reviewedHash = quality?.coverage === "fileIntegrity" ? quality.expectedHash : quality?.hash;
  if ((quality?.mediaId && quality.mediaId !== media.id) || (reviewedHash && media.hash && reviewedHash !== media.hash)) return null;
  return media;
}

function renderMedia(s: Scope, id: string) {
  const render = s.get("renders", id);
  if (!render) throw notFound("render");
  if (render.manifest?.options?.draft) throw conflict("草稿导出不进入检测验收；需要验收请重新导出并省略 options.draft", "draft_render");
  const media = finalRenderMedia(s, render);
  if (!media) throw conflict("成片尚未就绪或文件与导出记录不符，请核对原文件或重新导出", "no_render");
  return { render, media };
}

function finalTechniquePlan(s: Scope, sequenceId: string) {
  const edit = getEdit(s, sequenceId, false);
  const shotIds = new Set(edit.clips.filter(clip => !edit.tracks.find(track => track.id === clip.trackId)?.muted).map(clip => clip.shotId).filter(Boolean));
  return [...shotIds].flatMap(id => {
    const shot = s.get("shots", id!);
    return shot ? (["edit", "audio", "story"] as const).flatMap(stage => techniquePlan(shot, stage).map(item => ({ shotId: id, stage, id: item.id, criterion: item.criterion, limits: item.limits }))) : [];
  });
}

export function finalReviewPlan(s: Scope, sequenceId: string) {
  const sequence = s.get("sequences", sequenceId);
  if (!sequence) throw notFound("sequence");
  const shots = s.list("shots", { sequenceId }, "ord, id");
  const edit = getEdit(s, sequenceId, false);
  const cuts = edit.tracks.filter(track => track.kind === "video" && !track.muted).flatMap(track => {
    const clips = edit.clips.filter(clip => clip.trackId === track.id).sort((a, b) => a.start - b.start);
    return clips.slice(1).map((clip, index) => {
      const left = clips[index];
      const shotIndex = shots.findIndex(item => item.id === clip.shotId);
      const shot = shots[shotIndex];
      const previous = shots[shotIndex - 1];
      const plannedPair = !!previous && previous.id === left.shotId && clip.start <= end(left) + 0.001;
      return { id: clip.id, seconds: clip.start, leftShotId: left.shotId, rightShotId: clip.shotId,
        continuity: shot?.continuity ?? null, continuityFromShotId: shot?.continuityFromShotId ?? null,
        pairIntent: plannedPair ? { outgoingEnd: previous.camera?.design?.end, cutToNext: previous.advertising?.cutToNext, incomingStart: shot.camera?.design?.start } : null,
        criterion: plannedPair
          ? "对照前镜落幅、剪出意图与后镜起幅，连播听音并记录观众实际跟随的动作、视线、形状或声音，以及后镜揭示的信息。同一事件检查重复或跳步，平行叙事按各自支线核对，时空跳跃按设计动机核对。"
          : "按时间线上这两段实际素材重新看听。记录切前发生什么、切后看到或听到什么，以及新的连接是否成立。后镜原有接戏关系仅作支线背景。" };
    });
  });
  return { fields: finalReviewFields(sequence.kind ?? "story", shots.some(needsLipSync), shots.some(shot => !!shot.musicVideo)), cuts };
}

export function finalQualityView(s: Scope, render: Record<string, any>, media = finalRenderMedia(s, render)) {
  const quality = render.manifest?.quality;
  const techniques = finalTechniquePlan(s, render.sequenceId);
  const plan = finalReviewPlan(s, render.sequenceId);
  if (!quality) return { status: "unverified", techniques, plan };
  const fingerprint = sequenceFingerprint(s, render.sequenceId);
  const stale = !media || render.manifest?.sourceFingerprint !== fingerprint || quality.mediaId !== media.id;
  const sequence = s.get("sequences", render.sequenceId);
  const adReviewRequired = sequence && isAdSequence(sequence) && (quality.advertising?.hash !== quality.hash || quality.advertising?.fingerprint !== fingerprint || !adReadiness(s, sequence.id).ready);
  const storyReviewRequired = plan.fields.some(field => quality.review?.checks?.[field.id] !== "pass")
    || plan.cuts.some(cut => !quality.review?.cutReview?.some((item: any) => item.id === cut.id && Math.abs(item.seconds - cut.seconds) < 0.001 && item.verdict === "pass" && item.note?.trim().length >= 10));
  const techniqueReviewRequired = techniques.some(item => !quality.review?.techniqueReview?.some((check: { shotId: string; id: string; verdict: string }) => check.shotId === item.shotId && check.id === item.id && check.verdict === "pass"));
  let speechReviewRequired = false;
  if (!stale && quality.status === "pass") {
    try { assertSpeechExport(s, render.sequenceId); }
    catch (error) { if (!(error instanceof HttpError)) throw error; speechReviewRequired = true; }
  }
  return { ...quality, techniques, plan, techniqueReviewRequired, speechReviewRequired, status: stale ? "stale" : (adReviewRequired || storyReviewRequired || techniqueReviewRequired || speechReviewRequired) && quality.status === "pass" ? "unverified" : quality.status };
}

export const finalReviewSchema = z.object({
  analysisId: z.string().min(1),
  fullPlayback: z.literal(true),
  cutReview: z.array(z.object({ id: z.string().min(1), seconds: z.number().finite().nonnegative(), verdict: z.enum(["pass", "fail", "unverified"]), note: z.string().trim().max(2000) }).strict()
    .refine(item => item.verdict === "unverified" || item.note.length >= 10, "切点须记录实际声画衔接或缺陷及保留项，至少10字")).max(600).default([]),
  techniqueReview: z.array(z.object({ shotId: z.string().min(1), id: z.string().min(1), verdict: z.enum(["pass", "revise", "unverified"]), note: z.string().trim().max(2000).default("") }).strict()
    .refine(item => item.verdict === "unverified" || item.note.length >= 10, "技法检查须记录至少10字的实际观察依据")).max(1440).default([]),
  checks: z.object({
    surface: z.enum(["pass", "fail", "unverified"]),
    motion: z.enum(["pass", "fail", "unverified"]),
    lighting: z.enum(["pass", "fail", "unverified"]),
    continuity: z.enum(["pass", "fail", "unverified"]),
    sound: z.enum(["pass", "fail", "unverified"]),
    narrative: z.enum(["pass", "fail", "unverified"]).default("unverified").describe("按已定作品目标检查事件、信息或关系推进，不能靠旁白补掉关键戏剧过程；非剧情作品检查其表达目标"),
    performance: z.enum(["pass", "fail", "unverified"]).default("unverified").describe("完整看片核对角色目标、触发、反应及走位，人物微动或摄影机移动不等于表演；无人镜头在 note 说明适用范围"),
    dialogueCoverage: z.enum(["pass", "fail", "unverified"]).default("unverified").describe("逐句对照采用剧本，核对真实声音、说话人及画内/画外通道；不能用字幕或旁白替代对白，无对白时说明依据"),
    lipSync: z.enum(["pass", "fail", "unverified"]).optional(),
    emotion: z.enum(["pass", "fail", "unverified"]).optional(),
    product: z.enum(["pass", "fail", "unverified"]).optional(),
    hook: z.enum(["pass", "fail", "unverified"]).optional(),
    reversal: z.enum(["pass", "fail", "unverified"]).optional(),
    productIntegration: z.enum(["pass", "fail", "unverified"]).optional(),
    composition: z.enum(["pass", "fail", "unverified"]).optional(),
    color: z.enum(["pass", "fail", "unverified"]).optional(),
    musicAlignment: z.enum(["pass", "fail", "unverified"]).optional(),
    musicProgression: z.enum(["pass", "fail", "unverified"]).optional(),
    editing: z.enum(["pass", "fail", "unverified"]).default("unverified"),
  }),
  note: z.string().trim().min(10).max(4000),
  acknowledgements: z.array(z.object({ id: z.string(), reason: z.string().trim().min(10).max(1000) })).max(300).default([]),
});

type Finding = { id: string; seconds?: number; severity: "block" | "review"; message: string };

const finalInspections = new Map<string, ReturnType<typeof inspectFinalFile>>();

/** 检测最终编码文件；信号阈值只产生复听提示，不自动给内容打分。 */
export async function inspectFinalQuality(s: Scope, id: string) {
  const { render, media } = renderMedia(s, id);
  const fingerprint = sequenceFingerprint(s, render.sequenceId);
  const key = JSON.stringify([s.workspaceId, id, media.id, media.storageKey, media.hash, render.manifest, fingerprint]);
  const pending = finalInspections.get(key);
  if (pending) return pending;
  const task = inspectFinalFile(s, id, fingerprint);
  finalInspections.set(key, task);
  try { return await task; }
  finally { if (finalInspections.get(key) === task) finalInspections.delete(key); }
}

async function inspectFinalFile(s: Scope, id: string, fingerprint: string) {
  const { render, media } = renderMedia(s, id);
  const inspectionFingerprint = createHash("sha256").update(JSON.stringify([fingerprint, render.manifest?.duration, render.manifest?.clips])).digest("hex");
  const directory = await mkdtemp(join(tmpdir(), "milimiliFinalQuality"));
  try {
    const file = join(directory, "output.mp4");
    const data = await storage.get(media.storageKey).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    const hash = data && sha256(data);
    const active = render.manifest?.quality;
    const previous = active?.coverage === "fileIntegrity" ? render.manifest.qualityBeforeFileIssue : active;
    const expectedHash = media.hash || (active?.coverage === "fileIntegrity" ? active.expectedHash : active?.hash);
    const matchesTimeline = render.manifest?.sourceFingerprint === fingerprint;
    const musicPlan = matchesTimeline ? musicInspectionPlan(s, render.sequenceId) : null;
    const speechPlan = matchesTimeline ? speechInspectionPlan(s, render.sequenceId) : null;
    function currentRender() {
      const { render: current, media: currentMedia } = renderMedia(s, id);
      if (current.sequenceId !== render.sequenceId || current.projectId !== render.projectId || currentMedia.id !== media.id || currentMedia.storageKey !== media.storageKey || currentMedia.hash !== media.hash
        || JSON.stringify(current.manifest) !== JSON.stringify(render.manifest) || sequenceFingerprint(s, render.sequenceId) !== fingerprint
        || (matchesTimeline && musicInspectionPlan(s, render.sequenceId)?.key !== musicPlan?.key)
        || (matchesTimeline && speechInspectionPlan(s, render.sequenceId)?.key !== speechPlan?.key)) throw conflict("检测期间方案、素材或验收已改变", "stale");
      return current;
    }
    function saveQuality(quality: Record<string, any>, retained?: Record<string, any>) {
      const { qualityBeforeFileIssue, ...manifest } = currentRender().manifest;
      s.update("renders", id, { manifest: { ...manifest, quality, ...(retained && { qualityBeforeFileIssue: retained }) } });
      return finalQualityView(s, s.get("renders", id)!);
    }
    function reusePrevious() {
      return active === previous ? finalQualityView(s, currentRender()) : saveQuality(previous);
    }
    if (!data || (expectedHash && expectedHash !== hash)) {
      if (active?.coverage === "fileIntegrity" && active.mediaId === media.id && active.hash === hash && active.expectedHash === expectedHash) return finalQualityView(s, currentRender());
      const finding: Finding = { id: "outputHash", severity: "block", message: data ? "成片文件内容与导出记录不符，请恢复原文件后重新检测" : "找不到已导出的成片文件，请恢复后重新检测" };
      const quality = { analysisId: randomUUID(), inspectionVersion: 3, inspectionFingerprint, mediaId: media.id, hash, expectedHash, checkedAt: now(), status: "fail", coverage: "fileIntegrity", findings: [finding], seams: [], silences: [] };
      return saveQuality(quality, previous?.mediaId === media.id ? previous : undefined);
    }
    // 旧版成片仍保留当时的实测与听审记录，不能用今天的时间线重建当时的逐句计划。
    if (!matchesTimeline && previous?.mediaId === media.id && previous.hash === hash) return reusePrevious();
    const reusable = matchesTimeline && previous?.inspectionVersion === 3 && previous.hash === hash
      && previous.mediaId === media.id && previous.inspectionFingerprint === inspectionFingerprint;
    const musicSources = musicPlan ? await prepareInspectionSources(musicPlan, directory, "music") : null;
    const speechSources = speechPlan ? await prepareInspectionSources(speechPlan, directory, "speech") : null;
    const reuseMusic = reusable && (musicPlan ? musicSources?.key && previous.musicAlignment?.key === musicSources.key : !previous.musicAlignment);
    const reuseSpeech = reusable && (speechPlan ? speechSources?.key && previous.speechAlignment?.key === speechSources.key : !previous.speechAlignment);
    if (reuseMusic && reuseSpeech && previous.delivery) {
      return reusePrevious();
    }
    await writeFile(file, data);
    const probe = await probeFile(file);
    if (!probe?.hasVideo || !probe.duration) throw bad("最终文件不可解码或没有视频");
    let audioRanges = (musicPlan || speechPlan) && probe.hasAudio ? await readAudioIntervals(file) : undefined;
    const ranges = audioRanges === undefined ? [] : audioRanges;
    const musicAlignment = reuseMusic ? previous.musicAlignment : musicPlan && musicSources ? await inspectMusicAlignment(musicPlan, file, musicSources, ranges) : undefined;
    const speechAlignment = reuseSpeech ? previous.speechAlignment : speechPlan && speechSources ? await inspectSpeechAlignment(speechPlan, file, probe.duration, speechSources, ranges) : undefined;
    if (reusable && previous.delivery) {
      // 声音对齐诊断为补充信息，旧检测的人工验收、广告审片及其 analysisId 仍然有效。
      return saveQuality({ ...previous, musicAlignment, speechAlignment });
    }
    const findings: Finding[] = [];
    for (const clip of render.manifest?.clips ?? []) {
      for (const report of sourceReviews(s, clip.mediaId)) {
        if (report.findings.some((finding: any) => finding.severity === "high")) findings.push({ id: `source${report.id}`, seconds: clip.start, severity: "block", message: "源素材仍有严重质检缺陷，请先修复或逐项复核源素材告警" });
      }
    }
    const duration = probe.duration;
    if (Math.abs(duration - Number(render.manifest?.duration ?? duration)) > 0.15) findings.push({ id: "duration", severity: "review", message: "导出时长与剪辑计划相差超过 0.15 秒，请检查截断或声音尾部" });
    const cuts = [...new Set<number>((render.manifest?.clips ?? []).map((clip: any) => Number(clip.start)).filter((t: number) => Number.isFinite(t) && t > 0 && t < duration))];
    if (cuts.length > 200) throw bad("当前接缝检测每次最多覆盖 200 个切点，请分序列检查");
    const seams: { seconds: number; beforeDb: number | null; afterDb: number | null }[] = [];
    const silences: { start: number; end: number }[] = [];
    const windows = cuts.flatMap(time => [[Math.max(0, time - 0.5), time], [time, Math.min(duration, time + 0.5)]]);
    const filters = [`[in]asplit=${windows.length + 2}[silence][meter]${windows.map((_, index) => `[level${index}]`).join("")}`,
      "[meter]loudnorm=print_format=json,anullsink",
      "[silence]silencedetect=noise=-50dB:d=0.1[out]",
      // ACT: 保留旧 -ss/-t 的末端预读包及默认 s16 混音；硬裁半秒或改成浮点混音会改变原告警。
      ...windows.map(([from, to], index) => `[level${index}]atrim=start=${from},aselect=isnan(prev_pts)+lt(prev_pts*TB\\,${to}),aformat=sample_fmts=s16:channel_layouts=mono,astats@level${index}=reset=0,anullsink`)];
    const audioArgs = ["-filter_threads", "1", "-af", filters.join(";")];
    // 一次完整解码同时取得静音区间及全部切点电平；窗口、混单声道方式和告警阈值不变。
    const decode = await runCmd("ffmpeg", ["-hide_banner", "-nostats", "-xerror", "-i", file, ...(probe.hasAudio ? audioArgs : []), "-f", "null", "-"]);
    if (decode.code !== 0) findings.push({ id: "decode", severity: "block", message: "最终文件完整解码失败" });
    let integratedLufs: number | null = null, truePeakDbtp: number | null = null;
    if (!probe.hasAudio) findings.push({ id: "noAudio", severity: "review", message: "最终文件没有音轨；有意无声需注明，不能视为听审通过" });
    else {
      // 损坏的视频可能提前终止完整解码；仅此时单独重读音轨，不能把半段统计当全片结果。
      const audio = decode.code === 0 ? decode : await runCmd("ffmpeg", ["-hide_banner", "-nostats", "-xerror", "-i", file, "-vn", ...audioArgs, "-f", "null", "-"]);
      if (audio.code !== 0) throw bad("最终文件声音检测失败");
      const measured = readLoudness(audio.err);
      integratedLufs = measured.integratedLufs;
      truePeakDbtp = measured.truePeakDb;
      let start: number | undefined;
      for (const match of audio.err.matchAll(/silence_(start|end):\s*([\d.]+)/g)) {
        if (match[1] === "start") start = Number(match[2]);
        else if (start !== undefined) { silences.push({ start, end: Number(match[2]) }); start = undefined; }
      }
      if (start !== undefined) silences.push({ start, end: duration });
      const levels = new Map<number, number | null>();
      for (const match of audio.err.matchAll(/\[astats@level(\d+) @ [^\]]+\] RMS level dB:\s*(-?[\d.]+|-inf)/g)) {
        levels.set(Number(match[1]), match[2] === "-inf" ? null : Number(match[2]));
      }
      for (const [index, [from, to]] of windows.entries()) {
        if (levels.has(index)) continue;
        if (audioRanges === undefined) audioRanges = await readAudioIntervals(file);
        if (!audioRanges || audioRanges.some(range => range.start < to && range.end > from)) throw bad("接点电平不可读");
        // 截尾或轨内空档确实没有音频帧，保留空电平，继续报告真实的缺音区间。
        levels.set(index, null);
      }
      for (const [index, t] of cuts.entries()) {
        const beforeDb = levels.get(index * 2)!;
        const afterDb = levels.get(index * 2 + 1)!;
        seams.push({ seconds: t, beforeDb, afterDb });
        // ACT: 12 dB 差或接点附近 0.25 秒低电平仅筛查突变；有意静默由听审说明，不自动填声。
        if (Math.abs((beforeDb ?? -120) - (afterDb ?? -120)) > 12) findings.push({ id: `level${index}`, seconds: t, severity: "review", message: "切点前后半秒电平差超过 12 dB，请复听音乐进入、环境声与对白" });
        if (silences.some(gap => gap.end - gap.start >= 0.25 && gap.start < t + 0.25 && gap.end > t - 0.25)) findings.push({ id: `gap${index}`, seconds: t, severity: "review", message: "切点附近存在至少 0.25 秒低于 −50 dBFS 的区间，请确认是否有意静默" });
      }
    }
    const options = render.manifest?.options;
    const targetLufs = options?.normalizeAudio && Number.isFinite(options.targetLufs) ? Number(options.targetLufs) : null;
    const delivery = { width: probe.width, height: probe.height, frameRate: probe.frameRate, integratedLufs, truePeakDbtp, targetLufs };
    const deliveryFindings: Finding[] = [];
    if (options?.width && options.height && (options.width !== probe.width || options.height !== probe.height)) {
      deliveryFindings.push({ id: "deliverySize", severity: "review", message: `要求 ${options.width}×${options.height}，成片实测 ${probe.width}×${probe.height}，请核对交付版本` });
    }
    if (render.manifest?.fps && (probe.frameRate === null || Math.abs(probe.frameRate - render.manifest.fps) > 0.01)) {
      deliveryFindings.push({ id: "deliveryFps", severity: "review", message: `时间线为 ${render.manifest.fps} fps，成片平均帧率为 ${probe.frameRate?.toFixed(2) ?? "未知"}，请核对运动节奏` });
    }
    // ACT: 1 LU 作为导出复听容差；极短或静音片段可能达不到响度门限，不能记作 0 LUFS。
    if (probe.hasAudio && targetLufs !== null && (integratedLufs === null || Math.abs(integratedLufs - targetLufs) > 1)) {
      deliveryFindings.push({ id: "deliveryLoudness", severity: "review", message: `响度目标 ${targetLufs} LUFS，成片${integratedLufs === null ? "未达到可测门限" : `实测 ${integratedLufs} LUFS`}，请复听混音` });
    }
    if (targetLufs !== null && truePeakDbtp !== null && truePeakDbtp > -1.5) {
      deliveryFindings.push({ id: "deliveryPeak", severity: "review", message: `成片真峰值 ${truePeakDbtp} dBTP，超过导出设置的 −1.5 dBTP，请复核峰值余量` });
    }
    findings.push(...deliveryFindings);
    if (reusable) {
      // 补测同一文件时保留已记录的审片依据，仅新增问题需要复核。
      const added = findings.filter(item => !previous.findings.some((prior: Finding) => prior.id === item.id));
      const status = added.some(item => item.severity === "block") ? "fail" : previous.status === "pass" ? "unverified" : previous.status;
      return saveQuality({ ...previous, delivery, musicAlignment, speechAlignment, findings: [...previous.findings, ...added],
        ...(added.length && { analysisId: randomUUID(), status }) });
    }
    const quality = { analysisId: randomUUID(), inspectionVersion: 3, inspectionFingerprint, mediaId: media.id, hash, checkedAt: now(), status: findings.some(item => item.severity === "block") ? "fail" : "unverified", coverage: "decodeAndAudioSignals", duration, hasAudio: probe.hasAudio, video: probe.video, delivery, findings, seams, silences, ...(musicAlignment && { musicAlignment }), ...(speechAlignment && { speechAlignment }) };
    return saveQuality(quality);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function reviewFinalQuality(s: Scope, id: string, input: unknown, actor: string, authorization?: string) {
  const review = finalReviewSchema.parse(input);
  const { render, media } = renderMedia(s, id);
  const quality = finalQualityView(s, render);
  if (!quality.analysisId || quality.analysisId !== review.analysisId || quality.status === "stale") throw conflict("检测记录已过期，请重新导出或检测", "stale");
  if (quality.coverage === "fileIntegrity") throw conflict("请恢复导出的原文件并重新检测后再提交人工验收", "qc_blocked");
  const techniques = finalTechniquePlan(s, render.sequenceId);
  const plan = finalReviewPlan(s, render.sequenceId);
  const cutIds = review.cutReview.map(item => item.id);
  if (new Set(cutIds).size !== cutIds.length || review.cutReview.some(item => !plan.cuts.some(cut => cut.id === item.id && Math.abs(cut.seconds - item.seconds) < 0.001))) throw bad("切点验收须对应当前导出时间线，不得重复或沿用旧时间码");
  const keys = review.techniqueReview.map(item => `${item.shotId}:${item.id}`);
  if (new Set(keys).size !== keys.length || review.techniqueReview.some(item => !techniques.some(required => required.shotId === item.shotId && required.id === item.id))) throw bad("成片技法检查须对应当前镜头和计划，不能重复或引用无关项目");
  const passing = plan.fields.every(field => review.checks[field.id as keyof typeof review.checks] === "pass")
    && Object.values(review.checks).every(value => value === "pass") && !review.techniqueReview.some(item => item.verdict === "revise")
    && plan.cuts.every(cut => review.cutReview.some(item => item.id === cut.id && item.verdict === "pass"));
  const shots = s.list("shots", { sequenceId: render.sequenceId });
  const fromScript = shots.some(shot => shot.source?.revisionId);
  if (passing && (fromScript || shots.some(hasDialogueReactions))) {
    const observed = render.manifest?.narrativeObservation;
    const checks = fromScript ? ["narrative", "performance", "continuity", "editing", "sound", "dialogueCoverage", "lipSync"] : ["performance", "dialogueCoverage"];
    if (observed?.version !== 1 || observed.hash !== s.get("media", render.mediaId)?.hash || observed.fingerprint !== sequenceFingerprint(s, render.sequenceId)
      || checks.some(key => observed.storyChecks?.[key]?.verdict !== "pass")
      || fromScript && (!Array.isArray(observed.eventReviews) || observed.eventReviews.some((event: any) => event.verdict !== "pass" || event.evidence !== "direct")
        || plan.cuts.some(cut => !observed.cutReviews?.some((item: any) => item.id === cut.id && item.seconds === cut.seconds && item.verdict === "pass")))) {
      throw conflict("请先看听当前成片，核对本片规划的事件、对白反应与接点并处理实际缺陷", "narrative_observation_required");
    }
  }
  if (passing && techniques.some(item => !review.techniqueReview.some(check => check.shotId === item.shotId && check.id === item.id && check.verdict === "pass"))) throw bad("成片的剪辑、声音和叙事技法须按 techniques 计划完整看听并逐项记录，不能跳过检查或用提示词替代");
  if (passing && s.list("shots", { sequenceId: render.sequenceId }).some(needsLipSync) && review.checks.lipSync !== "pass") throw bad("成片包含画内对白或演唱，须完整看听并确认逐字口型同步；不能只以声音检查替代口型验收");
  const sequence = s.get("sequences", render.sequenceId)!;
  if (passing && isAdSequence(sequence)) {
    if (!["emotion", "product", "composition", "color", "editing"].every(key => review.checks[key as keyof typeof review.checks] === "pass")) throw bad("广告成片须检查情绪表达、产品识别、构图、整片色调与剪辑节奏");
    if (!quality.advertising || quality.advertising.hash !== quality.hash || quality.advertising.fingerprint !== sequenceFingerprint(s, render.sequenceId)) throw bad("请先 inspectAdFilm 对实际导出文件完成广告表达审片");
  }
  const blocked = quality.findings.some((item: Finding) => item.severity === "block");
  if (passing && blocked) throw conflict("最终文件或源素材存在阻断问题", "qc_blocked");
  if (passing && quality.findings.some((item: Finding) => !review.acknowledgements.some(ack => ack.id === item.id))) throw bad("请逐项填写声音、时长或广告表达告警的复核依据；尚未解决则标记返修");
  const status = passing ? "pass" : blocked || Object.values(review.checks).includes("fail") || review.cutReview.some(item => item.verdict === "fail") || review.techniqueReview.some(item => item.verdict === "revise") ? "fail" : "unverified";
  if (passing) {
    const { requireNarrative } = await import("./narrativeGate.ts");
    const unchanged = await requireNarrative({ workspaceId: s.workspaceId, projectId: render.projectId, sequenceId: render.sequenceId });
    await unchanged();
    const file = await storage.get(media.storageKey).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw conflict("找不到已检测的成片，请恢复文件后重新检测", "stale");
      throw error;
    });
    const { render: current, media: currentMedia } = renderMedia(s, id);
    if (currentMedia.id !== media.id || currentMedia.storageKey !== media.storageKey || currentMedia.hash !== media.hash || sha256(file) !== quality.hash || (media.hash && media.hash !== quality.hash)
      || current.projectId !== render.projectId || current.sequenceId !== render.sequenceId || JSON.stringify(current.manifest) !== JSON.stringify(render.manifest)
      || finalQualityView(s, current).status === "stale") throw conflict("审查期间成片、方案或验收记录已改变，请刷新并重新检测", "stale");
    if (isAdSequence(sequence) && !adReadiness(s, render.sequenceId).ready) throw bad("视觉样镜已过期或未定标，请先复核样镜");
    assertSpeechExport(s, render.sequenceId);
  }
  const { plan: reviewPlan, techniques: reviewTechniques, techniqueReviewRequired, speechReviewRequired, ...inspection } = quality;
  const next = { ...inspection, status, review: { ...review, actor, ...(authorization ? { authorization } : {}), reviewedAt: now() } };
  s.update("renders", id, { manifest: { ...render.manifest, quality: next } });
  return next;
}
