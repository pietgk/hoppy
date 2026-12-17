#!/usr/bin/env node
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const help = `Usage: hoppy tick|launchd [--dir DIR]
  tick      Ask the running Hoppy integration to fetch, write back and dispatch.
  launchd   Print a per-user LaunchAgent plist without secrets.
DIR must match the integration's private HOPPY_TICK_DIR (default ~/.hoppy).`;

const xml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const main = () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      dir: { type: "string" },
    },
  });
  if (values.help) return console.log(help);
  const [command] = positionals;
  if (positionals.length !== 1 || (command !== "tick" && command !== "launchd")) {
    process.exitCode = 2;
    return console.error(help);
  }
  const dir = resolve(values.dir ?? join(homedir(), ".hoppy"));
  const path = join(dir, "tick.sock");
  if (Buffer.byteLength(path) > 103) {
    process.exitCode = 2;
    return console.error("Choose a shorter HOPPY_TICK_DIR.");
  }
  if (command === "launchd") {
    const args = [
      process.execPath,
      "--no-warnings",
      fileURLToPath(import.meta.url),
      "tick",
      "--dir",
      dir,
    ];
    return console.log(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>org.hoppy.tick</string>
  <key>ProgramArguments</key><array>
    ${args.map((arg) => `<string>${xml(arg)}</string>`).join("\n    ")}
  </array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>60</integer>
</dict></plist>`);
  }
  const socket = createConnection(path);
  let reply = "";
  socket.setTimeout(120000, () => socket.destroy());
  socket.once("connect", () => socket.write("T"));
  socket.on("data", (data) => {
    reply += data;
    if (reply.length > 6) socket.destroy();
  });
  socket.once("error", () => socket.destroy());
  socket.once("close", () => {
    if (reply === "ok" || reply === "busy") return console.log(`Hoppy tick: ${reply}`);
    process.exitCode = 1;
    console.error(
      reply === "failed"
        ? "Hoppy tick failed. Check the integration log."
        : "No reply. Check Infinitary, the Hoppy listening rule and HOPPY_TICK_DIR.",
    );
  });
};
try {
  main();
} catch {
  process.exitCode = 2;
  console.error(help);
}
