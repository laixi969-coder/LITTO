import { all, run, tx, type Scope } from "../db.ts";
import { bad, j } from "../util.ts";
import { shotInput } from "./schema.ts";
import { defaultLookReference, isCharacterLook, validateLookSelection, wardrobeSceneKey } from "./characterLooks.ts";

export type State = { characters: Record<string, any>; wardrobe: Record<string, any>; props: Record<string, any>; environment: Record<string, any>; lighting: Record<string, any>; motion: Record<string, any>; emotional: Record<string, any> };
export const emptyState = (): State => ({ characters: {}, wardrobe: {}, props: {}, environment: {}, lighting: {}, motion: {}, emotional: {} });

/** null deletes a key; objects merge recursively; everything else replaces. */
export function applyDelta<T>(base: T, delta: any): T {
    if (delta === null || typeof delta !== "object" || Array.isArray(delta)) return delta;
    const out: any = { ...(base as any) };
    for (const [k, v] of Object.entries(delta)) {
        if (["__proto__", "constructor", "prototype"].includes(k)) throw bad("invalid state key");
        if (v === null) delete out[k];
        else out[k] = v !== null && typeof v === "object" && !Array.isArray(v) ? applyDelta(out[k] ?? {}, v) : v;
    }
    return out;
}

const KIND_BY_TYPE: Record<string, keyof State> = { Character: "characters", Wardrobe: "wardrobe", Environment: "environment", Prop: "props", Product: "props", Vehicle: "props", Creature: "characters", Custom: "props" };

export function validateStateDelta(s: Scope, projectId: string, delta: unknown) {
    const parsed = shotInput.shape.intendedStateDelta.safeParse(delta);
    if (!parsed.success) throw bad("计划状态变化须按 characters/wardrobe/props/environment/lighting/motion/emotional 分组，资产状态须为对象或 null", parsed.error.issues);
    for (const group of ["characters", "wardrobe", "props"] as const) {
        for (const [id, value] of Object.entries(parsed.data[group] ?? {})) {
            // ACT: 允许 null 清理旧状态，包括已经删除的资产；新增或变更状态必须有本项目真实资产。
            if (value === null) continue;
            const asset = s.get("assets", id);
            if (!asset || asset.projectId !== projectId || KIND_BY_TYPE[asset.type] !== group) throw bad(`状态 ${group}.${id} 须引用本项目对应类型的真实资产`);
            if (group === "characters" && value.defaultWearNote != null && (asset.type !== "Character" || typeof value.defaultWearNote !== "string")) throw bad("默认定装的穿着状态须为角色的文字说明");
            if (group === "characters" && value.wardrobeId != null) {
                const look = typeof value.wardrobeId === "string" && s.get("assets", value.wardrobeId);
                if (!look || look.projectId !== projectId || look.type !== "Wardrobe" || (look.attributes?.wornBy && look.attributes.wornBy !== id)) throw bad("穿着状态须引用本项目中适用于该角色的服装");
            }
        }
    }
    return parsed.data;
}

/** 只从接戏起点取得世界光源。面部亮区、屏幕左右和曝光由本机位定义。 */
export function shotLighting(shot: Record<string, any>, start: State["lighting"]): Record<string, any> {
    const lighting = shot.lighting ?? {};
    const prior = shot.sceneId || shot.source?.sceneId || ["coverage", "continuous"].includes(shot.continuity?.mode) ? start : {};
    const timeChanged = lighting.timeOfDay && prior.timeOfDay && lighting.timeOfDay !== prior.timeOfDay;
    const sourceChanged = lighting.worldSource && prior.worldSource && lighting.worldSource !== prior.worldSource;
    const sameLight = !timeChanged && !sourceChanged;
    const direction = lighting.keyDirection && lighting.keyDirection !== "none" ? lighting.keyDirection : "";
    const inheritDirection = !direction && sameLight && prior.directionSpace === "world" && ["left", "right", "front", "back", "top"].includes(prior.keyDirection);
    return { ...lighting,
        timeOfDay: lighting.timeOfDay || (typeof prior.timeOfDay === "string" ? prior.timeOfDay : ""),
        worldSource: lighting.worldSource || (!timeChanged && typeof prior.worldSource === "string" ? prior.worldSource : ""),
        colorTemp: lighting.colorTemp || (sameLight && typeof prior.colorTemp === "string" ? prior.colorTemp : ""),
        directionSpace: inheritDirection ? "world" : lighting.directionSpace ?? "screen",
        keyDirection: direction || (inheritDirection ? prior.keyDirection : "none"),
    };
}

type LookSource = "shot" | "scene" | "continuity" | "default";
type LookChoice = { lookId?: string | null; source: LookSource };

function chooseLook(shot: Record<string, any>, id: string, sceneLooks: Record<string, string | null>, inheritedId?: string): LookChoice {
    if (Object.hasOwn(shot.wardrobeByCharacter ?? {}, id)) return { lookId: shot.wardrobeByCharacter[id], source: "shot" };
    if (Object.hasOwn(sceneLooks, id)) return { lookId: sceneLooks[id], source: "scene" };
    if (inheritedId) return { lookId: inheritedId, source: shot.assetIds.includes(inheritedId) ? "shot" : "continuity" };
    return { source: "default" };
}

/** Seed entries for assets that first appear in this shot (their baseline is the asset itself, not a guess). */
function seed(state: State, shot: any, assets: Map<string, any>, newScene: boolean, sceneLooks: Record<string, string | null>): State {
    const s = structuredClone(state);
    for (const id of shot.assetIds ?? []) {
        const a = assets.get(id);
        if (!a) continue;
        const k = KIND_BY_TYPE[a.type];
        if (!s[k][id]) s[k][id] = { name: a.name, present: true, ...(a.type === "Wardrobe" && a.attributes?.wornBy ? { wornBy: a.attributes.wornBy } : {}) };
        else s[k][id].present = true;
        if (a.type === "Wardrobe" && a.attributes?.wornBy) {
            const c = s.characters[a.attributes.wornBy] ?? (s.characters[a.attributes.wornBy] = {});
            if (!c.wardrobeId) c.wardrobeId = id;
        }
    }
    for (const id of shot.assetIds ?? []) {
        if (assets.get(id)?.type !== "Character") continue;
        const person = s.characters[id];
        const crossedCut = newScene && !shot.continuityFromShotId;
        if (crossedCut && isCharacterLook(assets.get(person.wardrobeId)) && !shot.assetIds.includes(person.wardrobeId)) delete person.wardrobeId;
        const choice = chooseLook(shot, id, sceneLooks, person.wardrobeId);
        if (crossedCut || state.characters[id]?.wardrobeId || choice.lookId) delete person.defaultWearNote;
        if (choice.lookId === null) { delete person.wardrobeId; continue; }
        if (!choice.lookId) continue;
        const look = assets.get(choice.lookId);
        if (!isCharacterLook(look) || look.attributes.wornBy !== id) {
            if (choice.source === "scene" || Object.hasOwn(shot.wardrobeByCharacter ?? {}, id)) throw bad("本场或本镜的角色造型已失效，请重新选择");
            continue;
        }
        person.wardrobeId = look.id;
        if (crossedCut || state.characters[id]?.wardrobeId !== look.id || !s.wardrobe[look.id]) s.wardrobe[look.id] = { name: look.name, wornBy: id, present: true };
    }
    const prior = newScene ? {} : s.lighting;
    const { worldSource, directionSpace, keyDirection, timeOfDay, colorTemp } = shotLighting(shot, prior);
    s.lighting = { ...prior, worldSource, directionSpace, keyDirection, timeOfDay, colorTemp };
    return s;
}

/**
 * PreviousState → IntendedDelta → ResultState. Next shot inherits ResultState.
 * 按项目序列顺序传播跨集状态，未指定跨集来源的序列仍从独立基线开始。
 */
export function recomputeStates(s: Scope, sequenceId: string) {
  const sequence = s.get("sequences", sequenceId);
  if (!sequence) throw bad("接戏序列不存在");
  const sequences = s.list("sequences", { projectId: sequence.projectId }, "ord, id");
  const assets = new Map(s.list("assets", { projectId: sequence.projectId }).map((a) => [a.id, a]));
  const results = new Map<string, { state: State; sceneId: string | null }>();
  // ACT: 按项目顺序重算以传播跨集修改，复杂度 O(项目镜头数)；更大项目可按接戏依赖缩小重算范围。
  tx(() => {
    for (const current of sequences) {
      const shots = s.list("shots", { sequenceId: current.id }, "ord, id");
      let previousState: State | null = null;
      let previousScene: string | null = null;
      for (const shot of shots) {
        const reference = shot.continuityFromShotId ? results.get(shot.continuityFromShotId) : undefined;
        if (shot.continuityFromShotId && !reference) throw bad("接戏来源须为同项目中更早序列的镜头或本序列更早镜头，不能跨项目、向后引用或引用已删除镜头；请先调整接戏依赖");
        // ACT: 新分镜只沿明确的事件线继承；旧记录保持原语义，不改写已有素材或自动猜测平行叙事。
        const inherited = reference?.state ?? (shot.continuity ? null : previousState);
        const sceneId = wardrobeSceneKey(shot) ? JSON.stringify([current.id, wardrobeSceneKey(shot)]) : null;
        const priorScene = reference ? reference.sceneId : previousScene;
        const start = seed(inherited ?? emptyState(), shot, assets, sceneId !== priorScene, current.wardrobeByScene?.[wardrobeSceneKey(shot)] ?? {});
        const approved = shot.approvedTakeId ? s.get("takes", shot.approvedTakeId) : null;
        const result = applyDelta(start, approved?.meta?.observedStateDelta ?? shot.intendedStateDelta ?? {});
        for (const [kind, data] of [["start", start], ["result", result]] as const) {
          const existing = all("SELECT id FROM shot_states WHERE shot_id=? AND kind=? AND workspace_id=?", shot.id, kind, s.workspaceId)[0];
          if (existing) run("UPDATE shot_states SET data=?, updated_at=? WHERE id=?", j(data), new Date().toISOString(), existing.id);
          else s.insert("shot_states", { project_id: shot.projectId, shot_id: shot.id, kind, data });
        }
        results.set(shot.id, { state: result, sceneId });
        previousState = result;
        previousScene = sceneId;
      }
    }
  });
}

export function setSceneWardrobe(s: Scope, shot: Record<string, any>, characterId: string, lookId: string | null) {
  validateLookSelection(s, shot, characterId, lookId);
  const key = wardrobeSceneKey(shot);
  if (!key) throw bad("请先给镜头指定场次");
  return tx(() => {
    const sequence = s.get("sequences", shot.sequenceId)!;
    const wardrobeByScene = { ...sequence.wardrobeByScene };
    const selections = { ...wardrobeByScene[key] };
    if (lookId) selections[characterId] = lookId;
    else delete selections[characterId];
    if (Object.keys(selections).length) wardrobeByScene[key] = selections;
    else delete wardrobeByScene[key];
    run("UPDATE sequences SET data=json_set(COALESCE(data,'{}'),'$.wardrobeByScene',json(?)) WHERE id=? AND workspace_id=?", j(wardrobeByScene), sequence.id, s.workspaceId);
    recomputeStates(s, sequence.id);
    return wardrobeByScene;
  });
}

export function continuityPredecessor(s: Scope, shot: Record<string, any>) {
  if (!shot.continuityFromShotId) return shot.continuity ? null : s.list("shots", { sequenceId: shot.sequenceId }, "ord, id").filter(item => item.ord < shot.ord).at(-1) ?? null;
  const previous = s.get("shots", shot.continuityFromShotId);
  const sequences = s.list("sequences", { projectId: shot.projectId }, "ord, id");
  const previousIndex = sequences.findIndex(item => item.id === previous?.sequenceId);
  const currentIndex = sequences.findIndex(item => item.id === shot.sequenceId);
  if (!previous || previous.projectId !== shot.projectId || previousIndex < 0 || currentIndex < 0
    || !(previousIndex < currentIndex || previousIndex === currentIndex && previous.ord < shot.ord)) throw bad("接戏来源必须是本项目中更早且未删除的镜头");
  return previous;
}

export function statesOf(s: Scope, shotId: string): { start: State; result: State; source: "observed" | "planned" } {
    const rows = s.list("shot_states", { shotId });
    const pick = (k: string) => (rows.find((r) => r.kind === k) as any) ?? emptyState();
    const strip = (r: any): State => {
        const { id, workspaceId, projectId, shotId, kind, createdAt, updatedAt, ...st } = r;
        return { ...emptyState(), ...st };
    };
    const shot = s.get("shots", shotId);
    const take = shot?.approvedTakeId ? s.get("takes", shot.approvedTakeId) : null;
    return { start: strip(pick("start")), result: strip(pick("result")), source: take?.meta?.observedStateDelta ? "observed" : "planned" };
}

/** 保存后的编译和界面均以实际起态为准；草稿预览用同一 seed 从所选接戏镜头试算，不落盘。 */
export function shotLooks(s: Scope, shot: Record<string, any>, start?: State, projectAssets?: Map<string, Record<string, any>>) {
  const assets = projectAssets ?? new Map(s.list("assets", { projectId: shot.projectId }).map(asset => [asset.id, asset]));
  const sceneLooks = s.get("sequences", shot.sequenceId)?.wardrobeByScene?.[wardrobeSceneKey(shot)] ?? {};
  if (!start) {
    const previous = continuityPredecessor(s, shot);
    const sameScene = previous && previous.sequenceId === shot.sequenceId && wardrobeSceneKey(previous) === wardrobeSceneKey(shot);
    start = seed(previous ? statesOf(s, previous.id).result : emptyState(), shot, assets, !sameScene, sceneLooks);
  }
  const looks: Record<string, { lookId: string | null; name: string; referenceMediaId: string | null; source: LookSource; wearNote: string }> = {};
  for (const id of shot.visibleAssetIds ?? shot.assetIds) {
    const person = assets.get(id);
    if (person?.type !== "Character") continue;
    const choice = chooseLook(shot, id, sceneLooks, start.characters[id]?.wardrobeId);
    const selected = assets.get(choice.lookId ?? "");
    const look = isCharacterLook(selected) && selected.attributes.wornBy === id ? selected : null;
    const wearNote = look ? start.wardrobe[look.id]?.note : start.characters[id]?.defaultWearNote;
    const reference = look ? look.attributes.authoritativeReference : defaultLookReference(s, person);
    looks[id] = { lookId: look?.id ?? null, name: look?.name ?? "默认定装", referenceMediaId: reference ?? null, source: choice.source === "default" && wearNote ? "continuity" : choice.source, wearNote: typeof wearNote === "string" ? wearNote : "" };
  }
  return looks;
}
