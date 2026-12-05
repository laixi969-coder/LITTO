import { fileURLToPath } from "node:url";
import presets from "../../assets/characterPresets/characters.json" with { type: "json" };
import { get, setting, setSetting, tx, type Scope } from "../db.ts";

const directory = import.meta.url.endsWith(".ts") ? "../../assets/characterPresets/" : "./characterPresets/";
const activePresets = presets.filter(preset => !preset.retired);
const publicFiles = new Map(presets.map(preset => [`characterPresets/${preset.hash}`, fileURLToPath(new URL(directory + preset.file, import.meta.url))]));
// 类型由预设清单统一提供，已经入库或更换过定妆图的角色可直接使用最新分类。
export const characterPresetTypes = new Map(activePresets.map(preset => [preset.name, preset.characterType]));

for (const preset of presets) {
  if (preset.previous) publicFiles.set(`characterPresets/${preset.previous.hash}`, fileURLToPath(new URL(directory + preset.previous.file, import.meta.url)));
}

export function characterPresetPath(key: string) {
  return publicFiles.get(key);
}

export function ensureCharacterPresets(s: Scope) {
  const key = `publicCharacterPresets/${s.workspaceId}`;
  const installed = setting<string[]>(key, []);
  const missing = activePresets.filter(preset => !installed.includes(preset.hash));
  const retired = presets.filter(preset => preset.retired && installed.includes(preset.hash));
  if (!missing.length && !retired.length) return;
  tx(() => {
    for (const { name } of retired) {
      for (const entry of s.list("library_assets", { type: "Character", name })) {
        if (entry.ownerId === null && !entry.sourceAssetId) s.softDelete("library_assets", entry.id);
      }
    }
    for (const { file, hash, name, mime, size, width, height, previous, characterType, retired, ...data } of missing) {
      // 升级时沿用既有收藏的 ID 与删除状态，保持旧项目引用有效。
      const existing = get(`SELECT 1 FROM library_assets l JOIN media m
        ON m.workspace_id=l.workspace_id AND m.id=json_extract(l.data,'$.authoritativeReference')
        WHERE l.workspace_id=? AND l.owner_id IS NULL AND l.type='Character' AND l.name=? AND m.hash=?`, s.workspaceId, name, hash);
      if (existing) continue;
      const media = s.insert("media", { project_id: null, mime, size, width, height, hash, source: "characterPreset", storage_key: `characterPresets/${hash}` });
      const prior = previous && get(`SELECT l.id, l.data FROM library_assets l JOIN media m
        ON m.workspace_id=l.workspace_id AND m.id=json_extract(l.data,'$.authoritativeReference')
        WHERE l.workspace_id=? AND l.owner_id IS NULL AND l.type='Character' AND l.name=? AND l.source_asset_id IS NULL
        AND (m.storage_key=? OR ?)`, s.workspaceId, previous.name ?? name, `characterPresets/${previous.hash}`, Number(installed.includes(previous.hash)));
      if (prior) {
        const stored = JSON.parse(prior.data);
        s.update("library_assets", prior.id, { name, data: {
          ...stored,
          ...data,
          authoritativeReference: media.id,
          attributes: { ...stored.attributes, ...data.attributes, casting: stored.attributes?.casting ?? data.attributes.casting },
        } });
        continue;
      }
      s.insert("library_assets", { type: "Character", name, data: {
        ...data, authoritativeReference: media.id, referenceSnapshots: [], favorite: true,
      } });
    }
    setSetting(key, activePresets.map(preset => preset.hash));
  });
}
