import { createHash } from "node:crypto";
import type { Scope } from "../db.ts";
import { shotInput } from "./schema.ts";
import { conflict, notFound, HttpError } from "../util.ts";
import { statesOf, validateStateDelta, continuityPredecessor } from "./state.ts";
import { adContext } from "./adDirection.ts";
import { needsLipSync, qualityReviewPlan, coversSpeechRanges, hasDialogueReactions } from "@toonflow/tool-media-generation/runtime";
import { z } from "zod";
import { techniqueVersion, techniquePlan } from "@toonflow/tool-media-generation/filmTechniques";
import { assertSpeechPlan } from "./speechPlanning.ts";
import { mediaAspectIssue } from "./qualityInspection.ts";
import { getEdit, resolveClip } from "./nle.ts";
import { effectiveLook, lookReferenceBindings } from "./visualDefaults.ts";
export { needsLipSync } from "@toonflow/tool-media-generation/runtime";
// 云领域使用Zod 3，工具运行时使用Zod 4；边界分别校验，不能混用两版schema实例。
export const audioReviewSchema = z.object({
  speech: z.enum(["pass", "fail", "unverified", "notApplicable"]), lipSync: z.enum(["pass", "fail", "unverified", "notApplicable"]),
  referenceMediaId: z.string().min(1).optional(), inspectionKey: z.string().length(64).optional(),
  offsetMs: z.number().finite().min(-5000).max(5000).optional(), note: z.string().trim().min(10).max(4000),
}).strict();

export const reviewedSegmentsSchema = z.array(z.object({ start: z.number().finite().nonnegative(), end: z.number().finite().positive() }).strict().refine(range => range.end > range.start)).max(80).default([]);
export const techniqueReviewSchema = z.array(z.object({ id: z.string().min(1), verdict: z.enum(["pass", "revise", "unverified"]), note: z.string().trim().min(10).max(2000) }).strict()).max(8);
export const motionReviewSchema = z.array(z.object({ id: z.string().min(1), verdict: z.enum(["pass", "revise", "unverified"]), note: z.string().trim().min(10).max(2000) }).strict()).max(150);

export const realismChecks = ["surface", "imaging", "world", "motion", "cinematic"] as const;

export function motionCoverageIssue(s: Scope, shot: Record<string, any>, item: Record<string, any>) {
  const checkpoints = qualityReviewPlan(shot, "take").motionPlan?.checkpoints ?? [];
  if (!checkpoints.length) return null;
  const media = s.get("media", item.mediaId);
  const end = Math.max(...checkpoints.map(checkpoint => checkpoint.end));
  if (!media?.mime.startsWith("video/") || media.projectId !== shot.projectId || !Number.isFinite(media.duration) || media.duration <= 0 || end > media.duration + 0.05) {
    return `动作计划延续至 ${end}s，当前视频实际时长 ${media?.duration ?? "未知"}s；须包含完整动作及结果，不能用静帧、循环或完整播放勾选替代`;
  }
  return null;
}

export function takeCoverageIssue(s: Scope, shot: Record<string, any>, item: Record<string, any>) {
  const ranges = qualityReviewPlan(shot, "take").speechRanges;
  if (!ranges.length) return null;
  const media = s.get("media", item.mediaId);
  if (!media?.mime.startsWith("video/") || media.projectId !== shot.projectId || !Number.isFinite(media.duration) || media.duration <= 0) return "当前项目视频缺少实测时长，不能确认整句覆盖或音画同步";
  const speechEnd = Math.max(...ranges.map(range => range.end));
  // 剪入尾帧容许 50ms 的封装误差；发声窗口仍须完整落在源视频内。
  if (speechEnd > media.duration + 0.001 || shot.duration > media.duration + 0.05) {
    return `当前视频仅 ${media.duration.toFixed(3)} 秒，计划剪入 ${shot.duration} 秒、发声至 ${speechEnd.toFixed(3)} 秒；不能用规划窗口、完整播放勾选、定格、加速或跨镜挪音代替实际覆盖`;
  }
  return null;
}

export function shotFingerprint(s: Scope, shotId: string, type: "keyframe" | "take" = "take"): string {
  const shot = s.get("shots", shotId);
  if (!shot) throw notFound("shot");
  try { validateStateDelta(s, shot.projectId, shot.intendedStateDelta); }
  catch (cause) {
    if (!(cause instanceof HttpError) || cause.status !== 400) throw cause;
    throw conflict("镜头计划状态格式或资产引用无效，请通过 updateShot 修正 intendedStateDelta 后再检查或采用；原记录未修改", "invalid_state_delta", { shotId });
  }
  const previous = continuityPredecessor(s, shot);
  const previousTake = previous?.approvedTakeId ? s.get("takes", previous.approvedTakeId) : null;
  const { creativeBrief, durationReason, ...shotData } = shotInput.parse({ ...shot, sceneId: shot.sceneId ?? undefined });
  const advertising = adContext(s, shot);
  const lookReferences = lookReferenceBindings(s, shot.projectId, effectiveLook(s, shot.projectId, shot.sequenceId, shotId));
  const inheritedState = statesOf(s, shotId).start;
  const dependencyIds = new Set<string>(shot.assetIds);
  for (const id of shot.visibleAssetIds ?? shot.assetIds) {
    const lookId = inheritedState.characters[id]?.wardrobeId;
    if (lookId && s.get("assets", lookId)?.attributes?.characterLook) dependencyIds.add(lookId);
  }
  const data = {
    ...(shot.camera?.design?.purpose?.trim() ? { directionReviewVersion: 1 } : {}),
    ...(lookReferences.length ? { lookReferences: lookReferences.map(binding => {
      const reference = s.get("refs", binding.referenceId)!;
      const media = s.get("media", reference.mediaId);
      return { reference, media: media ? { id: media.id, hash: media.hash } : null };
    }) } : {}),
    ...(creativeBrief?.dialogue.lines.length ? { performanceReviewVersion: 1 } : {}),
    ...(shot.continuity?.mode === "continuous" && previous ? { continuationCut: getEdit(s, previous.sequenceId, false).clips
      .filter(clip => clip.shotId === previous.id).map(clip => ({ mediaId: resolveClip(s, clip).mediaId, in: clip.in, out: clip.in + clip.duration * clip.speed, speed: clip.speed })) } : {}),
    ...(shot.techniques?.length ? { techniqueVersion } : {}),
    ...(advertising ? { advertising } : {}),
    musicSource: type === "take" && shot.musicVideo?.sourceMediaId ? s.get("media", shot.musicVideo.sourceMediaId) : null,
    shot: { ...shotData, ...(creativeBrief ? { creativeBrief: type === "keyframe"
      ? { kind: creativeBrief.kind, intent: creativeBrief.intent, visualPayoff: creativeBrief.visualPayoff,
          dialogue: { lines: creativeBrief.dialogue.lines.map(line => ({ speakerId: line.speakerId, text: line.text, start: line.start })) } }
      : creativeBrief } : {}) },
    world: s.list("worlds", { projectId: shot.projectId }),
    looks: s.list("looks", { projectId: shot.projectId }).filter(look => look.scope === "project" || look.scope === "sequence" && look.scopeId === shot.sequenceId || look.scope === "shot" && look.scopeId === shotId),
    assets: [...dependencyIds].map((id: string) => s.get("assets", id)),
    bindings: s.list("reference_bindings", { projectId: shot.projectId }).filter(binding => binding.targetType === "shot" ? binding.targetId === shotId : dependencyIds.has(binding.targetId)),
    inheritedState,
    previousTake: previousTake ? { id: previousTake.id, mediaId: previousTake.mediaId, observedStateDelta: previousTake.meta?.observedStateDelta } : null,
  };
  if (type === "keyframe") {
    // 静帧编译不使用视频音轨/时间线；前镜采用只按实际继承状态影响静帧，不按 Take ID 使其失效。
    delete data.shot.musicVideo;
    delete data.shot.interactions;
    if (data.shot.techniques) {
      const imageIds = new Set(techniquePlan(shot, "image").map(item => item.id));
      data.shot.techniques = data.shot.techniques.filter(item => imageIds.has(item.id));
      if (!data.shot.techniques.length) { delete data.shot.techniques; delete data.techniqueVersion; }
    }
    data.previousTake = null;
  }
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

export function handoffEvidence(s: Scope, source: Record<string, any>) {
  const take = source.approvedTakeId ? s.get("takes", source.approvedTakeId) : null;
  const adopted = take?.status === "approved" && take.shotId === source.id && take.projectId === source.projectId ? take : null;
  const origin = { sourceShotId: source.id, takeId: adopted?.id ?? null, mediaId: adopted?.mediaId ?? null };
  if (!adopted?.meta?.observedStateDelta) return { ...origin, observedStateDelta: null,
    issue: "明确接续的前镜尚无已采用视频与实际末态；先完成前镜实际审阅，再编译本镜，不用计划末态并行猜测接戏" };
  try { requireReviewed(s, "take", adopted); }
  catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { ...origin, observedStateDelta: null, issue: `接戏来源检查无效，先复核前镜；${error.message}` };
  }
  return { ...origin, observedStateDelta: adopted.meta.observedStateDelta, issue: null };
}

export function requireReviewed(s: Scope, type: "keyframe" | "take", item: Record<string, any>) {
  const aspectIssue = mediaAspectIssue(s, item);
  if (aspectIssue) throw conflict(aspectIssue, "aspect_mismatch");
  const continuation = type === "keyframe" ? item.meta?.continuationSource : null;
  if (continuation) {
    const source = s.get("takes", continuation.takeId), media = source && s.get("media", source.mediaId);
    if (!source || source.projectId !== item.projectId || media?.id !== continuation.mediaId || media?.hash !== continuation.hash
      || shotFingerprint(s, source.shotId) !== continuation.fingerprint
      || continuityPredecessor(s, s.get("shots", item.shotId)!)?.id !== source.shotId) throw conflict("接戏帧的前镜视频或规格已改变，请从当前前镜重新提取并检查", "continuation_stale");
    if (continuation.sourceCut) {
      const shot = s.get("shots", source.shotId)!;
      const cut = continuation.sourceCut;
      const clip = getEdit(s, shot.sequenceId, false).clips.find(item => item.id === cut.clipId);
      if (!clip || resolveClip(s, clip).mediaId !== source.mediaId || clip.in !== cut.sourceIn || clip.in + clip.duration * clip.speed !== cut.sourceOut || clip.speed !== cut.speed) throw conflict("前镜实际剪点已改变，原接戏帧不再对应切点，请重新提取并检查", "continuation_stale");
    }
  }
  const latest = s.list("qc_reports", { targetType: type, targetId: item.id }, "created_at DESC, rowid DESC")[0];
  const evidence = latest?.evidence;
  const shot = s.get("shots", item.shotId);
  if (type === "take" && shot) {
    assertSpeechPlan(s, shot);
    const coverageIssue = takeCoverageIssue(s, shot, item);
    if (coverageIssue) throw conflict(coverageIssue, "speech_media_coverage_required");
  }
  const plan = qualityReviewPlan(shot ?? {}, type);
  if (type === "take" && shot && hasDialogueReactions(shot)) {
    const observed = item.meta?.narrativeObservation;
    if (observed?.version !== 1 || observed.hash !== s.get("media", item.mediaId)?.hash || observed.fingerprint !== shotFingerprint(s, shot.id)
      || observed.storyChecks?.performance?.verdict !== "pass" || observed.storyChecks?.dialogueCoverage?.verdict !== "pass") {
      throw conflict("须看听当前视频并核对对白词位与听者反应，抢拍或缺少声画证据的镜头不能采用", "dialogue_reaction_review_required");
    }
  }
  if (type === "take" && shot?.source?.revisionId && (!evidence?.fullPlayback || evidence.vision?.creativeReview?.verdict !== "pass" || !evidence.observedStateDelta)) {
    throw conflict("叙事镜头须完整播放，对照剧本确认表演与动作衔接通过，并记录实际末态，才能采用或定稿", "narrative_playback_required");
  }
  if (type === "take" && shot?.source?.revisionId) {
    const observation = item.meta?.narrativeObservation;
    if (observation?.version !== 1 || observation.hash !== s.get("media", item.mediaId)?.hash || observation.fingerprint !== shotFingerprint(s, shot.id)
      || ["narrative", "performance", "continuity"].some(key => observation.storyChecks?.[key]?.verdict !== "pass")
      || !Array.isArray(observation.eventReviews) || observation.eventReviews.some((event: any) => event.verdict !== "pass" || event.evidence !== "direct")) {
      throw conflict("须先对当前视频执行 observeNarrative 或 observeAutoFilmVideo；实际事件/动作阶段检查未通过，不能手工改填通过", "narrative_observation_required");
    }
    const events = evidence?.vision?.creativeReview?.events;
    if (!Array.isArray(events) || events.length !== observation.eventReviews.length || events.some((event: any, index: number) =>
      ["quote", "evidence", "start", "end", "verdict", "note"].some(key => event[key] !== observation.eventReviews[index][key]))) throw conflict("采用事件证据与服务端实际观察不一致，不能改写或删掉失败事件", "narrative_observation_mismatch");
    const duration = s.get("media", item.mediaId)?.duration ?? 0;
    let sourceIndex = -1, observedStart = -1;
    for (const event of events) {
      const text = shot.source.sceneText ?? "", index = text.indexOf(event.quote);
      if (!event.quote || index < 0 || index !== text.lastIndexOf(event.quote) || index <= sourceIndex || event.verdict !== "pass" || event.evidence !== "direct"
        || !Number.isFinite(event.start) || !Number.isFinite(event.end) || event.start < 0 || event.end <= event.start || event.end > duration || event.start < observedStart || !event.note?.trim()) {
        throw conflict("关键事件原句、实际时间、先后或检查结论无效，不能采用为已连贯", "narrative_evidence_required");
      }
      sourceIndex = index;
      observedStart = event.start;
    }
  }
  if (type === "take" && (needsLipSync(shot ?? {}) || shot?.creativeBrief?.dialogue?.lines?.length)) {
    const audio = evidence?.audioReview;
    if (!audio || !(evidence.fullPlayback === true || coversSpeechRanges(plan.speechRanges, evidence.reviewedSegments ?? [])) || audio.speech !== "pass" || needsLipSync(shot ?? {}) && audio.lipSync !== "pass") {
      throw conflict("本镜有对白或画内演唱，须看听本镜全部发声区间并记录声音、逐字口型检查；抽帧或生成成功不能证明同步。先对口型或核验实际声音，不重新生成画面绕过", "speech_review_required");
    }
    if (shot?.musicVideo?.audioMode === "sourceTrack" && audio.referenceMediaId !== shot.musicVideo.sourceMediaId) throw conflict("演唱口型须对照当前原曲，检查记录中的 referenceMediaId 必须匹配当前歌曲", "speech_review_stale");
    if (item.meta?.speechSync && (audio.inspectionKey !== item.meta.speechSync.inspectionKey || !item.meta.speechSync.audioMatches)) throw conflict("口型检查不是当前声音与视频版本，请重新检核当前素材", "speech_review_stale");
  }
  const required = plan.checks;
  if (type === "take") {
    const coverageIssue = motionCoverageIssue(s, shot!, item);
    if (coverageIssue) throw conflict(coverageIssue, "motion_media_coverage_required");
    if (plan.motionPlan?.checkpoints.length && (!evidence?.fullPlayback || !plan.motionPlan.checkpoints.every(checkpoint =>
      evidence.motionReview?.some((review: { id: string; verdict: string; note: string }) => review.id === checkpoint.id && review.verdict === "pass" && review.note?.trim().length >= 10)))) {
      throw conflict("须按当前 motionPlan.checkpoints 记录动作阶段、接触及空间关系的实际检查 motionReview；未观察项保留 unverified 并先完成核验，只有 pass 才能采用。由助手批量记录已授权审阅，不重复询问用户", "motion_review_required");
    }
  }
  if (type === "take" && plan.techniques.length && (!evidence?.fullPlayback || !plan.techniques.every(item =>
    evidence.techniqueReview?.some((review: { id: string; verdict: string }) => review.id === item.id && review.verdict === "pass")))) {
    throw conflict("选用镜头技法的视频须完整播放并逐项记录真实检查依据；未验证保留 unverified，完成核验并明确 pass 后才能采用", "technique_review_required");
  }
  const matches = evidence && (evidence.fingerprint === shotFingerprint(s, item.shotId, type)
    || type === "keyframe" && evidence.fingerprint === shotFingerprint(s, item.shotId));
  if (!evidence || evidence.mediaId !== item.mediaId || !matches
    || !required.every(key => evidence.reviewed?.includes(key)) || (plan.fullPlayback && evidence.fullPlayback !== true)) {
    throw conflict("请先查看实际输出并完成真实感检查；规格改变后须重新检查。reviewOutput 只收集用户喜好，不写技术检查记录，不能用它解除此门禁，也不要重复询问满意度。用户已授权自主审阅时，实际检查后调用 productionSpec 的 agentReview；observations 只记录发现的缺陷，无缺陷传 []，检查依据写入 note 和 creativeReview。尚无审阅授权时批量展示待检查关键帧，不逐镜循环追问", "review_required");
  }
  // 连续性问题由 approveTake 的连续性门禁处理，可记录理由强制通过（PRD §20）；这里只拦画面本身的严重缺陷，
  // 否则该强制通过入口永远走不到，且有连续性冲突的镜头连 Hero 都无法采用。
  if (latest.findings.some((finding: { severity: string; kind: string }) => finding.severity === "high" && !finding.kind.startsWith("continuity:"))) {
    throw conflict("真实感检查有严重问题，请修复后重新检查", "qc_blocked");
  }
  return evidence;
}
