import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import components from "unplugin-vue-components/vite";
import { ElementPlusResolver } from "unplugin-vue-components/resolvers";
import { i18nPlugin } from "@toonflow/i18n/vite";
import { frontendAliases } from "@toonflow/web/frontendAliases";

const upstream = process.env.ADMIN_API_ORIGIN ?? "http://127.0.0.1:3000";
export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5189,
    strictPort: true,
    proxy: {
      "/cloud": { target: upstream, changeOrigin: false },
      "/api": { target: upstream, changeOrigin: false, headers: { "x-toonflow-local-client": "0" } },
    },
  },
  resolve: { alias: frontendAliases },
  build: { outDir: "../../build/admin", emptyOutDir: true, manifest: "assetManifest.json" },
  plugins: [i18nPlugin(), vue(), components({ dirs: [], dts: false, resolvers: [
    ElementPlusResolver(),
    name => name.startsWith("Icon") ? { name, from: "@tabler/icons-vue" } : undefined,
  ] })],
});
