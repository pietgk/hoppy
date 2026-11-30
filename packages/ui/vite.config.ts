import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  resolve: {
    conditions: ["source", "import", "default"],
    alias: {
      "@hoppy/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)),
    },
  },
});
