import { all, run, tx, type Scope } from "../db.ts";
import { bad, conflict, notFound } from "../util.ts";
import { SCHEMA_VERSION, shotInput, cameraSchema, lightingSchema, validateActionTimeline, validateMusicVideoTiming, type ShotInput } from "./schema.ts";
import { recomputeStates, validateStateDelta } from "./state.ts";
import type { ShotDraft } from "./skills.ts";
import type { z } from "zod";
import { techniqueIssues } from "@toonflow/tool-media-generation/filmTechniques";
import { musicSource } from "./music.ts";

import { validateLookSelection } from "./characterLooks.ts";

export const shotPartial = shotInput.partial();

export function validateVisibleAssets(input: Pick<ShotInput, "assetIds" | "visibleAssetIds" | "initiallyHiddenAssetIds" | "creativeBrief">) {
    const visible = input.visibleAssetIds ?? input.assetIds;
    if (input.visibleAssetIds?.some(id => !input.assetIds.includes(id))) throw bad("出镜资产须属于本镜 assetIds");
    if (input.initiallyHiddenAssetIds?.some(id => !visible.includes(id))) throw bad("稍后入画的资产须属于本镜出镜资产");
    for (const line of input.creativeBrief?.dialogue.lines ?? []) {
        if (line.lipSync === "visible" && !visible.includes(line.speakerId)) throw bad("画内说话人须在出镜资产中；画外声音使用 offscreen");
        for (const reaction of line.reactions ?? []) {
            if (reaction.listenerId === line.speakerId || !visible.includes(reaction.listenerId)) throw bad("对白反应须绑定本镜出镜的听者");
            if (!line.text.includes(reaction.cue)) throw bad("触发反应的词必须逐字出现在对应原句中");
        }
    }
}

const dataOf = (i: ShotInput) => {
    const { sequenceId, sceneId, order, ...data } = i;
    return data;
};

function validateEpisode(s: Scope, input: Pick<ShotInput, "sequenceId" | "source">) {
  const sequence = s.get("sequences", input.sequenceId);
  if (input.source?.episodeNumber !== undefined && sequence?.episodeNumber !== input.source.episodeNumber) throw bad("镜头来源场次的集号与制作序列不一致，请选择对应集的序列");
}

function validateShotDirection(input: Record<string, any>) {
    validateActionTimeline(input as ShotInput);
    const issues = techniqueIssues(input);
    if (issues.length) throw bad(issues.join("；"));
    const duration = input.generationDuration ?? input.duration;
    for (const event of input.interactions ?? []) {
        if (event.start > event.contactAt || event.contactAt >= event.end || event.end > duration) throw bad("接触动作须按起势、接触、完成排列且在生成时长内");
        if (new Set(event.assetIds).size !== event.assetIds.length || event.assetIds.some((id: string) => !(input.visibleAssetIds ?? input.assetIds).includes(id))) throw bad("接触参与者须为本镜实际出镜的资产，不能重复或借用其他镜头角色");
    }
}

export function createShot(s: Scope, projectId: string, input: ShotInput) {
    for (const [characterId, lookId] of Object.entries(input.wardrobeByCharacter ?? {})) validateLookSelection(s, { ...input, projectId }, characterId, lookId);
    validateEpisode(s, input);
    validateVisibleAssets(input);
    validateShotDirection(input);
    validateMusicVideoTiming(input);
    musicSource(s, { ...input, projectId });
    validateStateDelta(s, projectId, input.intendedStateDelta);
    const seq = s.get("sequences", input.sequenceId);
    if (!seq || seq.projectId !== projectId) throw notFound("sequence");
    if (input.sceneId && s.get("scenes", input.sceneId)?.sequenceId !== input.sequenceId) throw bad("scene does not belong to sequence");
    for (const id of input.assetIds) if (s.get("assets", id)?.projectId !== projectId) throw bad(`unknown project asset ${id}`);
    const ord = input.order ?? all("SELECT COALESCE(MAX(ord),-1)+1 AS n FROM shots WHERE sequence_id=? AND workspace_id=? AND deleted_at IS NULL", input.sequenceId, s.workspaceId)[0].n;
    return tx(() => {
        if (input.order !== undefined) run("UPDATE shots SET ord=ord+1 WHERE sequence_id=? AND workspace_id=? AND ord>=? AND deleted_at IS NULL", input.sequenceId, s.workspaceId, ord);
        const shot = s.insert("shots", { project_id: projectId, sequence_id: input.sequenceId, scene_id: input.sceneId ?? null, ord, schema_version: SCHEMA_VERSION, status: "planned", data: dataOf({ ...input, freedomMap: input.freedomMap }) });
        recomputeStates(s, input.sequenceId);
        return s.get("shots", shot.id)!;
    });
}

/** Changing the core intent of a shot that already has a Hero Frame / Approved Take must be confirmed (PRD §13). */
const CORE = ["source", "continuityFromShotId", "continuity", "sceneId", "narrativeFunction", "action", "assetIds", "wardrobeByCharacter", "visibleAssetIds", "initiallyHiddenAssetIds", "camera", "lighting", "realism", "freedomMap", "performance", "blocking", "intendedStateDelta", "duration", "subtitle", "generationDuration", "inspectionRegion", "musicVideo", "interactions", "creativeBrief", "advertising", "techniques"] as const;
export function updateShot(s: Scope, id: string, patch: Partial<ShotInput>, confirm = false) {
    const shot = s.get("shots", id);
    if (!shot) throw notFound("shot");
    const updated = { ...shot, ...patch };
    for (const [characterId, lookId] of Object.entries(updated.wardrobeByCharacter ?? {})) validateLookSelection(s, updated, characterId, lookId as string | null);
    validateEpisode(s, updated as ShotInput);
    validateVisibleAssets({ ...shot, ...patch } as ShotInput);
    validateShotDirection({ ...shot, ...patch } as ShotInput);
    if (patch.intendedStateDelta !== undefined) validateStateDelta(s, shot.projectId, patch.intendedStateDelta);
    const actionChanged = patch.action !== undefined && patch.action !== shot.action;
    const timelineChanged = patch.musicVideo !== undefined && JSON.stringify(patch.musicVideo?.timeline) !== JSON.stringify(shot.musicVideo?.timeline)
        || patch.camera !== undefined && JSON.stringify(patch.camera.design?.timeline) !== JSON.stringify(shot.camera?.design?.timeline);
    const speechWindows = (brief: ShotInput["creativeBrief"]) => [brief?.dialogue.mode, brief?.dialogue.lines.map(line => [line.speakerId, line.text, line.start, line.end, line.lipSync])];
    const speechChanged = !!shot.creativeBrief?.dialogue.lines.length && (patch.creativeBrief !== undefined && JSON.stringify(speechWindows(patch.creativeBrief)) !== JSON.stringify(speechWindows(shot.creativeBrief))
        || patch.duration !== undefined && patch.duration !== shot.duration);
    if (actionChanged || timelineChanged || speechChanged) {
        // ACT: 不用关键词猜测动作矛盾；要求调用方同次复核依赖字段，语义一致性仍由导演检查最终编译文本。
        const missing = [
            shot.continuity && patch.continuity === undefined && "continuity（切镜动机、动作承接和声音连接）",
            shot.camera?.design && patch.camera === undefined && "camera（起止状态、主体路径、运镜与节拍）",
            timelineChanged && patch.action === undefined && "action（与新时间线一致的行动概述）",
            speechChanged && patch.action === undefined && "action（对白窗口变化后的实时行动与完整因果）",
            speechChanged && shot.generationDuration !== undefined && patch.generationDuration === undefined && "generationDuration（不能沿用旧生成时长）",
            shot.musicVideo && patch.musicVideo === undefined && "musicVideo（逐秒动作与声音）",
            shot.interactions?.length && patch.interactions === undefined && "interactions（接触与受力链）",
            shot.creativeBrief && patch.creativeBrief === undefined && "creativeBrief（创作目标、攻防与对白口型）",
            shot.advertising && patch.advertising === undefined && "advertising（情绪节拍、产品展示与剪接声音）",
            shot.constraints?.length && patch.constraints === undefined && "constraints（镜数、速度与保持项）",
            shot.techniques?.length && patch.techniques === undefined && "techniques（当前技法的对象、触发与执行）",
            Object.values(shot.performance ?? {}).some(value => typeof value === "string" && value.trim()) && patch.performance === undefined && "performance（表演节拍）",
            Object.values(shot.realism ?? {}).some(value => typeof value === "string" && value.trim()) && patch.realism === undefined && "realism（运动与当前状态）",
        ].filter(Boolean);
        if (missing.length) throw bad(`动作、对白屏时或时间线已修改，请由助手复核并在同一次 updateShot 中提交 ${missing.join("、")}，避免继承旧动作或旧切镜时点；仍适用的内容可原样提交。这是规格一致性修正，不需要让用户逐项填写或再次确认。`);
    }
    validateMusicVideoTiming({ ...shot, ...patch } as ShotInput);
    musicSource(s, { ...shot, ...patch });
    if (patch.sequenceId !== undefined && patch.sequenceId !== shot.sequenceId) throw bad("use the sequence workflow to move a shot");
    if (patch.sceneId && s.get("scenes", patch.sceneId)?.sequenceId !== shot.sequenceId) throw bad("scene does not belong to sequence");
    // ACT: 尚无已采用视频时，首次补齐创作简报属于制作准备；仍更新规格指纹，不能沿用旧检查。
    const changed = CORE.filter((k) => patch[k] !== undefined && JSON.stringify(patch[k]) !== JSON.stringify(shot[k])
        && !(k === "creativeBrief" && !shot.creativeBrief && !shot.approvedTakeId));
    if (changed.length && (shot.heroKeyframeId || shot.approvedTakeId) && !confirm) throw conflict(`修改 ${changed.join("、")} 会影响已采用的主帧或视频；聊天请用 requestProductionDecision(operation:updateShot,data:{shotId,patch}) 确认具体变更，不要传 confirm:true 或重新选图。`, "needs_confirmation", { fields: changed, heroKeyframeId: shot.heroKeyframeId, approvedTakeId: shot.approvedTakeId });
    for (const aid of patch.assetIds ?? []) if (s.get("assets", aid)?.projectId !== shot.projectId) throw bad(`unknown project asset ${aid}`);
    const { id: _i, workspaceId, projectId, sequenceId, sceneId, ord, schemaVersion, status, heroKeyframeId, approvedTakeId, createdAt, updatedAt, deletedAt, ...data } = shot;
    const { sequenceId: _s, sceneId: _c, order, ...rest } = patch;
    return tx(() => {
        const upd = s.update("shots", id, { data: { ...data, ...rest }, ...(patch.sceneId !== undefined ? { scene_id: patch.sceneId } : {}) });
        recomputeStates(s, sequenceId);
        return s.get("shots", upd.id)!;
    });
}

export function moveShot(s: Scope, id: string, toOrder: number) {
    const shot = s.get("shots", id);
    if (!shot) throw notFound("shot");
    tx(() => {
        const ids = s.list("shots", { sequenceId: shot.sequenceId }, "ord").map((x) => x.id).filter((x) => x !== id);
        ids.splice(Math.max(0, Math.min(toOrder, ids.length)), 0, id);
        ids.forEach((sid, i) => run("UPDATE shots SET ord=? WHERE id=? AND workspace_id=?", i, sid, s.workspaceId));
        recomputeStates(s, shot.sequenceId);
    });
    return s.list("shots", { sequenceId: shot.sequenceId }, "ord");
}

export function deleteShot(s: Scope, id: string) {
    const shot = s.get("shots", id);
    if (!shot) throw notFound("shot");
    tx(() => {
        s.softDelete("shots", id);
        recomputeStates(s, shot.sequenceId);
    });
}

export function bindReference(s: Scope, projectId: string, target: { type: "shot" | "asset"; id: string }, b: { referenceId: string; role: string; weight?: number; lockLevel?: string; crop?: any; notes?: string }) {
    if (s.get(target.type === "shot" ? "shots" : "assets", target.id)?.projectId !== projectId) throw notFound(target.type);
    const reference = s.get("refs", b.referenceId);
    if (reference?.projectId !== projectId) throw notFound("reference");
    if (b.crop && reference.kind !== "image") throw bad("只有图像参考可以裁剪");
    return s.insert("reference_bindings", { project_id: projectId, target_type: target.type, target_id: target.id, reference_id: b.referenceId, role: b.role, weight: b.weight ?? 1, lock_level: b.lockLevel ?? "CONTROL", crop: b.crop ?? null, notes: b.notes ?? null });
}

/** Materialise Storyboard Director output as real ShotSpecs (scenes created on demand). */
export function createShotsFromDrafts(s: Scope, projectId: string, sequenceId: string, drafts: ShotDraft[], opts: { replace?: boolean } = {}) {
    if (s.get("sequences", sequenceId)?.projectId !== projectId) throw notFound("sequence");
    if (!drafts.length) throw bad("不能用空分镜替换已有镜头");
    const scenes = new Map<number, string>();
    const out: any[] = [];
    tx(() => {
        if (opts.replace) for (const sh of s.list("shots", { sequenceId })) if (!sh.approvedTakeId && !sh.heroKeyframeId) s.softDelete("shots", sh.id);
        for (const d of drafts) {
            if (d.continuityFromIndex !== undefined && (!Number.isInteger(d.continuityFromIndex) || d.continuityFromIndex < 0 || d.continuityFromIndex >= out.length)) throw bad("分镜接戏索引须指向本批更早镜头");
            validateVisibleAssets(d);
            validateShotDirection(d);
            if (!scenes.has(d.sceneIndex)) scenes.set(d.sceneIndex, s.insert("scenes", { project_id: projectId, sequence_id: sequenceId, name: d.sceneName, ord: d.sceneIndex, data: {} }).id);
            const ord = all("SELECT COALESCE(MAX(ord),-1)+1 AS n FROM shots WHERE sequence_id=? AND workspace_id=? AND deleted_at IS NULL", sequenceId, s.workspaceId)[0].n;
            const shot = s.insert("shots", { project_id: projectId, sequence_id: sequenceId, scene_id: scenes.get(d.sceneIndex), ord, schema_version: SCHEMA_VERSION, status: "planned", data: { subtitle: d.subtitle ?? "", title: d.title, narrativeFunction: d.narrativeFunction, assetIds: d.assetIds, ...(d.visibleAssetIds !== undefined ? { visibleAssetIds: d.visibleAssetIds } : {}), ...(d.initiallyHiddenAssetIds?.length ? { initiallyHiddenAssetIds: d.initiallyHiddenAssetIds } : {}), action: d.action, performance: d.performance, blocking: d.blocking, camera: d.camera, lighting: d.lighting, intendedStateDelta: d.intendedStateDelta, constraints: [], duration: d.duration, ...(d.source ? { source: d.source } : {}), ...(d.creativeBrief ? { creativeBrief: d.creativeBrief } : {}), ...(d.interactions?.length ? { interactions: d.interactions } : {}), ...(d.techniques ? { techniques: d.techniques } : {}), ...(d.continuity ? { continuity: d.continuity } : {}), ...(d.continuityFromIndex !== undefined ? { continuityFromShotId: out[d.continuityFromIndex].id } : {}) } });
            out.push(shot);
        }
        recomputeStates(s, sequenceId);
    });
    return out.map((x) => s.get("shots", x.id)!);
}
void cameraSchema; void lightingSchema;
export type { z };
