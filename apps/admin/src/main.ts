import { createApp } from "vue";
import { createPinia } from "pinia";
import { registerSessionGuard } from "@toonflow/web/session";
import { registerLanguage } from "@toonflow/web/language";
import "@toonflow/web/theme.scss";
import adminApp from "./adminApp.vue";

registerSessionGuard();
const app = createApp(adminApp);
app.onUnmount(registerLanguage());
app.use(createPinia());
app.mount("#app");
