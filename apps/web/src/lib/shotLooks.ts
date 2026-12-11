import { computed, ref, watch } from "vue";
import { cloudRequest } from "@/lib/session";

export const lookSources = { shot: "本镜指定", scene: "沿用本场", continuity: "承接前镜", default: "角色默认" };
export type ShotLook = { lookId: string | null; name: string; referenceMediaId: string | null; source: keyof typeof lookSources; wearNote: string };
export type ShotLookFields = {
  id: string;
  assetIds: string[];
  visibleAssetIds?: string[];
  wardrobeByCharacter?: Record<string, string | null>;
  continuityFromShotId?: string | null;
  resolvedLooks?: Record<string, ShotLook>;
};

function lookFields(shot: ShotLookFields) {
  return { assetIds: shot.assetIds, visibleAssetIds: shot.visibleAssetIds ?? shot.assetIds,
    wardrobeByCharacter: shot.wardrobeByCharacter ?? {}, continuityFromShotId: shot.continuityFromShotId ?? null };
}

export function useShotLooks(saved: () => ShotLookFields | null, draft: () => ShotLookFields | null) {
  const query = computed(() => {
    const base = saved(), edit = draft();
    if (!base || !edit || base.id !== edit.id) return "";
    const patch = lookFields(edit);
    return JSON.stringify(patch) === JSON.stringify(lookFields(base)) ? "" : JSON.stringify([base.id, patch]);
  });
  const preview = ref<{ key: string; looks: Record<string, ShotLook>; error?: string }>();
  watch([query, saved], async ([key], _, onCleanup) => {
    preview.value = undefined;
    if (!key) return;
    let active = true;
    onCleanup(() => { active = false; });
    const [id, patch] = JSON.parse(key);
    try {
      const looks = await cloudRequest<Record<string, ShotLook>>(`/shots/${encodeURIComponent(id)}/previewLooks`, "POST", patch);
      if (active) preview.value = { key, looks };
    } catch (cause) {
      if (active) preview.value = { key, looks: {}, error: cause instanceof Error ? cause.message : "造型预览失败" };
    }
  }, { immediate: true });
  const pending = computed(() => !!query.value);
  const looks = computed(() => query.value ? (preview.value?.key === query.value ? preview.value.looks : {}) : saved()?.resolvedLooks ?? {});
  function lookPending(id: string) {
    return pending.value && JSON.stringify(looks.value[id]) !== JSON.stringify(saved()?.resolvedLooks?.[id]);
  }
  return { looks, lookPending, loading: computed(() => pending.value && preview.value?.key !== query.value), error: computed(() => preview.value?.error) };
}
