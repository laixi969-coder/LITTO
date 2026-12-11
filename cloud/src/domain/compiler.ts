import { bad, notFound } from "../util.ts";
import { all, get, type Row, type Scope } from "../db.ts";
import { validateVisibleAssets } from "./shots.ts";
import { statesOf, validateStateDelta, continuityPredecessor, shotLighting, shotLooks } from "./state.ts";
import { route, type Policy } from "../providers/router.ts";
import { modelView } from "../providers/registry.ts";
import { ensureCropMedia, viewOf } from "./panorama.ts";
import { dressedCharacter, isCharacterLook } from "./characterLooks.ts";
import { ensureReferenceCrop } from "./referenceCrop.ts";
import { validateActionTimeline, validateMusicVideoTiming } from "./schema.ts";
import type { ShotInput } from "./schema.ts";
import { cameraDirectionIssues, creativeDirectionIssues } from "./creativeDirection.ts";
import { adContext, adShotIssues, sequenceKindSchema } from "./adDirection.ts";
import { checkPair, continuityPlanningIssues } from "./continuity.ts";
import { characterPerformanceDirection, compactPhotographicBrief, evaluateMotionBudget, isStylizedPrompt, photographicVisualBrief, physicalInteractionPlan, resolvePromptProfile, shotSoundDirection, stylizedMedium, stylizedVisualBrief } from "@toonflow/tool-media-generation/runtime";
import { musicSource } from "./music.ts";
import { cleanVisualDefaults, characterReferenceUse, effectiveLook, lookReferenceBindings } from "./visualDefaults.ts";
import { compileTechniqueDirection, techniqueIssues, techniquePlan } from "@toonflow/tool-media-generation/filmTechniques";
import { speechPlanningIssues, shotDialogueMode } from "./speechPlanning.ts";
import { handoffEvidence } from "./realism.ts";
import { storyboardDescription } from "@toonflow/tools-scaffold/runtime";

const FLUFF = /\b(8k|4k|ultra[- ]?realistic|hyper[- ]?realistic|photorealistic|cinematic|masterpiece|perfect|best quality|highly detailed)\b/gi;
/** "8K / ultra realistic / cinematic / perfect" are not a realism strategy (PRD §11). Strip them and report. */
export function stripFluff(text: string) {
    const removed: string[] = [];
    const clean = (text ?? "").replace(FLUFF, (m) => (removed.push(m), "")).replace(/\s{2,}/g, " ").trim();
    return { clean, removed };
}

const J = (xs: (string | undefined | false)[]) => xs.filter(Boolean).join("; ");

/**
 * 负向词针对可信度硬伤，而不是通用画质词。
 * 画质压制（worst quality / lowres）会把皮肤和材质一并压平，
 * 与渲染标准要求的「按景别保留纹理」直接冲突，因此不采用。
 */
export const anatomyAndMaterialAvoid = [
    "extra fingers, fused or duplicated limbs, missing limbs",
    "warped or asymmetric hands, malformed hands",
    "limbs merging into or passing through other bodies or objects",
    "plastic or waxy skin, uniform glossy sheen across skin, cloth and surfaces",
    "poreless airbrushed faces, over-sharpened halos, painterly smoothing",
    "skin, cloth, foliage, stone and metal sharing one identical finish",
    "text artifacts, garbled letters, watermark, signature",
];
const shotAvoid = (freedom: Record<string, string[]>, options: { hasCharacters?: boolean; allowCrowd?: boolean } = {}) => [
    ...anatomyAndMaterialAvoid,
    "identity drift from the identity reference",
    ...(options.hasCharacters ? ["duplicated characters, clone of the same person", ...(options.allowCrowd ? [] : ["unintended extra people"])] : []),
    "floating objects, objects appearing without a cause",
    ...(freedom.LOCK.length ? ["changes to locked elements"] : []),
];

/** 将结构化属性或状态账本压成自然短语，避免把大括号和引号 JSON 噪声直接喂给视频扩散模型。 */
function describeCompactRecord(value: unknown, depth = 0): string {
    if (value === null || value === undefined || value === "") return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) return value.map(item => describeCompactRecord(item, depth + 1)).filter(Boolean).join("、");
    if (typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
            .map(([key, item]) => {
                if (item === null || item === undefined || item === "" || key === "wardrobeId") return "";
                const text = describeCompactRecord(item, depth + 1);
                if (!text) return "";
                return depth === 0 && key === "styling" ? text : `${key}: ${text}`;
            })
            .filter(Boolean);
        return entries.join(depth === 0 ? "；" : "，");
    }
    return "";
}


export type Compiled = {
    resolvedLooks?: ReturnType<typeof shotLooks>;
    prompt: string; negativePrompt: string;
    inputs: { referenceId: string; mediaId: string | null; text?: string; role: string; weight: number; lockLevel: string; sent: boolean }[];
    degradations: { role: string; strategy: string }[]; warnings: string[]; freedomMap: Record<string, string[]>; sections: Record<string, string>;
    /** 同一镜头重跑时复用该种子，得到同机位变体，只改变被修改的条件。 */
    seed?: number;
};

export function renderCompiledPrompt(sections: Record<string, string>) {
    if ("分镜与动作时间线" in sections) {
        return Object.entries(sections).filter(([, value]) => value).map(([key, value]) => `${key}：${value}`).join("\n");
    }
    const seedanceMusicVideo = "Objective" in sections;
    return Object.entries(sections).filter(([, value]) => value).map(([key, value]) => `${seedanceMusicVideo ? key : key.toUpperCase()}: ${value}`).join("\n");
}

// ACT: 同一渲染约束用于自由生成与镜头编译；只约束已选写实媒介，不将插画/动画改成摄影。
const photographicRendering = photographicVisualBrief;
const compactVideoMotion = "按时间线以实际速度完成动作和结果，保持接触、重量及声音同步；只在指定时刻切镜或慢动作。";

export function compileWorkspacePrompt(s: Scope, projectId: string, prompt: string, purpose?: unknown, kind?: "image" | "video") {
  if (!s.get("projects", projectId)) throw bad("生成项目不存在");
  const world = s.list("worlds", { projectId })[0];
  const look = effectiveLook(s, projectId);
  const stylized = isStylizedPrompt(prompt, world?.realism);
  return renderCompiledPrompt({
    request: prompt,
    projectVisualContext: purpose === "asset"
      ? `Reusable identity reference. Use a simple background and neutral readable light unless explicitly requested otherwise. Preserve only the chosen medium: ${world?.realism ?? "photographic"}. Do not inherit scene lighting, time of day, dramatic grading or story action.`
      : `Inherit these project defaults unless the request explicitly changes the medium or scene. Do not relocate the requested scene or change its time of day to match a style reference. ${JSON.stringify({ medium: world?.realism, materials: world?.material, look })}`,
    renderingStandard: stylized ? stylizedVisualBrief : kind === "video" ? "保持既定媒介、光源与材质，人物肤面继承参考与本镜明确设计。" : photographicRendering,
    visualDefaults: kind === "video" || stylized ? "保持既定身份、造型和场景维护状态；表情与身体反应服从当前动作和触发，不冻结参考表情。" : cleanVisualDefaults,
    referenceUse: kind === "video" ? "按实际绑定用途使用身份、首尾帧、动作或定光参考。同场沿用已定光源的空间位置，换机位按当前朝向表现亮面与投影；镜内换光和表演按本镜时序执行。" : characterReferenceUse,
  });
}

function musicTimecode(seconds: number) {
    const rounded = Math.round(seconds * 1000000) / 1000000;
    const remainder = (rounded % 60).toFixed(6).replace(/\.?0+$/, "");
    return `${Math.floor(rounded / 60)}:${Number(remainder) < 10 ? "0" : ""}${remainder}`;
}

/**
 * Prompt is NOT source data. It is compiled from ShotSpec + Skills output + Provider capabilities.
 * Unsupported reference roles degrade to text (explicitly reported), never silently disappear.
 */
export function compileShot(s: Scope, shotId: string, kind: "image" | "video", modelId: string, extra: { startFrameMediaId?: string; startFrameAsReference?: boolean; repair?: { addLock?: string[]; note?: string } } = {}): Compiled {
    const shot = s.get("shots", shotId);
    if (!shot) throw notFound("shot");
    // 制作面板的编译预览与生成入口共用已采用主帧，避免预览遗漏真实首帧而误报接戏缺失。
    if (kind === "video" && !extra.startFrameMediaId && shot.heroKeyframeId) {
        const hero = s.get("keyframes", shot.heroKeyframeId);
        if (hero && hero.shotId === shot.id && hero.status === "hero") extra = { ...extra, startFrameMediaId: hero.mediaId };
    }
    if (shot.generationDuration != null && shot.generationDuration < shot.duration) throw bad("生成时长不能短于计划使用时长");
    validateStateDelta(s, shot.projectId, shot.intendedStateDelta);
    validateVisibleAssets(shot as ShotInput);
    validateMusicVideoTiming(shot as ShotInput);
    validateActionTimeline(shot as ShotInput);
    const techniqueProblems = techniqueIssues(shot);
    if (techniqueProblems.length) throw bad(techniqueProblems.join("；"));
    const proj = shot.projectId;
    const world = s.list("worlds", { projectId: proj })[0] as any;
    const stylized = stylizedMedium.test(world?.realism ?? "");
    const look = effectiveLook(s, proj, shot.sequenceId, shotId);
    const projectAssets = new Map(s.list("assets", { projectId: proj }).map(asset => [asset.id, asset]));
    const missingAssets = (shot.assetIds as string[]).filter(id => !projectAssets.has(id));
    if (missingAssets.length) throw bad(`镜头资产不存在或不属于当前项目：${missingAssets.join("、")}；请在生成前修正资产引用`);
    // ACT: 旧镜头未标明出镜集合时沿用 assetIds；不凭台词中的画外标记猜测整镜是否出镜。
    const visibleIds = new Set<string>(shot.visibleAssetIds ?? shot.assetIds);
    const initiallyHidden = new Set<string>(shot.initiallyHiddenAssetIds);
    const state = statesOf(s, shotId);
    const relevantIds = new Set([...visibleIds].filter(id => kind === "video" || !initiallyHidden.has(id)));
    for (const id of [...relevantIds]) {
        const wardrobeId = state.start.characters[id]?.wardrobeId;
        if (wardrobeId && projectAssets.get(wardrobeId)?.type === "Wardrobe") relevantIds.add(wardrobeId);
    }
    const resolvedLooks = shotLooks(s, shot, state.start, projectAssets);
    const selectedLooks = new Map<string, Row>();
    for (const id of relevantIds) {
        const look = projectAssets.get(resolvedLooks[id]?.lookId ?? "");
        if (look) selectedLooks.set(id, look);
    }
    for (const id of relevantIds) {
        const asset = projectAssets.get(id);
        if (isCharacterLook(asset) && selectedLooks.get(asset.attributes.wornBy)?.id !== id) relevantIds.delete(id);
    }
    const assets = [...relevantIds].map(id => selectedLooks.has(id) ? dressedCharacter(projectAssets.get(id)!, selectedLooks.get(id)!) : projectAssets.get(id)!) as Row[];
    const selectedLookIds = new Set([...selectedLooks.values()].map(look => look.id));
    const coveredByHero = (id: string) => kind === "video" && !!extra.startFrameMediaId && !initiallyHidden.has(id);
    const assetRefOwners = s.list("reference_bindings", { projectId: proj, targetType: "asset" });
    const assetBindings = assets.flatMap(asset => {
        // 已审看主帧承载视频身份；不再挤占单首帧模式的输入槽。
        const bound = assetRefOwners.filter(binding => binding.targetId === asset.id);
        const audio = kind === "video" && ["Character", "Creature"].includes(asset.type)
            ? bound.filter(binding => binding.role === "AUDIO")
                .map(binding => ({ ...binding, notes: `${asset.name} 的音色参考` })) : [];
        if (coveredByHero(asset.id) || selectedLooks.has(asset.id) || selectedLookIds.has(asset.id) || asset.attributes?.authoritativeReference) return audio;
        const role = ["Character", "Creature"].includes(asset.type) ? "IDENTITY"
            : asset.type === "Wardrobe" ? "WARDROBE" : asset.type === "Environment" ? "ENVIRONMENT" : "GEOMETRY";
        const inherited: Row[] = bound.filter(binding => binding.role === role)
            .map(binding => ({ ...binding, lockLevel: (["IDENTITY", "WARDROBE"].includes(role) || asset.type === "Prop" && role === "GEOMETRY") ? "LOCK" : binding.lockLevel }));
        const references = (asset.references ?? []).filter((id: string) => !inherited.some(binding => binding.referenceId === id))
            .filter((id: string) => s.get("refs", id)?.kind === "image")
            .map((referenceId: string) => ({ referenceId, role, weight: 1, lockLevel: "LOCK", crop: null, notes: `${asset.name} 的已绑定资产参考` }));
        return [...inherited, ...references, ...audio];
    });
    // 视频由已检查首帧继承影调；静帧须实际发送视觉目标，容量不足仍走原有锁定参考门禁。
    const lookBindings = kind === "image" ? lookReferenceBindings(s, proj, look) : [];
    const bindings = [...s.list("reference_bindings", { targetType: "shot", targetId: shotId }), ...assetBindings, ...lookBindings].filter(binding => {
        const depictsAsset = ["IDENTITY", "WARDROBE", "GEOMETRY", "ENVIRONMENT"].includes(binding.role);
        if (!depictsAsset && (kind !== "image" || !initiallyHidden.size || binding.role === "AUDIO")) return true;
        const reference = s.get("refs", binding.referenceId);
        const owners = assetRefOwners.filter(owner => owner.referenceId === binding.referenceId).map(owner => owner.targetId);
        for (const asset of projectAssets.values()) if (asset.references?.includes(binding.referenceId)
            || reference?.mediaId && asset.attributes?.authoritativeReference === reference.mediaId) owners.push(asset.id);
        if (depictsAsset && owners.some(id => selectedLooks.has(id)) && !binding.crop && ![...selectedLooks.values()].some(look => look.attributes.authoritativeReference === reference?.mediaId)) return false;
        return !owners.length || owners.some(id => depictsAsset ? relevantIds.has(id) : !initiallyHidden.has(id));
    });
    const model = modelView(get("SELECT * FROM models WHERE id=?", modelId)!);
    const caps = model.capabilities;
    // 保留完整状态账本，只投影本镜资产；不把历史人物、全场知情或情绪档案作为画面指令。
    const start = Object.fromEntries(["characters", "wardrobe", "props", "environment"].map(group => [group,
        Object.fromEntries(Object.entries(state.start[group as keyof typeof state.start]).filter(([id]) => relevantIds.has(id) && !initiallyHidden.has(id)).map(([id, value]) => {
            if (!value || typeof value !== "object" || Array.isArray(value)) return [id, value];
            const { heldBy, present, defaultWearNote, ...rest } = value;
            return [id, { ...rest, ...(heldBy && relevantIds.has(heldBy) && !initiallyHidden.has(heldBy) ? { heldBy: projectAssets.get(heldBy)?.name ?? heldBy } : {}) }];
        })),
    ]));
    const warnings: string[] = [];
    for (const look of selectedLooks.values()) if (!look.attributes.authoritativeReference) warnings.push(`创作准备未完成：造型「${look.name}」需要该角色穿着本套服装的定装图`);
    warnings.push(...continuityPlanningIssues(shot, s.list("shots", { sequenceId: shot.sequenceId }, "ord, id").some(item => item.ord < shot.ord))
        .map(issue => `创作准备未完成：${issue}`));
    if (kind === "video") warnings.push(...cameraDirectionIssues(shot as ShotInput).map(issue => `创作准备未完成：${issue}`));
    if (kind === "video") warnings.push(...speechPlanningIssues(s, shot).map(issue => `配音规划未完成：${issue}`));
    const previous = continuityPredecessor(s, shot);
    // ACT: 仅显式接戏形成生成依赖；意象蒙太奇和独立镜头仍可并行，计划末态不能冒充实际末态。
    if (shot.continuityFromShotId && previous && (kind === "video" || !shot.continuity || shot.continuity.mode === "continuous")) {
        const handoff = handoffEvidence(s, previous);
        if (handoff.issue) warnings.push(`创作准备未完成：${handoff.issue}`);
    }
    const overrides = s.list("continuity_issues", { shotId, status: "overridden" });
    if (kind === "video" && shot.continuity?.mode === "continuous" && previous) {
        const hero = shot.heroKeyframeId ? s.get("keyframes", shot.heroKeyframeId) : null;
        if (!hero?.meta?.continuationSource?.sourceCut || hero.meta.continuationSource.takeId !== previous.approvedTakeId || hero.mediaId !== extra.startFrameMediaId || extra.startFrameAsReference) {
            warnings.push("创作准备未完成：连续动作须 productionSpec(continuationFrame) 从前镜已采用视频的实际剪出位置取帧，检查并采用为本镜主帧后作为真实首帧发送；换机位使用 coverage，不能用独立分镜图假装接戏");
        }
    }
    // ACT: 复用后验规则提前提醒，不写质检记录、不把计划当实测；越轴等启发式不作为新增硬门禁。
    const continuity = checkPair(previous ?? null, { ...shot, bindings }, previous ? statesOf(s, previous.id) : null, state, projectAssets);
    warnings.push(...continuity.filter(issue => !overrides.some(item => item.category === issue.category && item.message === issue.message))
        .map(issue => `生成前连续性提醒（${issue.severity}）：${issue.message}；${issue.repair.detail}`));
    warnings.push(...creativeDirectionIssues(shot as ShotInput, shot.assetIds.map((id: string) => projectAssets.get(id)!)).map(issue => `创作准备未完成：${issue}`));
    warnings.push(...adShotIssues(s, shot).map(issue => `创作准备未完成：${issue}`));
    const advertising = adContext(s, shot);
    if (kind === "video" && shotDialogueMode(s, shot) === "native" && (!caps.nativeDialogue || !caps.nativeAudio)) warnings.push("创作准备未完成：当前模型未声明原生对白与同步口型能力；不能用音效或音频参考能力代替，也不能静默改为后期叠对白");
    const clean = (t: string, where: string) => {
        const r = stripFluff(t);
        if (r.removed.length) warnings.push(`removed non-actionable terms from ${where}: ${r.removed.join(", ")}`);
        return r.clean;
    };

    const roleCap: Record<string, string> = { IDENTITY: "identityReference", GEOMETRY: "multiReference", WARDROBE: "multiReference", ENVIRONMENT: "multiReference", COMPOSITION: "compositionReference", LIGHTING: "multiReference", LOOK: "multiReference", DEPTH: "depthReference", PANORAMA: "panoramaReference", PERFORMANCE: "motionReference", CAMERA_MOTION: "motionReference", START_FRAME: "image2video", END_FRAME: "startEndFrame", AUDIO: "audioReference" };
    const adapter = get("SELECT adapter FROM providers WHERE id=?", model.providerId)?.adapter;
    const maxInputs = adapter === "openai-compatible" && kind === "video" ? 1 : Number(caps.maxInputs ?? 0);
    const degradations: Compiled["degradations"] = [];
    const inputs: Compiled["inputs"] = [];
    let used = kind === "video" && extra.startFrameMediaId ? 1 : 0;
    // 已验收主帧承载视频身份；关键帧生成须实际发送定妆图，不能只把媒体 ID 写进提示词。
    for (const asset of assets) {
        if (coveredByHero(asset.id) || selectedLookIds.has(asset.id)) continue;
        const mediaId = asset.attributes?.authoritativeReference;
        if (!mediaId) continue;
        const media = s.get("media", mediaId);
        if (!media?.mime.startsWith("image/")) throw bad(`${asset.name} 的权威参考图不可用`);
        const role = asset.type === "Character" || asset.type === "Creature" ? "IDENTITY"
            : asset.type === "Wardrobe" ? "WARDROBE" : asset.type === "Environment" ? "ENVIRONMENT" : "GEOMETRY";
        if (inputs.some(input => input.mediaId === mediaId && input.role === role)) continue;
        const sent = !!caps[roleCap[role]] && used < maxInputs && !(adapter === "openai-compatible" && kind === "video");
        inputs.push({ referenceId: `asset:${asset.id}`, mediaId, text: `${asset.name} 的已采用${role === "IDENTITY" ? "身份与体型" : role === "ENVIRONMENT" ? "空间与材质" : "资产结构"}参考，姿态与镜头光线服从本镜设计${role === "ENVIRONMENT" ? "；仅沿用建筑布局与材料，不复制参考中的灯光色调、曝光、污损或可移动道具的位置。按当前lighting重新布光，持物与摆放严格依当前起始画面" : ""}`, role, weight: 1, lockLevel: "LOCK", sent });
        if (sent) used++;
        else degradations.push({ role, strategy: `${asset.name}: 当前模型或输入容量无法发送权威参考图` });
    }
    // 已定样镜实际进入静帧生成；视频从已检查的本镜主帧继承影调，避免挤占单首帧模型。
    if (kind === "image") for (const pilot of advertising?.pilots ?? []) {
        if (!pilot.mediaId || inputs.some(input => input.mediaId === pilot.mediaId)) continue;
        const sent = !!caps.multiReference && used < maxInputs;
        inputs.push({ referenceId: `pilot:${pilot.shotId}`, mediaId: pilot.mediaId, role: "LOOK", weight: 0.8, lockLevel: "LOCK", sent });
        if (sent) used++;
        else degradations.push({ role: "LOOK", strategy: "当前模型无法发送已定视觉样镜，请选择支持多参考的模型" });
    }
    const sorted = [...bindings].sort((a, b) => b.weight - a.weight);
    const textFallback: string[] = [];
    for (const b of sorted) {
        // 静帧不消费声音或运动视频；这些锁定参考保留给视频编译，不能因此阻断图片生成。
        if (kind === "image" && ["AUDIO", "PERFORMANCE", "CAMERA_MOTION"].includes(b.role)) continue;
        if (kind === "video" && extra.startFrameMediaId && b.role === "START_FRAME") continue;
        const ref = s.get("refs", b.referenceId);
        if (ref && ref.projectId !== proj) throw bad("参考不属于当前项目");
        if (!b.crop && inputs.some(input => input.mediaId === ref?.mediaId && input.role === b.role && input.sent)) continue;
        const adapterSupports = !(adapter === "openai-compatible" && kind === "video" && b.role !== "START_FRAME");
        const supported = adapterSupports && !!caps[roleCap[b.role]] && used < maxInputs && ref?.mediaId;
        if (supported) {
            const mediaId = b.crop ? ensureReferenceCrop(s, proj, b.referenceId, b.crop) : ref!.mediaId;
            inputs.push({ referenceId: b.referenceId, mediaId, ...(b.notes ? { text: b.notes } : {}), role: b.role, weight: b.weight, lockLevel: b.lockLevel, sent: true }); used++;
        }
        else {
            const why = !adapterSupports ? "adapter cannot send this role" : !caps[roleCap[b.role]] ? `model lacks ${roleCap[b.role]}` : used >= maxInputs ? "input limit reached" : "reference has no media";
            degradations.push({ role: b.role, strategy: `${why}: ${b.role} expressed as text` });
            textFallback.push(`${b.role.toLowerCase()} reference "${ref?.name ?? ref?.text ?? b.referenceId}"${b.notes ? ` (${b.notes})` : ""}`);
            inputs.push({ referenceId: b.referenceId, mediaId: ref?.mediaId ?? null, text: ref?.text ?? ref?.name, role: b.role, weight: b.weight, lockLevel: b.lockLevel, sent: false });
        }
    }
    // 360° panorama of the shot's Environment: VIEW section + (capability-gated) panorama input + auto perspective crop as COMPOSITION.
    let viewText = "";
    const view = viewOf(shot.camera);
    const envAsset = assets.find((a) => a.type === "Environment" && s.list("reference_bindings", { targetType: "asset", targetId: a.id }).some((b: any) => b.role === "PANORAMA"));
    if (view && envAsset) {
        const pb = (s.list("reference_bindings", { targetType: "asset", targetId: envAsset.id }) as any[]).find((b) => b.role === "PANORAMA")!;
        const pref = s.get("refs", pb.referenceId);
        viewText = `camera inside ${envAsset.name} facing yaw ${view.yaw}° pitch ${view.pitch}°, fov ${view.fov}° — 0° yaw = panorama centre/front, positive = turn right`;
        if (!inputs.some((i) => i.role === "PANORAMA")) {
            if (caps.panoramaReference && used < maxInputs && pref?.mediaId) { inputs.push({ referenceId: pb.referenceId, mediaId: pref.mediaId, role: "PANORAMA", weight: pb.weight, lockLevel: pb.lockLevel, sent: true }); used++; }
            else { degradations.push({ role: "PANORAMA", strategy: "no panorama input: view direction and layout described textually, panorama used as a plain environment reference" }); textFallback.push(`panorama environment "${pref?.name ?? pb.referenceId}"`); }
        }
        if (kind === "image" && caps.compositionReference && used < maxInputs) {
            const crop = ensureCropMedia(s, proj, pb.referenceId, view);
            if (crop.mediaId) { inputs.push({ referenceId: pb.referenceId, mediaId: crop.mediaId, role: "COMPOSITION", weight: 0.8, lockLevel: "CONTROL", sent: true }); used++; }
            else if (crop.warning) warnings.push(crop.warning);
        }
    }
    if (kind === "video" && extra.startFrameMediaId && !inputs.some((i) => i.role === "START_FRAME")) inputs.unshift({ referenceId: "hero", mediaId: extra.startFrameMediaId, role: "START_FRAME", weight: 1, lockLevel: "LOCK", sent: true });

    // 多参考视频模型有首帧时，若仍有空余输入槽，补充角色/服装/道具权威参考作为 CONTROL 锚点，
    // 降低长段、转身或背身时的人物换脸、服装变形与道具穿帮；单首帧模型或槽满时静默跳过，不触发降级。
    if (kind === "video" && extra.startFrameMediaId && caps.multiReference && !(adapter === "openai-compatible") && used < maxInputs) {
        const priority: Record<string, number> = { Character: 0, Creature: 0, Wardrobe: 1, Prop: 2, Product: 2, Vehicle: 3 };
        const supplemental = assets
            .filter(asset => coveredByHero(asset.id) && !selectedLookIds.has(asset.id) && asset.type in priority)
            .sort((left, right) => (priority[left.type] ?? 9) - (priority[right.type] ?? 9));
        for (const asset of supplemental) {
            if (used >= maxInputs) break;
            const role = ["Character", "Creature"].includes(asset.type) ? "IDENTITY" : asset.type === "Wardrobe" ? "WARDROBE" : "GEOMETRY";
            if (!caps[roleCap[role]]) continue;
            const mediaId = asset.attributes?.authoritativeReference
                ?? (asset.references ?? []).map((id: string) => s.get("refs", id)).find((ref: any) => ref?.kind === "image" && ref.mediaId)?.mediaId;
            if (!mediaId || inputs.some(input => input.mediaId === mediaId)) continue;
            const media = s.get("media", mediaId);
            if (!media?.mime.startsWith("image/")) continue;
            inputs.push({
                referenceId: `asset:${asset.id}`,
                mediaId,
                text: `${asset.name} 补充多视角锚点：在转身、背身及后段运动中保持外貌、服装与几何稳定，不覆盖首帧起态`,
                role,
                weight: 0.85,
                lockLevel: "CONTROL",
                sent: true,
            });
            used++;
        }
    }

    if (sequenceKindSchema.options.includes(s.get("sequences", shot.sequenceId)?.kind ?? "story")) {
      for (const asset of assets) {
        if (asset.approvalStatus !== "approved") warnings.push(`创作准备未完成：资产「${asset.name}」尚未采用，请先固定设定再生成正式镜头`);
        if (coveredByHero(asset.id) || selectedLookIds.has(asset.id) || !["Character", "Creature", "Wardrobe", "Environment", "Product", "Vehicle", "Prop"].includes(asset.type)) continue;
        const role = ["Character", "Creature"].includes(asset.type) ? "IDENTITY" : asset.type === "Wardrobe" ? "WARDROBE" : asset.type === "Environment" ? "ENVIRONMENT" : "GEOMETRY";
        const referenceIds = selectedLooks.has(asset.id) ? [] : [...(asset.references ?? []), ...s.list("reference_bindings", { targetType: "asset", targetId: asset.id }).map(binding => binding.referenceId)];
        const mediaIds = new Set([asset.attributes?.authoritativeReference, ...referenceIds.map(id => s.get("refs", id)?.mediaId)].filter(Boolean));
        if (!inputs.some(input => input.sent && input.role === role && (mediaIds.has(input.mediaId) || referenceIds.includes(input.referenceId)))) warnings.push(`创作准备未完成：资产「${asset.name}」没有实际发送 ${role} 参考图，请绑定该资产参考或选择支持足够参考输入的模型`);
      }
    }

    const cam = shot.camera ?? {}, lt = shotLighting(shot, state.start.lighting);
    const musicVideo = shot.musicVideo as ShotInput["musicVideo"];
    const executionTimeline = (cam.design?.timeline ?? musicVideo?.timeline ?? []) as NonNullable<NonNullable<ShotInput["camera"]["design"]>["timeline"]>;
    const timed = (key: "lensMm" | "aperture" | "cameraMove" | "foreground" | "background") => kind === "video" && executionTimeline.some(item => item[key] !== undefined && String(item[key]).trim() !== "");
    const timelineDescription = (item: typeof executionTimeline[number]) => storyboardDescription({ ...item,
        lensMm: timed("lensMm") ? item.lensMm ?? cam.lensMm : item.lensMm,
        cameraMove: timed("cameraMove") ? item.cameraMove?.trim() || cam.design?.cameraPath || cam.motion : item.cameraMove,
        foreground: timed("foreground") ? item.foreground?.trim() || shot.blocking?.foreground : item.foreground,
        background: timed("background") ? item.background?.trim() || shot.blocking?.background : item.background,
    });
    musicSource(s, shot, kind === "video");
    const lock: string[] = [...(shot.freedomMap?.LOCK ?? [])];
    for (const a of assets) {
        if (a.approvalStatus === "approved") lock.push(...(a.invariants ?? []).map((i: string) => `${a.name}: ${i}`));
    }
    lock.push(...(extra.repair?.addLock ?? []));
    const freedom = { LOCK: [...new Set(lock)], CONTROL: shot.freedomMap?.CONTROL?.length ? shot.freedomMap.CONTROL : ["composition", "focal length", "action", "camera move", "lighting"], ALLOW: shot.freedomMap?.ALLOW?.length ? shot.freedomMap.ALLOW : ["natural cloth creases", "micro-expressions", "subtle hair movement"], RANDOM: shot.freedomMap?.RANDOM?.length ? shot.freedomMap.RANDOM : [] };
    const brief = shot.creativeBrief as ShotInput["creativeBrief"];
    const startingImage = kind === "image" && (!!cam.design?.start?.trim() || initiallyHidden.size > 0);
    const assetName = (id: string) => projectAssets.get(id)?.name ?? id;
    const reactions = brief?.dialogue.lines.flatMap((line, index) => (line.reactions ?? []).map(reaction => ({ ...reaction, lineNumber: index + 1 }))) ?? [];
    if (kind === "image" && initiallyHidden.size && !cam.design?.start?.trim()) warnings.push("创作准备未完成：有资产稍后才揭示，请在 camera.design.start 写明首帧实际可见的持物、遮挡与位置");
    const appearance = assets.flatMap(asset => {
        const attributes = Object.fromEntries(Object.entries(asset.attributes ?? {}).filter(([key]) => !["characterLook", "wornBy", "characterDirection", "authoritativeReference", "authoritativePromotedAt", "importedFrom", "libraryActorName", "casting", "biography", "backstory", "relationships", "voice", "voiceId"].includes(key)));
        const summary = describeCompactRecord(attributes);
        return summary ? [`${asset.name}（${summary}）`] : [];
    });
    const continuitySummary = (["characters", "wardrobe", "props", "environment"] as const).flatMap(group =>
        Object.entries(start[group] ?? {}).map(([id, value]) => {
            const label = projectAssets.get(id)?.name ?? (value && typeof value === "object" && "name" in value ? String((value as { name?: unknown }).name ?? id) : id);
            const cleaned = value && typeof value === "object" && !Array.isArray(value)
                ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => key !== "name"))
                : value;
            const detail = describeCompactRecord(cleaned);
            return detail ? `${label}（${detail}）` : "";
        }),
    ).filter(Boolean).join("；");

    let sections: Record<string, string> = {
        creativeIntent: startingImage
            ? "Create only the specified starting instant. The starting frame defines present gaze, position and held objects; later story outcomes must remain absent. Use the current lighting and Look even when the environment reference has different exposure or color."
            : J([brief?.intent, brief?.visualPayoff,
            cam.design?.purpose && `Viewing purpose: ${cam.design.purpose}`,
            kind === "image" && (brief || cam.design?.purpose) && "This is one starting frame. Prepare the specified viewing relationship and visual hierarchy before the planned trigger; do not render future revelations, reactions or action results."]),
        combatDesign: kind === "video" && brief?.combat ? J([brief.combat.dramaticTurn, brief.combat.signature,
            `摄影覆盖：${brief.combat.coverage}；只在唯一执行时间线明确标记的切点切换机位，连续节拍不新增切镜。`,
            ...brief.combat.beats.map(beat => {
                const timing = (cam.design?.timeline ?? musicVideo?.timeline)?.[beat.timelineIndex!];
                return `${timing ? `${timing.start}–${timing.end}s` : "待绑定执行节拍"} ${assetName(beat.attackerId)}对${assetName(beat.defenderId)}：${beat.action} → ${beat.reaction} → ${beat.endState}；其他人物：${beat.supportingAction}`;
            })]) : "",
        dialogue: kind === "video" && brief?.dialogue.lines.length
            ? `${shotDialogueMode(s, shot) === "native" ? "生成以下原文对白及声音，并按要求同步人物口型" : "后期配音及口型处理计划，当前素材不代表声画同步已完成"}：\n${brief.dialogue.lines.map(line => `${musicTimecode(line.start)}–${musicTimecode(line.end)} ${assetName(line.speakerId)}${!visibleIds.has(line.speakerId) ? "（仅画外声音，不出镜）" : ""}说：${JSON.stringify(line.text)}；${line.delivery}；${line.lipSync === "visible" ? "可见嘴部与此句逐字同步" : "画外音，不要求画内人物说此句"}；${line.framing}`).join("\n")}` : "",
        // 整段动作的不变量可能含后续持物或落位；首帧只投影明确起点，视频保留完整约束。
        shotDesign: kind === "image" && cam.design?.start ? `Single starting frame: ${cam.design.start}` : "",
        subject: J([kind === "image" && !!cam.design?.start && "Appearance references only; initial occupancy is defined exclusively by the starting frame, not by this list",
            ...assets.map(a => `${a.name} (${a.type}${a.description ? ": " + clean(a.description, a.name) : ""})`)]),
        assetDetails: J(appearance),
        action: startingImage ? "Render the specified starting frame only, before subsequent actions and their results." : clean(shot.action || shot.title, "action"),
        performance: kind === "video" ? J([
            // ACT: 时间线存在不代表已包含触发与反应；保留导演原文，语义冲突由现有叙事审查处理。
            shot.performance?.gesture, shot.performance?.timing,
            shot.performance?.eyeline && `eyeline ${shot.performance.eyeline}`,
            shot.performance?.lookTarget && `gaze target: ${shot.performance.lookTarget}; keep the subject's gaze on the specified in-scene target or follow its planned changes, including while showing an object. Look into the lens only if directed.`,
            !shot.performance?.gesture && shot.performance?.emotion && `emotion ${shot.performance.emotion} @ ${shot.performance.intensity}`,
            assets.some(asset => asset.type === "Character" || asset.type === "Creature") && characterPerformanceDirection,
        ]) : "",
        continuityContext: continuitySummary
            ? (kind === "video"
                ? `接续状态，遵循本镜起点和动作顺序：${continuitySummary}`
                : `Continuity state for present subjects (retain injuries, identity and prop ownership; follow explicit starting state): ${continuitySummary}`)
            : "",
        shotConnection: shot.continuity ? `本镜跨镜关系 ${shot.continuity.mode}。${kind === "image" && initiallyHidden.size ? "" : `起始画面承接要求：${shot.continuity.visual}。`}这是本镜起点约束，不重演前镜事件、不生成额外转场。${shot.continuity.mode === "coverage" ? "按本镜新机位保持空间、视线和动作阶段，不照搬前镜构图。" : ""}` : "",
        blocking: J([
            !timed("foreground") && !startingImage && shot.blocking?.foreground && `foreground: ${shot.blocking.foreground}`,
            !startingImage && shot.blocking?.midground && `midground: ${shot.blocking.midground}`,
            !timed("background") && !startingImage && shot.blocking?.background && `background: ${shot.blocking.background}`,
        ]),
        view: viewText,
        // ACT: 完整路线优先于旧运动摘要，避免默认 static 冲突；语义一致性由导演复核，不用关键词猜轨迹。
        camera: J([`${cam.shotSize} shot`, !timed("lensMm") && `${cam.lensMm}mm lens`, cam.height && `${cam.height} height`, cam.angle && `${cam.angle} angle`, cam.position && `from ${cam.position}`, !timed("aperture") && cam.depth && `${cam.depth} depth of field`, cam.axisCrossing && `motivated axis crossing: ${cam.axisCrossing}`, (kind === "video" || !initiallyHidden.size) && cam.focus && `focus on ${cam.focus}`, kind === "video" && !timed("cameraMove") && !cam.design?.cameraPath?.trim() && `camera ${cam.motion}${cam.motivation ? ` (${cam.motivation})` : ""}`]),
        lighting: J([lt.worldSource && `fixed world light source: ${lt.worldSource}`, lt.keyDirection && lt.keyDirection !== "none" && `key direction ${lt.keyDirection} in ${lt.directionSpace ?? "screen"} coordinates`, lt.motivatedLight && `motivated by ${lt.motivatedLight}`, lt.key && `key: ${lt.key}`, lt.fill && `fill: ${lt.fill}`, lt.negativeFill && `negative fill: ${lt.negativeFill}`, lt.practicals?.length && `practicals: ${lt.practicals.join(", ")}`, lt.exposure && `exposure: ${lt.exposure}`, lt.timeOfDay && `${lt.timeOfDay}`, lt.colorTemp]),
        world: world ? J([world.realism && `medium: ${world.realism}`, world.era, world.locationLogic, world.architecture, world.weather && `weather: ${world.weather}`, world.time, world.material && `materials: ${world.material}`, `physics: ${world.physics}`, ...(world.environmentalConstraints ?? [])]) : "",
        look: J([look.contrast && `contrast ${look.contrast}`, look.saturation && `saturation ${look.saturation}`, look.palette.length > 0 && `palette ${look.palette.join("/")}`, look.skinTone && `skin ${look.skinTone}`, look.blackLevel && `blacks ${look.blackLevel}`, look.highlightRolloff && `highlight roll-off ${look.highlightRolloff}`, look.grain && `grain ${look.grain}`, look.halation && `halation ${look.halation}`, look.lensCharacter && `lens character ${look.lensCharacter}`, look.shadowBehavior && `shadow behavior ${look.shadowBehavior}`, look.bloom && `bloom ${look.bloom}`, look.texture && `material texture ${look.texture}`, look.sharpnessPhilosophy && `sharpness philosophy ${look.sharpnessPhilosophy}`]),
        // Realism stack: concrete behaviours instead of adjectives.
        realism: J(Object.entries(shot.realism ?? {}).filter(([key, value]) => value && (kind === "video" || key !== "motion")).map(([key, value]) => `${key}: ${clean(String(value), `realism.${key}`)}`)),
        renderingStandard: stylized ? stylizedVisualBrief : photographicRendering,
        constraints: J(shot.constraints ?? []),
        physicalContinuity: kind === "video" ? "Keep anatomy and object geometry stable; show contact, weight transfer and the resulting motion at the planned speed." : "",
        opticalTexture: look ? J([look.shadowBehavior && `shadows: ${look.shadowBehavior}`, look.texture && `texture: ${look.texture}`, look.sharpnessPhilosophy && `sharpness: ${look.sharpnessPhilosophy}`, look.bloom && `bloom: ${look.bloom}`]) : "",
        referenceIntent: J([...bindings.filter(b => b.notes).map(b => `${b.referenceId} (${b.role}): ${b.notes}`),
            ...inputs.filter(input => input.sent && input.role === "LIGHTING").map(input => `${input.referenceId}: use this scene's lighting reference for the world light source and shadow character. Project it from the current viewpoint; follow planned light changes and preserve subject colors.`)]),
        references: textFallback.join("; "),
        lock: freedom.LOCK.join("; "),
        control: freedom.CONTROL.join("; "),
        allow: J([...freedom.ALLOW, ...assets.flatMap(a => (a.allowedVariations ?? []).map((value: string) => `${a.name}: ${value}`))]),
        random: freedom.RANDOM.join("; "),
        forbiddenChanges: J(assets.flatMap(a => (a.forbiddenChanges ?? []).map((value: string) => `${a.name}: ${value}`))),
        constraintPriority: (freedom.LOCK.length || assets.some(a => a.forbiddenChanges?.length))
            ? (kind === "video" ? "锁定身份、服装与不变量；计划变更仅在指定节拍执行。" : "Explicit identity and invariants remain fixed. Current continuity overrides baseline mutable appearance; apply planned changes only at their specified beat.")
            : "",
        frameContinuity: kind === "video" && extra.startFrameMediaId ? extra.startFrameAsReference
            ? "References guide appearance and composition; action starts from this shot's plan, not a frozen reference pose."
            : "Continue the actual first frame without restarting the action or re-describing appearance, wardrobe and set already fixed in the frame; specify only changes, motion and end state. Keep offscreen subjects offscreen until a specified entrance; preserve scale and identity." : "",
        repair: extra.repair?.note ?? "",
    };
    if (kind === "video") {
        sections.audio = shotSoundDirection(shot);
        if (reactions.length) sections.dialogue += "\n听者的表演提示（只说上列原句）：\n" + reactions.map(reaction =>
            `第${reaction.lineNumber}句，${assetName(reaction.listenerId)}保持${reaction.before}，听清“${reaction.cue}”后才${reaction.after}。`).join("\n");
        if (initiallyHidden.size) sections.shotConnection = J([sections.shotConnection, `起幅时尚不可见：${[...initiallyHidden].map(assetName).join("、")}。只在本镜规定的入画或揭示动作之后看清。`]);
        if (cam.design?.timeline) {
            sections.timeline = executionTimeline.map(item => `【${item.start}-${item.end}s${item.editId ? ` · 源镜号 ${item.editId}` : ""} · ${item.transition === "cut" ? "切镜" : "连续动作"}】${timelineDescription(item)}`).join("\n");
        }
        // ACT: 时间线组织执行节拍，已写明的触发与时序仍保留；验收标准、备用方案和跨镜剪点不作为生成动作。
        sections.shotDesign = cam.design ? J([
            cam.design.technique && `Camera technique: ${cam.design.technique}`,
            cam.design.start && `Starting state: ${cam.design.start}`,
            cam.design.end && `Ending state: ${cam.design.end}`,
            cam.design.subjectPath !== shot.action && cam.design.subjectPath && `Subject path: ${cam.design.subjectPath}`,
            !timed("cameraMove") && cam.design.cameraPath && `Camera path: ${cam.design.cameraPath}`,
            cam.design.invariants?.length && `Invariants: ${cam.design.invariants.join("; ")}`,
        ]) : "";
        sections.motionTiming = J([
            (musicVideo || cam.design?.timeline) && "The execution timeline defines the action order, timing and explicitly timed camera changes. Apply untimed path and camera descriptions only where compatible; never introduce an extra action, cut or pause from background context.",
            cam.design?.timing && `Action timing: ${cam.design.timing}`,
            compactVideoMotion,
        ]);
        sections.allow = J([...(shot.freedomMap?.ALLOW ?? []), ...assets.flatMap(a => (a.allowedVariations ?? []).map((value: string) => `${a.name}: ${value}`))]);
        if (model.limits.workspaceExecution && !stylized) sections.renderingStandard = "";
    }
    const hasCharacters = assets.some(asset => asset.type === "Character" || asset.type === "Creature");
    const sceneCrowdText = [shot.action, shot.title, shot.blocking?.foreground, shot.blocking?.midground, shot.blocking?.background].filter(Boolean).join(" ");
    const allowCrowd = /人群|群众|路人|众人|宾客|观众|行人|\bcrowd\b|\bpassersby\b|\bbystanders\b/i.test(sceneCrowdText);
    let negativePrompt = J(shotAvoid(freedom, { hasCharacters, allowCrowd }));
    if (kind === "video" && musicVideo) {
        const timeline = musicVideo.timeline.map(item => `【${musicTimecode(item.start)}-${musicTimecode(item.end)}${item.editId ? ` · 源镜号 ${item.editId}` : ""}${item.transition ? ` · ${item.transition === "cut" ? "切镜" : "连续动作"}` : ""}】${timelineDescription(item)}`).join("\n");
        const audio = J([
            musicVideo.audioMode === "sourceTrack" && `原曲从 ${musicVideo.sourceStart}s 起对应本段 0s；最终剪辑沿用同一原曲，不在切镜处重启或重作歌曲`,
            musicVideo.audioMode === "generated" && "按以下声音设计生成本段声音；未要求音乐时不要自行配乐",
            musicVideo.audioMode === "silent" && "本段不生成声音",
            musicVideo.audioDirection,
        ]);
        const externalModelId = model.limits.workspaceExecution ? JSON.parse(model.externalModelId)[1] : model.externalModelId;
        if (typeof externalModelId === "string" && /(?:^|[/_-])seedance[-_ ]?2[._-]5(?:$|[/_-])/i.test(externalModelId)) {
            // ACT: 只重排已保存的规格，不由编译器编故事。其他模型继续使用通用段落。
            sections = {
                Objective: sections.action,
                "Reference binding": inputs.filter(input => input.sent).map(input => `${input.referenceId}: ${input.role}`).join("; "),
                "Immutable locks": J([sections.lock, sections.constraintPriority]),
                "Target duration": `${shot.generationDuration ?? shot.duration} seconds`,
                Timeline: timeline,
                // 保留执行字段的独立名称，让下游压缩继续原文保护表演、调度和接戏。
                ...Object.fromEntries(Object.entries(sections).filter(([key]) => !["action", "timeline", "lock", "constraintPriority", "forbiddenChanges"].includes(key))),
                "Audio direction": audio,
                Preserve: "Preserve details not explicitly changed by this shot.",
                // ACT: 该模型的排除项只经 Avoid 段落表达；独立 negativePrompt 字段对它无效，仍返回给调用方用于模型切换后复用。
                Avoid: J([sections.forbiddenChanges, negativePrompt]),
            };
        } else {
            sections.timeline = timeline;
            sections.audio = audio;
            sections.duration = `${shot.generationDuration ?? shot.duration} seconds`;
        }
    }
    if (kind === "video" && !("Objective" in sections)) {
        const { action, timeline, motionTiming, frameContinuity, shotDesign, ...context } = sections;
        sections = {
            duration: `${shot.generationDuration ?? shot.duration} seconds`,
            creativeIntent: sections.creativeIntent,
            combatDesign: sections.combatDesign,
            dialogue: sections.dialogue,
            frameContinuity, action, timeline, motionTiming, shotDesign, ...context,
        };
    }
    const externalModelId = model.limits.workspaceExecution ? JSON.parse(model.externalModelId)[1] : model.externalModelId;
    const isKlingOmni = typeof externalModelId === "string"
        && /(?:^|[/_-])kling(?:[-_ ]?video)?[-_ ]?(?:v?3(?:\.0)?|o3)[-_ ]?omni(?:$|[/_-])/i.test(externalModelId);
    if (kind === "video" && isKlingOmni) {
        // ACT: 可灵 O3 Omni 已有首帧或身份参考时，收敛角色静态外貌描述，防止文字与像素参考冲突造成五官漂移。
        const hasVisualAnchor = !!extra.startFrameMediaId || inputs.some(input => input.sent && ["START_FRAME", "IDENTITY"].includes(input.role));
        if (hasVisualAnchor) {
            sections.subject = J(assets.map(asset => ["Character", "Creature"].includes(asset.type)
                ? `${asset.name} (${asset.type})`
                : `${asset.name} (${asset.type}${asset.description ? ": " + clean(asset.description, asset.name) : ""})`));
            sections.frameContinuity = J([
                sections.frameContinuity,
                "可灵 O3 Omni 主体已由首帧或身份参考绑定，禁止重述年龄、发型、脸型与配饰等静态外貌；聚焦本镜服装变化、连续生理微表情、视线落点转移、克制肢体动作及原生发声气口。",
            ]);
        }
    }
    if (kind === "video" && externalModelId === "viduq4-preview") {
        // ACT: Q4 接收自然语言；保留显式规格，把通用教学段落留在导演层，不让其淹没执行节拍。
        // 这只是投喂整理，不表示 Q4 支持逐秒硬控制或 Seedance 的专用声音语法。
        sections = {
            duration: `${shot.generationDuration ?? shot.duration} seconds`,
            creativeIntent: sections.creativeIntent,
            combatDesign: sections.combatDesign,
            dialogue: sections.dialogue,
            action: sections.action,
            timeline: sections.timeline,
            startingFrame: extra.startFrameMediaId ? extra.startFrameAsReference
                ? "参考图用于人物外貌与构图；动作起点按本镜规格执行。"
                : "从首帧的实际姿态接续动作，保持人物身份、持物与空间关系；参考姿态不是全片静止要求。" : "",
            subjects: J([sections.subject, sections.assetDetails]),
            staging: J([sections.blocking, sections.shotDesign, sections.view]),
            continuityContext: sections.continuityContext,
            shotConnection: sections.shotConnection,
            performance: sections.performance,
            camera: sections.camera,
            lighting: sections.lighting,
            appearance: J([sections.world, sections.look, sections.realism, sections.opticalTexture]),
            references: J([sections.referenceIntent, sections.references]),
            audio: sections.audio,
            constraints: J([sections.constraints, sections.lock, sections.repair,
                sections.physicalContinuity, sections.motionTiming, sections.constraintPriority]),
            forbiddenChanges: sections.forbiddenChanges,
            variations: J([...(shot.freedomMap?.CONTROL ?? []), sections.allow, sections.random]),
        };
    }
    if (kind === "video" && cam.design?.mode) {
        sections["Objective" in sections ? "Shot execution" : "shotExecution"] = cam.design.mode === "singleTake"
            ? "One uninterrupted take. Timeline boundaries are action beats, not edits. Keep movement, prop contact and camera travel continuous across beats; change framing through motivated blocking and camera movement without cuts, dissolves, resets or repeated starts. Preserve planned stillness and speech/music timing."
            : "Execute the planned action timeline. Cut only at explicitly planned transitions; match pose, held objects, eyeline and screen direction across each cut. Keep core action at its planned speed; extra generation duration is editing handle, not permission to slow the action.";
    }
    const interaction = physicalInteractionPlan(kind === "image" ? { ...shot, camera: undefined, musicVideo: undefined, interactions: undefined }
        : { ...shot, interactions: shot.interactions?.map((event: any) => ({ ...event, assetIds: event.assetIds.map(assetName) })) });
    if (interaction.required) {
        sections.objectInteraction = kind === "video" ? interaction.instruction : "Preserve the reference object's geometry, openings and support surfaces. Show the actual interaction opening or contact surface clearly enough to establish the planned action; do not invent an opening or hide impossible contact.";
        warnings.push("物体交互预检：核对参考与起始画面中的真实入口、承托面、尺寸和动作路径；文字约束不代表视觉已核实。结果需检查接近、接触、进入或交接及释放后的承托，无法看清时不得记为通过。");
    }
    // 整片弧线和参考研究留给导演；执行只取当前节拍及已采用的统一视觉关系。
    if (advertising?.direction) {
        const direction = advertising.direction;
        const beat = direction.emotionalArc.find((beat: { id: string }) => beat.id === shot.advertising?.beatId);
        const { motion, ...appearanceRules } = direction.visualRules;
        sections.adDirection = JSON.stringify({ visualRules: kind === "video" ? direction.visualRules : appearanceRules, avoid: direction.avoid,
            beat: kind === "video" && beat ? { visibleAction: beat.visibleAction, productBeat: beat.productBeat, sound: sections.audio || musicVideo ? undefined : beat.sound } : undefined,
            productRead: shot.advertising?.productRead,
        });
    }
    if (kind !== "video" || !extra.startFrameMediaId) {
        sections["Objective" in sections ? "Visual defaults" : "visualDefaults"] = kind === "video" || stylized ? "遵循既定状态、光照和妆容，不擅自添加污损、疲态或磨皮。" : cleanVisualDefaults;
    }
    if (kind !== "video" && (inputs.length || hasCharacters)) {
        sections["Objective" in sections ? "Reference roles" : "referenceUse"] = characterReferenceUse;
    } else if (kind === "video" && inputs.some(input => input.sent && input.role !== "START_FRAME")) {
        sections["Objective" in sections ? "Reference roles" : "referenceUse"] = "参考按指定用途锚定身份、服装与物件，表情与姿态服从本镜动作。";
    }
    const techniqueDirection = compileTechniqueDirection(shot, kind);
    if (kind === "video" && brief?.dialogue.lines.length) sections.speechCoverage = brief.dialogue.lines.map((line, index) => {
        const media = line.audio && s.get("media", line.audio.mediaId);
        return `第${index + 1}句 ${assetName(line.speakerId)}：${media?.duration ? `原速配音实测 ${media.duration}s；` : "声音时长尚未实测；"}${line.lipSync === "visible"
            ? (line.coverage ?? []).map(range => `${range.start}–${range.end}s：${range.description}；保持说话者完整嘴部可见，不提前切离`).join("；") || "可见嘴部的完整覆盖尚未设计"
            : "既定画外声，画内人物不冒认此句"}`;
    }).join("\n");
    if (techniqueDirection) sections["Objective" in sections ? "Selected techniques" : "selectedTechniques"] = techniqueDirection;
    const promptProfile = typeof externalModelId === "string" ? resolvePromptProfile(kind, externalModelId) : (kind === "video" ? "structuredDirector" : "instructionImage");
    // ACT: 视频规格保留原文，只缩短通用规则；空间不足时由调用方明确报错，不截断内容。
    if (kind === "video" && model.limits.workspaceExecution && !stylized && promptProfile === "structuredDirector") sections["Objective" in sections ? "PHOTOGRAPHICBASELINE" : "photographicBaseline"] = photographicVisualBrief;
    if (promptProfile === "timelineAV") {
        // ACT: Magi-2 / HappyWan 偏好音画内联的自然语言时间轴与句号分拍，不输出工程大写标签与 JSON 账本。
        const hasVisualAnchor = !!extra.startFrameMediaId || inputs.some(input => input.sent && ["START_FRAME", "IDENTITY"].includes(input.role));
        const includeAudio = caps.nativeAudio && musicVideo?.audioMode !== "silent";
        const nativeDialogueLines = includeAudio && shotDialogueMode(s, shot) === "native" ? (brief?.dialogue.lines ?? []) : [];
        const usedLineIndices = new Set<number>();
        const formatLine = (line: NonNullable<typeof brief>["dialogue"]["lines"][number]) => {
            const speaker = assetName(line.speakerId);
            const offscreen = !visibleIds.has(line.speakerId) ? "（画外音）" : "";
            const delivery = line.delivery ? `以${line.delivery}的语气` : "";
            return `${speaker}${offscreen}${delivery}说：“${line.text}”。`;
        };
        const totalDuration = shot.generationDuration ?? shot.duration;
        const hasCuts = executionTimeline.some((item, index) => index > 0 && item.transition === "cut");
        const shortSingleShot = !hasCuts && totalDuration <= 8 && executionTimeline.length <= 2;
        const microBeats = executionTimeline.filter(item => item.end - item.start < 2.5).length;
        if (microBeats >= 2) {
            warnings.push(`时间线提醒：当前包含 ${microBeats} 段短于 2.5 秒的碎片拍，长视频模型对 1–2 秒硬切易截断动作或吞拍，建议合并为 3–8 秒完整因果节拍`);
        }
        const beats = executionTimeline.length
            ? shortSingleShot
                ? (() => {
                    const narrative = executionTimeline.map(item => timelineDescription(item).replace(/[；;]+/g, "。").replace(/。+$/, "")).join("，随后");
                    const spoken = nativeDialogueLines.map((line, lineIndex) => {
                        usedLineIndices.add(lineIndex);
                        return formatLine(line);
                    }).join(" ");
                    return `${narrative}。${spoken ? ` ${spoken}` : ""}`;
                })()
                : (() => {
                    const lines = executionTimeline.map((item, index) => {
                        const matched: string[] = [];
                        nativeDialogueLines.forEach((line, lineIndex) => {
                            if (usedLineIndices.has(lineIndex)) return;
                            if (line.start >= item.start && line.start < item.end || (index === executionTimeline.length - 1 && line.start >= item.start)) {
                                usedLineIndices.add(lineIndex);
                                matched.push(formatLine(line));
                            }
                        });
                        const cutTag = index > 0 && item.transition === "cut" ? "切镜，" : "";
                        const body = timelineDescription(item).replace(/[；;]+/g, "。").replace(/。+$/, "");
                        return `Shot ${index + 1}（${item.start}–${item.end}s）：${cutTag}${body}。${matched.length ? ` ${matched.join(" ")}` : ""}`;
                    }).join("\n");
                    return !hasCuts && executionTimeline.length > 1 ? `全程一镜到底无切镜，按动作因果自然推进：\n${lines}` : lines;
                })()
            : J([sections.action, sections.shotDesign, sections.performance]).replace(/[；;]+/g, "。");
        const remainingLines = nativeDialogueLines.filter((_, index) => !usedLineIndices.has(index)).map(formatLine).join(" ");
        const compactSubjects = J(assets.map(asset => hasVisualAnchor && ["Character", "Creature"].includes(asset.type)
            ? `${asset.name}（外貌与体态承接参考图）`
            : `${asset.name}（${asset.description ? clean(asset.description, asset.name) : asset.type}）`));
        const startAnchor = extra.startFrameMediaId
            ? extra.startFrameAsReference
                ? "参考图固定外观与构图，动作从本镜起点自然展开。"
                : "从首帧实际姿态与场景无缝接续，只执行后续动作、微表情与运镜变化，不重复重绘人物五官、服装与环境。"
            : "";
        const audioBlock = includeAudio
            ? [remainingLines, sections.audio || (musicVideo?.audioMode === "generated" ? musicVideo.audioDirection : ""), !musicVideo && !/配乐|音乐|BGM|music/i.test(sections.audio ?? "") ? "仅保留真实人声与现场环境动效，不额外添加背景音乐。" : ""].filter(Boolean).join(" ")
            : "";
        sections = {
            总时长: `${shot.generationDuration ?? shot.duration} 秒`,
            首帧与动态承接: startAnchor,
            主体与出场: compactSubjects,
            分镜与动作时间线: [beats, !executionTimeline.length && remainingLines ? remainingLines : "", sections.combatDesign].filter(Boolean).join("\n"),
            镜头与空间调度: J([sections.camera, sections.blocking, sections.view, sections.objectInteraction, sections.selectedTechniques]),
            场景光影与影调: J([sections.lighting, sections.world, sections.look, sections.realism]),
            ...(audioBlock ? { 声音设计: audioBlock } : {}),
            成像基底: stylized ? stylizedVisualBrief : compactPhotographicBrief,
            核心锁定与限制: J([sections.shotConnection, sections.lock, sections.forbiddenChanges, sections.constraints, sections.repair]),
        };
    } else if (promptProfile === "conciseVisual") {
        // ACT: Midjourney 仅保留核心视觉事实，剔除工程元指令、JSON 账本与长基底；由下游蒸馏层转为短英文视觉句。
        const conciseSubjects = J(assets.map(asset => `${asset.name}${asset.description ? `: ${clean(asset.description, asset.name)}` : ""}`));
        sections = kind === "video"
            ? {
                action: J([sections.action, sections.timeline, sections.shotDesign]),
                camera: sections.camera,
                performance: J([shot.performance?.gesture, shot.performance?.timing]),
                lighting: sections.lighting,
                repair: sections.repair,
            }
            : {
                subject: conciseSubjects,
                action: startingImage ? cam.design?.start || sections.action : sections.action,
                blocking: sections.blocking,
                camera: sections.camera,
                lighting: sections.lighting,
                world: sections.world,
                look: sections.look,
                repair: sections.repair,
            };
    }
    // 剪辑、声音和叙事仍交各自真实流程，不当作单镜视觉动作；返回待执行项目供导演继续。
    for (const stage of ["edit", "audio", "story"] as const) {
        const planned = techniquePlan(shot, stage);
        if (planned.length) warnings.push(`${stage} 技法须在对应实际流程落实并于定稿完整看听检查：${planned.map(item => item.label).join("、")}；当前视觉生成不代表已完成。`);
    }
    if (selectedLooks.size) sections["本镜造型"] = [...selectedLooks].map(([id, look]) => {
        const { name, present, wornBy, ...wearState } = state.start.wardrobe[look.id] ?? {};
        const wear = describeCompactRecord(wearState);
        return `${projectAssets.get(id)!.name}穿「${look.name}」${look.description ? `（${look.description}）` : ""}，保持该角色定装图中的身份与穿搭；穿脱按镜头动作执行。${wear ? `起始穿着状态：${wear}。` : ""}`;
    }).join(" ");
    for (const [id, look] of Object.entries(resolvedLooks)) {
        if (!relevantIds.has(id)) continue;
        const name = projectAssets.get(id)!.name;
        const end = look.lookId ? shot.intendedStateDelta?.wardrobe?.[look.lookId]?.note : shot.intendedStateDelta?.characters?.[id]?.defaultWearNote;
        if (!look.lookId && look.wearNote) sections["本镜造型"] = J([sections["本镜造型"], `${name}的默认定装起始状态：${look.wearNote}。`]);
        if (kind === "video" && typeof end === "string" && end.trim()) sections["本镜造型"] = J([sections["本镜造型"], `${name}的镜尾穿着状态：${end}。`]);
    }
    const prompt = renderCompiledPrompt(sections);
    if (kind === "video") {
        // ACT: 运动预算与夜景防美化仅作提醒，不带「创作准备未完成：」前缀，避免误触发 requireCompiledInputs 硬阻断。
        const actors = assets.filter(asset => asset.type === "Character" || asset.type === "Creature");
        const sentRefs = inputs.filter(input => input.sent && input.role !== "START_FRAME").length;
        const budget = evaluateMotionBudget({
            shotSpec: {
                shotSize: cam.shotSize,
                cameraMove: cam.design?.cameraPath || cam.motion,
                action: [shot.action, cam.design?.subjectPath].filter(Boolean).join(" "),
                performance: [shot.performance?.gesture, shot.performance?.timing].filter(Boolean).join(" "),
                blocking: [shot.blocking?.foreground, shot.blocking?.midground, shot.blocking?.background].filter(Boolean).join(" "),
                lighting: [lt.worldSource, lt.key, lt.timeOfDay, world?.weather, world?.time].filter(Boolean).join(" "),
            },
            duration: shot.generationDuration ?? shot.duration,
            referenceCount: sentRefs,
            shotSize: cam.shotSize,
            hasPerson: actors.length > 0,
            actorCount: actors.length,
        });
        if (budget.overloaded) warnings.push(`运动预算提醒：当前评估 ${budget.score}/${budget.ceiling}（主体${budget.breakdown.subject}+运镜${budget.breakdown.camera}+环境${budget.breakdown.environment}，时长×${budget.breakdown.durationMultiplier}，修正+${budget.breakdown.modifiers}）；${budget.advice.join("；")}`);
        if (budget.nightBeautifyRisk) warnings.push(`夜景防美化提醒：${budget.nightAdvice}`);
        const abstractEmotion = /大哭|痛哭|号啕|暴怒|狂笑|非常伤心|很伤心|非常生气|很生气|很开心|非常开心|十分激动|极度愤怒/;
        const performanceDetail = [shot.performance?.gesture, shot.performance?.timing, sections.timeline].filter(Boolean).join(" ");
        const hasPhysicalCue = /眉|眼|睑|睫|瞳|视线|目光|鼻|唇|嘴角|下颌|喉结|吞咽|呼吸|吸气|叹|肩|手|指|重心|转身|抬头|低头|停住|后退|前倾/.test(performanceDetail);
        if (actors.length && abstractEmotion.test([shot.performance?.emotion, shot.action].filter(Boolean).join(" ")) && !hasPhysicalCue) {
            warnings.push("表演拆解提醒：当前人物镜头含粗颗粒抽象情绪词但缺少具体生理与视线动作，建议拆解为眉眼、鼻翼、喉结、嘴角的克制肌肉拮抗与视线落点转折，避免面瘫或五官乱飞");
        }
    }
    for (const key of ["surface", "imaging", "world", "cinematic", ...(kind === "video" ? ["motion"] : [])]) {
        if (!shot.realism?.[key]?.trim()) warnings.push(`未填写真实感规格：${key}`);
    }
    return { resolvedLooks, prompt, negativePrompt, inputs, degradations, warnings, freedomMap: freedom, sections };
}
void all; void route;
export type { Policy };

export function requireCompiledInputs(compiled: Compiled) {
    const missing = compiled.warnings.filter(warning => warning.startsWith("未填写真实感规格") || warning.startsWith("创作准备未完成："));
    if (compiled.inputs.some(ref => !ref.sent && ref.lockLevel === "LOCK")) missing.push("当前模型无法发送锁定参考，请更换模式或模型");
    if (missing.length) throw bad([...new Set(missing)].join("；"));
}
