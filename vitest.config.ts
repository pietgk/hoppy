import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    conditions: ["source", "import", "default"],
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
