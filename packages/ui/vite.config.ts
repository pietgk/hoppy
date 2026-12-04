import { fileURLToPath } from "node:url";
import { DevToolsVite } from "@effect/ui-devtools/node";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    DevToolsVite.plugin({
      overlay: { position: "BottomRight" },
      workbench: {
        cases: "/src/**/*.cases.ts",
        setup: "/src/hoppy.css",
      },
    }),
  ],
  resolve: {
    conditions: ["source", "import", "default"],
    alias: {
      "@hoppy/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)),
    },
  },
});
