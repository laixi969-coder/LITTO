import { dressedCharacter, isCharacterLook } from "./characterLooks.ts";
import { qualityReviewPlan } from "@toonflow/tool-media-generation/runtime";
import { shotFingerprint } from "./realism.ts";
import type { Scope } from "../db.ts";
import { parseJson, runText } from "../llm.ts";
import { OBSERVATION_KINDS } from "./qc.ts";
import { storage } from "../storage.ts";
import { probeFile, runCmd, type Probe } from "../media-tools.ts";
import { mkdtemp, readFile, rm, writeFile } from "@toonflow/file";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { referenceCropSchema } from "./schema.ts";
import { sampleVideoFrames } from "./mediaInspection.ts";
import { createHash } from "node:crypto";
import { cleanVisualDefaults, characterReferenceUse, effectiveLook, lookReferenceBindings } from "./visualDefaults.ts";
import { continuityPredecessor, statesOf, shotLighting } from "./state.ts";
import { getEdit, resolveClip } from "./nle.ts";

type VisionRequest = { workspaceId: string; projectId: string; actor: string; providerId: string; modelId: string; system: string; prompt: string; frames: { data: Buffer; mime: string }[]; label?: string; signal?: AbortSignal };
let workspaceVision: ((input: VisionRequest) => Promise<{ text: string; modelId: string; jobId: string }>) | undefined;
const visionResults = new Map<string, { text: string; modelId: string; jobId: string }>();
const pendingVision = new Map<string, { signal?: AbortSignal; task: Promise<{ text: string; modelId: string; jobId: string }> }>();
export function configureWorkspaceVision(execute: NonNullable<typeof workspaceVision>) { workspaceVision = execute; visionResults.clear(); pendingVision.clear(); }

export async function inspectVision(input: Omit<VisionRequest, "providerId" | "modelId">, model?: { providerId: string; modelId: string }, validate?: (text: string) => unknown, reconsider = false) {
  input.signal?.throwIfAborted();
  if (model && !workspaceVision) throw new Error("当前服务未连接工作区视觉模型");
  // ACT: 仅缓存当前进程最近 32 次已校验结果，不缓存图片；未指定模型的动态路由不猜测模型身份。
  const key = model && validate ? createHash("sha256").update(JSON.stringify([
    input.workspaceId, input.projectId, input.actor, model.providerId, model.modelId, input.label, input.system, input.prompt,
    input.frames.map(frame => [frame.mime, createHash("sha256").update(frame.data).digest("hex")]),
  ])).digest("hex") : undefined;
  const cached = key && !reconsider ? visionResults.get(key) : undefined;
  if (cached) { validate!(cached.text); return { ...cached }; }
  const pending = key && !reconsider ? pendingVision.get(key) : undefined;
  // 不合并不同取消信号的请求，避免一个用户停止检查影响另一个请求。
  if (pending && pending.signal === input.signal) { const result = await pending.task; validate?.(result.text); return { ...result }; }
  const executor = workspaceVision;
  const task = (async () => {
    const result = model ? await executor!({ ...input, ...model }) : await runText({ ...input, json: true, label: input.label ?? "ad.inspect" });
    input.signal?.throwIfAborted();
    if (!result) throw new Error("未配置可用的视觉模型，检查未完成");
    validate?.(result.text);
    if (key && executor === workspaceVision) {
      visionResults.set(key, { ...result });
      if (visionResults.size > 32) visionResults.delete(visionResults.keys().next().value!);
    }
    return result;
  })();
  if (key) pendingVision.set(key, { signal: input.signal, task });
  try { return await task; }
  finally { if (key && pendingVision.get(key)?.task === task) pendingVision.delete(key); }
}

// ACT: 普通镜头三帧、重点镜头八帧辅助观察；抽样不证明完整动作或音画同步，有效观察按素材和规格复用。
export async function autoObserve(s: Scope, shotId: string, type: "keyframe" | "take", id: string, actor: string, model?: { providerId: string; modelId: string }) {
  const shot = s.get("shots", shotId);
  const obj = s.get(type === "take" ? "takes" : "keyframes", id);
  if (!shot || obj?.shotId !== shotId || !obj.mediaId) return { used: false, reason: "检查对象不属于当前镜头或没有媒体" };
  const media = s.get("media", obj.mediaId);
  if (!media) return { used: false, reason: "媒体不可读" };
  const plan = qualityReviewPlan(shot, type);
  const previousShot = continuityPredecessor(s, shot);
  const previousTake = previousShot?.approvedTakeId ? s.get("takes", previousShot.approvedTakeId) : null;
  const previousMedia = previousTake?.mediaId ? s.get("media", previousTake.mediaId) : null;
  const inspectionKey = model ? createHash("sha256").update(JSON.stringify(["visualTarget10", media.id, media.hash, shotFingerprint(s, shotId, type), previousMedia?.id ?? null, previousMedia?.hash ?? null, model])).digest("hex") : undefined;
  const cached = inspectionKey && s.list("qc_reports", { targetType: type, targetId: id }, "created_at DESC, rowid DESC")
    .find(report => report.evidence?.vision?.inspectionKey === inspectionKey)?.evidence?.vision;
  if (cached?.used) return { ...cached, reused: true };
  const frames: { data: Buffer; mime: string }[] = [];
  const timestamps: number[] = [];
  const regions: { frameIndex: number; seconds: number | null; region: unknown }[] = [];
  const region = shot.inspectionRegion ? referenceCropSchema.parse(shot.inspectionRegion) : null;
  const cropFilter = region ? region.unit === "normalized"
    ? `crop=iw*${region.width}:ih*${region.height}:iw*${region.x}:ih*${region.y}:exact=1`
    : `crop=${region.width}:${region.height}:${region.x}:${region.y}:exact=1` : "";
  const addRegion = async (source: string, directory: string, probe: Probe | null, seek: string[], seconds: number | null, tail = false) => {
    if (!region) return;
    const output = join(directory, `region${regions.length}.png`);
    const regionWidth = region.width * (region.unit === "normalized" ? probe?.width ?? 0 : 1);
    const regionHeight = region.height * (region.unit === "normalized" ? probe?.height ?? 0 : 1);
    if (regionWidth < 1 || regionHeight < 1 || regionWidth > 2048 || regionHeight > 2048) throw new Error("请将原尺寸检查区域限定在 1–2048 像素宽高内");
    if (region.unit === "pixels" && (!probe?.width || !probe.height || region.x + region.width > probe.width || region.y + region.height > probe.height)) throw new Error("检查区域超出原图");
    const result = await runCmd("ffmpeg", ["-v", "error", ...seek, "-i", source, "-vf", cropFilter + (tail ? ",reverse" : ""), "-frames:v", "1", output]);
    if (result.code !== 0) throw new Error("原尺寸检查区域提取失败");
    regions.push({ frameIndex: frames.length, seconds, region });
    frames.push({ data: await readFile(output), mime: "image/png" });
  };
  if (/^image\/(png|jpeg|webp)$/.test(media.mime)) {
    const data = await storage.get(media.storageKey);
    frames.push({ data, mime: media.mime });
    if (region) {
      const directory = await mkdtemp(join(tmpdir(), "milimiliRegion"));
      try { const source = join(directory, "source"); await writeFile(source, data); await addRegion(source, directory, await probeFile(source), [], null); }
      finally { await rm(directory, { recursive: true, force: true }); }
    }
  }
  else if (/^video\/(mp4|webm)$/.test(media.mime)) {
    const directory = await mkdtemp(join(tmpdir(), "milimiliQc"));
    try {
      const source = join(directory, "source");
      await writeFile(source, await storage.get(media.storageKey));
      const probe = await probeFile(source);
      if (!probe?.duration || !probe.hasVideo) return { used: false, reason: "无法读取视频时长或缺少 ffprobe，请人工播放检查" };
      const sampleCount = plan.sampleCount;
      const sampleTimes = Array.from({ length: sampleCount }, (_, index) => probe.duration! * index / (sampleCount - 1));
      // ACT: 最多补六帧覆盖接触与技法指定区间，连同八张全帧和两张局部不超过十六张；抽帧不替代动作播放。
      const contactTimes = [...plan.interaction.contactTimes, ...[...plan.interaction.ranges, ...(plan.motionPlan?.checkpoints ?? []), ...plan.techniques.filter(item => item.start !== undefined && item.end !== undefined).map(item => ({ start: item.start!, end: item.end! }))]
        .flatMap(range => [range.start, (range.start + range.end) / 2, range.end])];
      const candidates = [...new Set(contactTimes)].filter(time => time >= 0 && time <= probe.duration! && !sampleTimes.some(sample => Math.abs(sample - time) < 0.05)).sort((a, b) => a - b);
      const selected = candidates.length <= 6 ? candidates : Array.from({ length: 6 }, (_, index) => candidates[Math.round(index * (candidates.length - 1) / 5)]!);
      sampleTimes.push(...selected);
      sampleTimes.sort((a, b) => a - b);
      frames.push(...await sampleVideoFrames(source, directory, sampleTimes, probe.duration));
      timestamps.push(...sampleTimes.map(seconds => Number(seconds.toFixed(3))));
      await addRegion(source, directory, probe, ["-ss", String(probe.duration / 2)], probe.duration / 2);
      await addRegion(source, directory, probe, ["-sseof", String(-Math.min(1, probe.duration))], probe.duration, true);
    } catch (cause) {
      return { used: false, reason: `视频抽帧不可用：${cause instanceof Error ? cause.message : String(cause)}；请人工播放检查` };
    } finally { await rm(directory, { recursive: true, force: true }); }
  } else return { used: false, reason: `尚不支持自动观察 ${media.mime}` };
  const outputFrameCount = frames.length;
  let previousTailImageIndex: number | null = null;
  if (previousShot && previousTake && previousMedia && /^video\/(mp4|webm)$/.test(previousMedia.mime)) {
    const directory = await mkdtemp(join(tmpdir(), "milimiliPrevTail"));
    try {
      const source = join(directory, "prevSource");
      const tailOutput = join(directory, "prevTail.png");
      await writeFile(source, await storage.get(previousMedia.storageKey));
      const prevProbe = await probeFile(source);
      if (prevProbe?.hasVideo && prevProbe.duration && prevProbe.duration > 0) {
        const edit = getEdit(s, previousShot.sequenceId, false);
        const prevClip = edit.clips.find(clip => clip.shotId === previousShot.id && resolveClip(s, clip).mediaId === previousMedia.id);
        const cutOut = prevClip ? prevClip.in + prevClip.duration * prevClip.speed : prevProbe.duration;
        const seekAt = Math.max(0, Math.min(cutOut, prevProbe.duration) - 0.1);
        const extracted = await runCmd("ffmpeg", ["-v", "error", "-ss", String(seekAt), "-i", source, "-frames:v", "1", tailOutput], AbortSignal.timeout(15000));
        if (extracted.code === 0) {
          previousTailImageIndex = frames.length;
          frames.push({ data: await readFile(tailOutput), mime: "image/png" });
        }
      }
    } catch { /* 前镜末帧提取失败不阻断本镜质检 */ }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
  const kinds = OBSERVATION_KINDS.filter(kind => kind !== "capability_mismatch");
  const startingState = statesOf(s, shotId).start;
  const visibleIds = (shot.visibleAssetIds ?? shot.assetIds) as string[];
  const assetIds = [...new Set([...visibleIds, ...visibleIds.map(id => startingState.characters[id]?.wardrobeId).filter((id): id is string => !!id)])];
  const assets = assetIds.map(assetId => s.get("assets", assetId)).filter((asset): asset is NonNullable<typeof asset> => !!asset);
  for (const [index, asset] of assets.entries()) {
    const look = assets.find(item => item.id === startingState.characters[asset.id]?.wardrobeId && isCharacterLook(item) && item.attributes.wornBy === asset.id);
    if (look) assets[index] = dressedCharacter(asset, look);
  }
  const expectedCharacters = assets.filter(asset => ["Character", "Creature"].includes(asset.type)).map(asset => ({ id: asset.id, name: asset.name }));
  const initiallyHiddenNames = (shot.initiallyHiddenAssetIds ?? []).map((id: string) => s.get("assets", id)?.name ?? id);
  const look = effectiveLook(s, shot.projectId, shot.sequenceId, shotId);
  const referenceRoles = [
    ...assets.filter(asset => asset.attributes?.authoritativeReference).map(asset => ({
      mediaId: asset.attributes.authoritativeReference as string,
      role: asset.type === "Character" || asset.type === "Creature" ? "IDENTITY" : asset.type === "Wardrobe" ? "WARDROBE" : asset.type === "Environment" ? "ENVIRONMENT" : "GEOMETRY",
      notes: `${asset.name}: authoritative asset reference`,
    })),
    ...lookReferenceBindings(s, shot.projectId, look).map(binding => ({
      mediaId: s.get("refs", binding.referenceId)?.mediaId as string | undefined, role: binding.role, notes: binding.notes,
    })),
    ...assets.filter(asset => !asset.attributes?.authoritativeReference).flatMap(asset => (asset.references ?? []).map((referenceId: string) => ({
      mediaId: s.get("refs", referenceId)?.mediaId as string | undefined,
      role: asset.type === "Character" || asset.type === "Creature" ? "IDENTITY" : asset.type === "Wardrobe" ? "WARDROBE" : asset.type === "Environment" ? "ENVIRONMENT" : "GEOMETRY",
      notes: `${asset.name}: bound asset reference`,
    }))),
    ...s.list("reference_bindings", { projectId: shot.projectId }).filter(binding => binding.targetType === "shot" ? binding.targetId === shotId : assets.some(asset => asset.id === binding.targetId && !asset.attributes?.authoritativeReference)).map(binding => ({
      mediaId: s.get("refs", binding.referenceId)?.mediaId as string | undefined, role: binding.role, notes: binding.notes,
    })),
  ];
  const references = [...new Set(referenceRoles.map(reference => reference.mediaId)
    .filter((id): id is string => !!id && /^image\/(png|jpeg|webp)$/.test(s.get("media", id)?.mime ?? "")))].slice(0, 8);
  const input = { workspaceId: s.workspaceId, projectId: shot.projectId, actor, frames, imageMediaIds: references,
    json: true, label: "qc.observe", system: `Inspect actual film imagery, not prompt quality. First ${outputFrameCount} images are output images; full frames are in temporal order, with additional native-resolution regions indexed in the prompt.${previousTailImageIndex !== null ? ` Image index ${previousTailImageIndex} is PREVIOUS_SHOT_TAIL (end frame of the previous approved shot for cross-shot continuity comparison).` : ""} Remaining images are references. Report only visible defects using ${kinds.join(", ")}. Explicitly count visible limbs and track them through occlusion; duplicated arms/legs or impossible mirror anatomy are anatomy_failure. Explicitly count visible people/characters and compare against expectedCharacterCount and expectedCharacters (accounting for initiallyHiddenNames and valid occlusion); duplicated characters, clones, unintended extra people in non-crowd scenes, or missing planned characters are character_count_mismatch.${previousTailImageIndex !== null ? " When PREVIOUS_SHOT_TAIL is attached, compare the start of this shot against it for cross-shot continuity: garment state, held prop hand/presence, scene props/layout, screen left/right placement, eyeline direction, and lighting color/exposure; confirmed unexplained mismatches are wardrobe_drift, scene_structure, temporal_drift, or identity_drift." : ""} Compare wardrobe/product length, seams and shape against references and earlier frames; unexplained changes are wardrobe_drift. Check waxy/plastic skin, erased texture, implausible material highlights, exposure and focus, spatial contact, temporal identity/layout drift, performance. Check uniform waxy or oily rendering, erased skin detail and unexplained local color patches. Preserve natural regional skin variation, source-driven highlights, explicit makeup and planned wet states; do not force every face to uniform color or matte roughness. For a keyframe, compare each visible actor to startingFrameReview before later triggers; already looking at the partner cannot prove a planned later look-up was prepared correctly. Record confirmed starting-state conflicts as performance_failure, and missing visual evidence as uncertain. For exposure: night scenes may be dark, but the main subject's face and key subjects must stay readable under plausible scene lighting, including motivated off-camera sources; a fully black frame or a subject buried in unreadable shadow is imaging_failure. Sampled frames cannot prove biomechanics, lip sync or sound quality. Cite frame/time and visible evidence. Separate confirmed visible defects from uncertainty caused by occlusion, missing references, sampling gaps or perspective. Do not treat plausible motion blur, lighting or foreshortening alone as defects. Return JSON {"observations":[{"kind":"...","note":"...","certainty":"defect or uncertain or clear"}]}; Use defect only for a confirmed visible defect, uncertain for insufficient evidence, and clear for normal behavior or absent defects. Normal motion, correct composition and no anomaly must never use defect. Do not claim a complete pass.`,
    prompt: JSON.stringify({ shot: { action: shot.action, camera: shot.camera, lighting: shotLighting(shot, startingState.lighting), realism: shot.realism, performance: shot.performance }, world: s.list("worlds", { projectId: shot.projectId }), looks: s.list("looks", { projectId: shot.projectId }).filter(look => look.scope === "project" || look.scope === "sequence" && look.scopeId === shot.sequenceId || look.scope === "shot" && look.scopeId === shotId),
      expectedCharacterCount: expectedCharacters.length,
      expectedCharacters,
      initiallyHiddenNames,
      previousShotTail: previousTailImageIndex !== null ? { imageIndex: previousTailImageIndex, shotId: previousShot?.id, continuityMode: shot.continuity?.mode ?? null, observedStateDelta: previousTake?.meta?.observedStateDelta ?? null } : null,
      techniqueReview: plan.techniques.map(item => ({ id: item.id, criterion: item.criterion, limits: item.limits })),
      motionPlan: plan.motionPlan,
      startingFrameReview: plan.startingFrame,
      visualTargetReview: plan.visualTarget,
      storytellingReview: "Compare visible framing, focus and occlusion with the camera's viewing purpose and visual payoff at the planned trigger. For a starting frame, establish the opportunity for later disclosure without demanding its result now. In sampled video, cite when the intended information becomes visible or is prematurely revealed; unclear timing between samples stays uncertain. A correct camera endpoint alone cannot prove motivated storytelling. Do not invent a plot event, dirt, damage or camera motion to increase drama.",
      look,
      sceneDirectionReview: "Use attached LIGHTING references to compare the source in scene coordinates, shadows and subject colors at the planned moment. For characters, compare visible onset and release with the scripted cue; respect musical accents, held animation poses and deliberate stillness. Timing between sampled frames remains unverified.",
      targetComparison: "Compare the actual output with the sent LOOK references for material response, subject exposure, skin color, highlight transitions, depth and visual hierarchy. Borrow those relationships, not their people, scenery, weather or exact color temperature. Check story/location/maintenance correctness separately from photographic quality. A tidy scene is not automatically photographic, and realism never requires grime, damaged clothes, haze, grain or underexposure. Missing or omitted reference images leave that comparison unverified.",
      objectInteractionReview: plan.interaction.required ? { instruction: plan.interaction.instruction, ranges: plan.interaction.ranges,
        evidence: "Track the actual opening/support location and object through approach, contact, passage/transfer, release and settling. Compare earlier frames and references, including both sides of cuts. Visible entry through a closed surface or unsupported objects are motion_physics; an invented/moved opening or changing object geometry is scene_structure. Cite visible frame/time evidence. If the contact or opening is obscured or falls between samples, do not infer success from the final pose or prompt. Sampled images cannot establish complete physical correctness." } : undefined,
      surfaceReview: "Inspect the whole frame, not just faces: foliage, soil, walls, mountains, sky, water and props. Look for uniform waxy/glossy response across different materials, repeated or melted texture, implausibly equal foreground/background sharpness, HDR halos, flattened atmospheric depth and mismatched subject/environment lighting or contact shadows. Compare to the specified medium and references; intentional stylization, makeup, soft light or clean surfaces alone are not defects. Natural skin texture must be age- and shot-scale-appropriate; do not demand wrinkles, dirt or grain. Cite visible locations and evidence; a matching color palette is not proof of matching photographic texture.",
      visualDefaults: cleanVisualDefaults,
      referenceUse: characterReferenceUse,
      assets,
      startingState,
      plannedChanges: shot.intendedStateDelta,
      referenceRoles: referenceRoles.map(reference => ({ ...reference, imageIndex: references.indexOf(reference.mediaId ?? "") >= 0 ? frames.length + references.indexOf(reference.mediaId!) : null })),
      referenceIndexConvention: "imageIndex is zero-based in the complete image input list; null means the reference image was not sent and cannot be visually verified.",
      conditionReview: "The user's latest explicit visual restrictions override earlier drafts. Report visible unrequested dirt, damage or aging of garments/props as creativeMismatch; unreadable underexposure or noise that violates the current Look as imaging_failure; waxy/plastic surfaces or beauty-filter smoothing as plastic_surface. For a clean, no-noise target, do not excuse visible grain, chroma noise, compression blocks or random texture flicker as cinematic realism. Locate the evidence; natural skin texture, fabric weave, specified age features, reasonable motion blur, night lighting and authorized local wear are not defects. Bright phone-vlog daylight, broad soft light, low contrast and clean surfaces are valid choices, not plastic-surface defects by themselves. Judge actual erased texture, implausible reflections and material response against the chosen Look. Frame samples cannot prove temporal stability. Planned changes are intent, not proof they occurred. Identity is compared to the approved character reference, not merely the previous generated frame. If the necessary reference or authorization evidence is absent, state the uncertainty; do not invent a pass or demand pristine restoration of an established state.",
      timestamps, regions, referenceCount: references.length }),
  };
  for (const id of model ? references : []) {
    const media = s.get("media", id)!;
    input.frames.push({ data: await storage.get(media.storageKey), mime: media.mime });
  }
  if (model && !workspaceVision) return { used: false, reason: "当前服务未连接工作区视觉模型" };
  const observationSchema = z.object({ observations: z.array(z.object({ kind: z.string().min(1).max(200), note: z.string().min(1).max(4000), certainty: z.enum(["defect", "uncertain", "clear"]) })).max(40) });
  let result;
  try {
    result = model ? await inspectVision(input, model, text => observationSchema.parse(parseJson(text))) : await runText(input);
    if (!result) return { used: false, reason: "未配置可用的视觉模型，须人工检查" };
    const parsed = observationSchema.parse(parseJson(result.text));
    return { used: true, inspectionKey, reused: false, model: result.modelId, jobId: result.jobId, coverage: timestamps.length ? "sampledFrames" : "stillImage", timestamps, regions, observations: parsed.observations.filter(item => item.certainty === "defect" && kinds.includes(item.kind)), uncertainties: parsed.observations.filter(item => item.certainty === "uncertain" || item.certainty === "defect" && !kinds.includes(item.kind)) };
  } catch (error) { return { used: false, model: result?.modelId, reason: `视觉检查未完成，不能作为通过依据：${error instanceof Error ? error.message : String(error)}` }; }
}
