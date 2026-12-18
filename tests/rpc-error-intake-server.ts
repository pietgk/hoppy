/**
 * Stand-in for Hoppy intake that speaks newline-delimited JSON-RPC by hand, so it can answer
 * one request with a JSON-RPC error carrying a code, as a server does for a request it cannot
 * serve. `get_intake` always gets that error; `list_new_intakes` answers with one message.
 * The tool-based stand-in cannot do this: its server turns every handler failure into a tool
 * result, never a JSON-RPC error.
 */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const spawnLog = process.env.FAKE_INTAKE_SPAWN_LOG;
if (spawnLog !== undefined) appendFileSync(spawnLog, "started\n");

const example = {
  id: "gmail_examplemessage1",
  sourceType: "gmail",
  dedupeKey: "gmail\u001fexamplemessage1",
  sourceId: "src_gmail",
  externalId: "examplemessage1",
  kind: "gmail",
  routedTo: [] as Array<string>,
  firstSeenAt: "2024-01-01T00:00:00.000Z",
  deliveredAt: null,
  title: "Application received — Example Co",
  summary: "Thanks for applying to Example Co",
};
const tool = (name: string) => ({ name, inputSchema: { type: "object" } });
const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line) as { id?: number; method: string; params?: { name?: string } };
  if (request.id === undefined) return;
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id: request.id, result });
  if (request.method === "initialize") {
    reply({
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "rpc-error-intake", version: "0.0.0" },
    });
  } else if (request.method === "tools/list") {
    reply({ tools: ["list_new_intakes", "get_intake", "request_writeback"].map(tool) });
  } else if (request.params?.name === "list_new_intakes") {
    const structuredContent = { intakes: [example] };
    reply({
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
      structuredContent,
    });
  } else {
    send({
      jsonrpc: "2.0",
      id: request.id,
      error: { code: -32603, message: "Example server error" },
    });
  }
});
