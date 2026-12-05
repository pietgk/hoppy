// Run with `pnpm gmail:auth`. Signs in to Google once for gmail.readonly and gmail.modify and
// writes GMAIL_REFRESH_TOKEN into the repository's .env. The token is never printed.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runGmailAuth } from "./gmail-auth-core.ts";

const openBrowser = (url: string): void => {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], { stdio: "ignore", detached: true });
  child.on("error", () => {
    console.log("No browser opened. Open the link above by hand.");
  });
  child.unref();
};

const result = await runGmailAuth({
  envPath: fileURLToPath(new URL("../.env", import.meta.url)),
  fetch,
  openBrowser,
  log: (line) => console.log(line),
});

if (!result.ok) {
  console.error(result.error.message);
  process.exitCode = 1;
}
