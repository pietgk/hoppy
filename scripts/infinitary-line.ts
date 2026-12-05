// Run with `pnpm --silent infinitary:line [database folder]`. Prints the line to paste as Hoppy
// core's MCP integration in Infinitary, built from this checkout's absolute paths so none is typed
// by hand. Infinitary starts the program from the home folder, so a relative path would miss.
// The database folder defaults to `local` in this checkout and is created when missing.
import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const coreEntry = resolve(root, "packages/core/dist/main.js");
const intakeEntry = resolve(root, "packages/intake/dist/main.js");

/**
 * Quotes a word the way a POSIX shell reads it. Infinitary splits its line by the same rules
 * (single quotes keep everything literal), so the line also runs as-is in a terminal.
 */
const word = (text: string): string =>
  /^[\w./:@%+,=-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;

const missing = [coreEntry, intakeEntry].filter((entry) => !existsSync(entry));
if (missing.length > 0) {
  console.error(`Not built yet: ${missing.join(", ")}`);
  console.error(`Run pnpm exec tsc -b in ${root} first, then print the line again.`);
  process.exit(1);
}

// pnpm runs scripts from the repository root and keeps the caller's folder in INIT_CWD.
const folderArg = process.argv[2];
const folder =
  folderArg === undefined
    ? resolve(root, "local")
    : resolve(process.env.INIT_CWD ?? process.cwd(), folderArg);
mkdirSync(folder, { recursive: true });

console.log(
  [
    `HOPPY_CORE_DB_PATH=${word(resolve(folder, "core.db"))}`,
    `HOPPY_INTAKE_DB_PATH=${word(resolve(folder, "intake.db"))}`,
    "node",
    "--no-warnings",
    word(coreEntry),
  ].join(" "),
);
