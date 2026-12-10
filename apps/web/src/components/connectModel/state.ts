import { ref } from "vue";
import { canManageModels } from "@/lib/session";

/** The wizard is mounted once in App.vue; anything (home banner, header button, settings panels) opens it through here. */
export const connectModelVisible = ref(false);
export const connectModelFocus = ref<"text" | "media" | undefined>();
export async function openConnectModel(focus?: "text" | "media") {
  if (!canManageModels()) return;
  connectModelFocus.value = focus;
  connectModelVisible.value = true;
}
