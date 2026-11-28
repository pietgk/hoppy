import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";

const root = fileURLToPath(new URL("..", import.meta.url));

const read = (path: string): string => readFileSync(join(root, path), "utf8");

const sourceText = (dir: string): string => {
  const parts: Array<string> = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      parts.push(sourceText(path));
    } else if (entry.endsWith(".ts")) {
      parts.push(readFileSync(path, "utf8"));
    }
  }
  return parts.join("\n");
};

it("the UI package does not depend on Hoppy core or Hoppy intake", () => {
  const pkg = JSON.parse(read("packages/ui/package.json")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const names = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  assert.equal(names.has("@hoppy/core"), false);
  assert.equal(names.has("@hoppy/intake"), false);
  const uiSource = sourceText(join(root, "packages/ui/src"));
  assert.equal(uiSource.includes("@hoppy/core"), false);
  assert.equal(uiSource.includes("@hoppy/intake"), false);
  assert.equal(uiSource.includes("intake.db"), false);
});

it("each server only names its own database", () => {
  const core = sourceText(join(root, "packages/core/src"));
  const intake = sourceText(join(root, "packages/intake/src"));
  assert.equal(core.includes("intake.db"), false);
  assert.equal(core.includes("HOPPY_INTAKE_DB_PATH"), false);
  assert.equal(intake.includes("core.db"), false);
  assert.equal(intake.includes("HOPPY_CORE_DB_PATH"), false);
});
