import type { Row, Scope } from "../db.ts";
import { bad } from "../util.ts";

export function isCharacterLook(asset?: Row | null): asset is Row {
  return asset?.type === "Wardrobe" && asset.attributes?.characterLook === true;
}

export function validateLookOwner(s: Scope, projectId: string, type: string, attributes: Row = {}) {
  if (attributes.characterLook !== true) return;
  const owner = typeof attributes.wornBy === "string" && s.get("assets", attributes.wornBy);
  const mediaId = attributes.authoritativeReference;
  if (mediaId) {
    const media = typeof mediaId === "string" && s.get("media", mediaId);
    if (!media || media.projectId !== projectId || !media.mime.startsWith("image/")) throw bad("造型定装图须为本项目图片");
  }
  if (type !== "Wardrobe" || !owner || owner.type !== "Character" || owner.projectId !== projectId) throw bad("本片造型须归属当前项目的一个角色");
}

export function validateLookSelection(s: Scope, shot: Row, characterId: string, lookId: string | null) {
  const character = s.get("assets", characterId);
  if (character?.projectId !== shot.projectId || character?.type !== "Character" || !shot.assetIds.includes(characterId)) throw bad("造型须指定本镜中的项目角色");
  if (lookId === null) return;
  const look = s.get("assets", lookId);
  if (!isCharacterLook(look) || look.projectId !== shot.projectId || look.attributes.wornBy !== characterId) throw bad("所选造型不属于该角色");
}

export function wardrobeSceneKey(shot: Row) {
  return shot.source?.sceneId ? JSON.stringify([shot.source.revisionId, shot.source.sceneId]) : shot.sceneId || "";
}

// 已采用的穿着定装图同时提供本人的身份和该套妆造，避免把旧全身图、旧衣装描述拼回请求。
export function dressedCharacter(character: Row, look: Row): Row {
  return { ...character, description: character.attributes?.identityDescription ?? "", references: [], invariants: [], forbiddenChanges: [], allowedVariations: [],
    attributes: { authoritativeReference: look.attributes.authoritativeReference, characterDirection: character.attributes?.characterDirection } };
}

export function defaultLookReference(s: Scope, character: Row): string | null {
  if (character.attributes?.authoritativeReference) return character.attributes.authoritativeReference;
  const bindings = s.list("reference_bindings", { targetType: "asset", targetId: character.id })
    .filter(item => item.role === "IDENTITY").sort((left, right) => right.weight - left.weight);
  for (const id of [...bindings.map(item => item.referenceId), ...(character.references ?? [])]) {
    const reference = s.get("refs", id);
    if (reference && reference.projectId === character.projectId && reference.kind === "image" && reference.mediaId) return reference.mediaId;
  }
  return null;
}
