// Run with `pnpm gmail:auth`. Signs in to Google once for gmail.readonly and gmail.modify and copies
// GMAIL_REFRESH_TOKEN=<token> to the clipboard, to paste into the hoppy integration's command in
// Infinitary, which keeps it in its Secrets. `pnpm gmail:auth --write-env` writes the token into
// the repository's .env instead, for runs outside Infinitary. The token is never printed.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { type Clipboard, runGmailAuth } from "./gmail-auth-core.ts";

/** Infinitary's own Copy value clears the clipboard after the same 90 seconds. */
const clipboardMs = 90_000;

const flags = process.argv.slice(2);
const unknown = flags.filter((flag) => flag !== "--write-env");
if (unknown.length > 0) {
  console.error(
    `Unknown argument ${unknown.join(" ")}. Run pnpm gmail:auth or pnpm gmail:auth --write-env.`,
  );
  process.exit(1);
}

const openBrowser = (url: string): void => {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], { stdio: "ignore", detached: true });
  child.on("error", () => {
    console.log("No browser opened. Open the link above by hand.");
  });
  child.unref();
};

/** Runs a command with `input` on its stdin, so a value never appears in a process listing. */
const run = (command: string, input: string): Promise<{ ok: boolean; stdout: string }> =>
  new Promise((resolve) => {
    const child = spawn(command, [], { stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", () => resolve({ ok: false, stdout: "" }));
    child.on("close", (code) => resolve({ ok: code === 0, stdout }));
    child.stdin.end(input);
  });

const clipboard: Clipboard | undefined =
  process.platform === "darwin"
    ? {
        write: async (text) => (await run("pbcopy", text)).ok,
        read: async () => {
          const pasted = await run("pbpaste", "");
          return pasted.ok ? pasted.stdout : undefined;
        },
      }
    : undefined;

const ask = async (question: string, hidden: boolean): Promise<string> => {
  // readline echoes each key to its output and redraws the prompt there, so a hidden answer gets
  // an output that drops both and its question is written beside it.
  const output = hidden
    ? new Writable({ write: (_chunk, _encoding, done) => done() })
    : process.stdout;
  if (hidden) process.stdout.write(question);
  const reader = createInterface({ input: process.stdin, output, terminal: true });
  reader.on("SIGINT", () => {
    reader.close();
    process.exit(130);
  });
  try {
    return await reader.question(hidden ? "" : question);
  } finally {
    reader.close();
    if (hidden) process.stdout.write("\n");
  }
};

const result = await runGmailAuth({
  envPath: fileURLToPath(new URL("../.env", import.meta.url)),
  deliver: flags.includes("--write-env") ? "env-file" : "clipboard",
  environment: process.env,
  prompt: process.stdin.isTTY ? ask : undefined,
  clipboard,
  clipboardMs,
  fetch,
  openBrowser,
  log: (line) => console.log(line),
});

if (!result.ok) {
  console.error(result.error.message);
  process.exitCode = 1;
}
