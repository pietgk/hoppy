import { randomBytes } from "node:crypto";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Schema } from "effect";

/** Scopes one refresh token needs: `gmail.readonly` for the fetch, `gmail.modify` for label write-back. */
export const gmailScopes = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
] as const;

const googleAuthUrl = "https://accounts.google.com/o/oauth2/v2/auth";
const googleTokenUrl = "https://oauth2.googleapis.com/token";
const callbackTimeoutMs = 5 * 60_000;

export class GmailAuthError extends Schema.TaggedError<GmailAuthError>()("GmailAuthError", {
  message: Schema.String,
}) {}

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: GmailAuthError };

const fail = (message: string): { readonly ok: false; readonly error: GmailAuthError } => ({
  ok: false,
  error: new GmailAuthError({ message }),
});

/** Reads `KEY=value` lines. Comments, blank lines and surrounding quotes are handled. */
export const parseEnvText = (text: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    const first = value.charAt(0);
    if (value.length >= 2 && (first === '"' || first === "'") && value.endsWith(first)) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
};

/** Replaces every `KEY=` line, or appends one. Other lines and comments stay as they are. */
export const setEnvValue = (text: string, key: string, value: string): string => {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const assignment = new RegExp(`^\\s*${key}\\s*=`);
  const replaced = lines.map((line) => (assignment.test(line) ? `${key}=${value}` : line));
  if (!replaced.some((line) => line === `${key}=${value}`)) replaced.push(`${key}=${value}`);
  return `${replaced.join("\n")}\n`;
};

export const buildAuthUrl = (input: {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
}): string => {
  const url = new URL(googleAuthUrl);
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: gmailScopes.join(" "),
    access_type: "offline",
    prompt: "consent",
    state: input.state,
  }).toString();
  return url.toString();
};

/** Scopes from `gmailScopes` that a token response did not grant. */
export const missingScopes = (granted: string | undefined): ReadonlyArray<string> => {
  const grantedSet = new Set((granted ?? "").split(" ").filter((scope) => scope !== ""));
  return gmailScopes.filter((scope) => !grantedSet.has(scope));
};

const tokenResponseFields = (body: unknown) => {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const text = (name: string): string | undefined => {
    const value = record[name];
    return typeof value === "string" ? value : undefined;
  };
  return { refreshToken: text("refresh_token"), scope: text("scope"), error: text("error") };
};

/**
 * Exchanges the authorization code. The client secret goes in the request body, never on a
 * command line. Error text carries Google's error code only, never the body.
 */
export const exchangeCode = async (input: {
  readonly code: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly fetch: typeof fetch;
}): Promise<Outcome<{ readonly refreshToken: string }>> => {
  let response: Response;
  try {
    response = await input.fetch(googleTokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: input.code,
        client_id: input.clientId,
        client_secret: input.clientSecret,
        redirect_uri: input.redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    });
  } catch {
    return fail(
      "Could not reach Google's token endpoint. Check the connection and run pnpm gmail:auth again.",
    );
  }
  const body: unknown = await response.json().catch(() => null);
  const fields = tokenResponseFields(body);
  if (!response.ok) {
    const reason = fields.error === undefined ? "" : ` (${fields.error})`;
    return fail(`Google token request failed with status ${response.status}${reason}.`);
  }
  const missing = missingScopes(fields.scope);
  if (missing.length > 0) {
    return fail(
      `Google did not grant ${missing.join(" and ")}. Allow every scope on the consent screen and run pnpm gmail:auth again.`,
    );
  }
  if (fields.refreshToken === undefined || fields.refreshToken === "") {
    return fail(
      "Google returned no refresh token. Remove the app's access at https://myaccount.google.com/permissions, then run pnpm gmail:auth again.",
    );
  }
  return { ok: true, value: { refreshToken: fields.refreshToken } };
};

/** Starts a loopback listener on 127.0.0.1 and waits for Google's redirect with the code. */
const waitForCode = (input: {
  readonly state: string;
  readonly onReady: (redirectUri: string) => void;
}): Promise<Outcome<{ readonly code: string; readonly redirectUri: string }>> =>
  new Promise((resolve) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const code = url.searchParams.get("code");
      const error = url.searchParams.get("error");
      if (code === null && error === null) {
        response.writeHead(404).end();
        return;
      }
      const finish = (
        outcome: Outcome<{ readonly code: string; readonly redirectUri: string }>,
        page: string,
      ) => {
        response.writeHead(outcome.ok ? 200 : 400, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><meta charset="utf-8"><p>${page}</p>`);
        clearTimeout(timer);
        server.close();
        resolve(outcome);
      };
      const redirectUri = `http://127.0.0.1:${portOf(server)}/`;
      if (error !== null) {
        finish(
          fail(`Google sign-in was not completed (${error}).`),
          "Sign-in was not completed. You can close this tab.",
        );
        return;
      }
      if (url.searchParams.get("state") !== input.state) {
        finish(
          fail("The sign-in response did not match this run. Run pnpm gmail:auth again."),
          "Sign-in did not match this run. You can close this tab.",
        );
        return;
      }
      finish(
        { ok: true, value: { code: code ?? "", redirectUri } },
        "Signed in. You can close this tab.",
      );
    });
    const timer = setTimeout(() => {
      server.close();
      resolve(fail("No sign-in finished within five minutes. Run pnpm gmail:auth again."));
    }, callbackTimeoutMs);
    server.listen(0, "127.0.0.1", () => {
      input.onReady(`http://127.0.0.1:${portOf(server)}/`);
    });
  });

const portOf = (server: ReturnType<typeof createServer>): number => {
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

export interface GmailAuthDeps {
  readonly envPath: string;
  readonly fetch: typeof fetch;
  readonly openBrowser: (url: string) => void;
  readonly log: (line: string) => void;
}

/**
 * Runs the Desktop loopback OAuth flow for both Gmail scopes and writes `GMAIL_REFRESH_TOKEN`
 * into the env file. The token is never logged.
 */
export const runGmailAuth = async (
  deps: GmailAuthDeps,
): Promise<Outcome<{ readonly envPath: string }>> => {
  let envText: string;
  try {
    envText = await readFile(deps.envPath, "utf8");
  } catch {
    return fail(
      "No .env file here. Copy .env.example to .env, set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET, then run pnpm gmail:auth again.",
    );
  }
  const values = parseEnvText(envText);
  const clientId = values.get("GMAIL_CLIENT_ID") ?? "";
  const clientSecret = values.get("GMAIL_CLIENT_SECRET") ?? "";
  if (clientId === "" || clientSecret === "") {
    return fail(
      "Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env, then run pnpm gmail:auth again.",
    );
  }

  const state = randomBytes(24).toString("base64url");
  const callback = await waitForCode({
    state,
    onReady: (redirectUri) => {
      const authUrl = buildAuthUrl({ clientId, redirectUri, state });
      deps.log("Opening Google sign-in. If no browser window opens, open this link:");
      deps.log(authUrl);
      deps.openBrowser(authUrl);
    },
  });
  if (!callback.ok) return callback;

  const exchanged = await exchangeCode({
    code: callback.value.code,
    clientId,
    clientSecret,
    redirectUri: callback.value.redirectUri,
    fetch: deps.fetch,
  });
  if (!exchanged.ok) return exchanged;

  const nextEnv = setEnvValue(envText, "GMAIL_REFRESH_TOKEN", exchanged.value.refreshToken);
  try {
    await writeFile(deps.envPath, nextEnv, { mode: 0o600 });
    await chmod(deps.envPath, 0o600);
  } catch {
    return fail(
      `Could not write GMAIL_REFRESH_TOKEN to ${deps.envPath}. Check the file is writable and run pnpm gmail:auth again.`,
    );
  }
  deps.log(`Wrote GMAIL_REFRESH_TOKEN to ${deps.envPath}. The value is not shown.`);
  return { ok: true, value: { envPath: deps.envPath } };
};
