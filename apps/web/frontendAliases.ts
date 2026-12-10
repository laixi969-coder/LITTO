import { fileURLToPath } from "node:url";

export const frontendAliases = [
  { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
  { find: /^shiki$/, replacement: fileURLToPath(new URL("./src/lib/shiki.ts", import.meta.url)) },
];
