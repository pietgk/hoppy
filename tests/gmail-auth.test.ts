import { chmod, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildAuthUrl,
  type Clipboard,
  exchangeCode,
  gmailScopes,
  missingScopes,
  parseEnvText,
  runGmailAuth,
  setEnvValue,
  writeEnvFile,
} from "../scripts/gmail-auth-core.ts";

// Synthetic values. Not real credentials.
const fixtureClientId = "123456-fixture.apps.googleusercontent.com";
const fixtureClientSecret = "fixture-client-secret";
const fixtureRefreshToken = "1//fixture-refresh-token";
const readonlyScope = "https://www.googleapis.com/auth/gmail.readonly";
const modifyScope = "https://www.googleapis.com/auth/gmail.modify";

const envFixture = [
  "# Local settings. Synthetic values.",
  "HOPPY_CORE_DB_PATH=:memory:",
  `GMAIL_CLIENT_ID=${fixtureClientId}`,
  `GMAIL_CLIENT_SECRET=${fixtureClientSecret}`,
  "GMAIL_REFRESH_TOKEN=",
  "GMAIL_LABEL_IN=Hoppy/In",
  "",
].join("\n");

const tokenResponse = (overrides: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      access_token: "fixture-access-token",
      refresh_token: fixtureRefreshToken,
      scope: `${readonlyScope} ${modifyScope}`,
      token_type: "Bearer",
      ...overrides,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

describe("gmail auth URL", () => {
  it("asks offline for both Gmail scopes through the loopback redirect, without the client secret", () => {
    const url = new URL(
      buildAuthUrl({
        clientId: fixtureClientId,
        redirectUri: "http://127.0.0.1:53000/",
        state: "fixture-state",
      }),
    );

    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe(`${readonlyScope} ${modifyScope}`);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:53000/");
    expect(url.searchParams.get("state")).toBe("fixture-state");
    expect(url.searchParams.has("client_secret")).toBe(false);
  });

  it("names the two scopes Hoppy needs", () => {
    expect(gmailScopes).toEqual([readonlyScope, modifyScope]);
  });
});

describe("env file helpers", () => {
  it("reads KEY=value lines, skipping comments and blanks and unquoting values", () => {
    const values = parseEnvText(
      [
        "# comment",
        "",
        'GMAIL_CLIENT_ID="quoted-id"',
        "GMAIL_CLIENT_SECRET='single'",
        "BARE=plain",
      ].join("\n"),
    );

    expect(values.get("GMAIL_CLIENT_ID")).toBe("quoted-id");
    expect(values.get("GMAIL_CLIENT_SECRET")).toBe("single");
    expect(values.get("BARE")).toBe("plain");
    expect(values.has("# comment")).toBe(false);
  });

  it("replaces the existing refresh token line and keeps every other line", () => {
    const next = setEnvValue(envFixture, "GMAIL_REFRESH_TOKEN", fixtureRefreshToken);

    expect(next).toBe(
      envFixture.replace("GMAIL_REFRESH_TOKEN=\n", `GMAIL_REFRESH_TOKEN=${fixtureRefreshToken}\n`),
    );
  });

  it("appends a key that is absent, once, with no stray blank lines", () => {
    const once = setEnvValue("GMAIL_CLIENT_ID=abc\n\n", "GMAIL_REFRESH_TOKEN", "1//token");
    const twice = setEnvValue(once, "GMAIL_REFRESH_TOKEN", "1//token");

    expect(once).toBe("GMAIL_CLIENT_ID=abc\nGMAIL_REFRESH_TOKEN=1//token\n");
    expect(twice).toBe(once);
  });
});

describe("granted scopes", () => {
  it("reports the Gmail scope a token response left out", () => {
    expect(missingScopes(readonlyScope)).toEqual([modifyScope]);
  });

  it("reports nothing missing when both scopes were granted", () => {
    expect(missingScopes(`${modifyScope} ${readonlyScope}`)).toEqual([]);
  });
});

describe("token exchange", () => {
  it("sends the code and client secret in the request body and returns the refresh token", async () => {
    const seen: Array<{ url: string; body: string }> = [];
    const result = await exchangeCode({
      code: "fixture-code",
      clientId: fixtureClientId,
      clientSecret: fixtureClientSecret,
      redirectUri: "http://127.0.0.1:53000/",
      fetch: async (url, init) => {
        seen.push({ url: String(url), body: String(init?.body) });
        return tokenResponse();
      },
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.refreshToken).toBe(fixtureRefreshToken);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://oauth2.googleapis.com/token");
    const body = new URLSearchParams(seen[0]?.body);
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("fixture-code");
    expect(body.get("client_secret")).toBe(fixtureClientSecret);
  });

  it("fails when Google grants only gmail.readonly, so write-back would later fail", async () => {
    const result = await exchangeCode({
      code: "fixture-code",
      clientId: fixtureClientId,
      clientSecret: fixtureClientSecret,
      redirectUri: "http://127.0.0.1:53000/",
      fetch: async () => tokenResponse({ scope: readonlyScope }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain(modifyScope);
  });

  it("fails with a message that says to revoke access when no refresh token came back", async () => {
    const result = await exchangeCode({
      code: "fixture-code",
      clientId: fixtureClientId,
      clientSecret: fixtureClientSecret,
      redirectUri: "http://127.0.0.1:53000/",
      fetch: async () => tokenResponse({ refresh_token: undefined }),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("no refresh token");
  });

  it("fails without echoing the response body when Google rejects the code", async () => {
    const result = await exchangeCode({
      code: "fixture-code",
      clientId: fixtureClientId,
      clientSecret: fixtureClientSecret,
      redirectUri: "http://127.0.0.1:53000/",
      fetch: async () =>
        new Response(
          JSON.stringify({ error: "invalid_grant", error_description: "fixture-secret-echo" }),
          {
            status: 400,
          },
        ),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toBe(
        "Google token request failed with status 400 (invalid_grant).",
      );
      expect(result.error.message).not.toContain("fixture-secret-echo");
    }
  });
});

describe("runGmailAuth", () => {
  let directory: string;
  let envPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "gmail-auth-test-"));
    envPath = join(directory, ".env");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  /** Stands in for the user's browser: Google redirects to the loopback address with a code. */
  const signInWith =
    (state?: string) =>
    (authUrl: string): void => {
      const url = new URL(authUrl);
      const redirect = new URL(url.searchParams.get("redirect_uri") ?? "");
      redirect.searchParams.set("code", "fixture-code");
      redirect.searchParams.set("state", state ?? url.searchParams.get("state") ?? "");
      void fetch(redirect);
    };

  /** A clipboard that keeps its text in memory and records every write. */
  const memoryClipboard = () => {
    const writes: string[] = [];
    let text = "";
    const clipboard: Clipboard = {
      write: async (next) => {
        writes.push(next);
        text = next;
        return true;
      },
      read: async () => text,
    };
    return { clipboard, writes };
  };

  const writeEnvDeps = {
    deliver: "env-file",
    environment: {},
    prompt: undefined,
    clipboard: undefined,
    clipboardMs: 0,
  } as const;

  it("signs in through the loopback callback and writes the refresh token without logging it", async () => {
    await writeFile(envPath, envFixture);
    await chmod(envPath, 0o644);
    const logged: string[] = [];
    const tokenBodies: string[] = [];

    const result = await runGmailAuth({
      ...writeEnvDeps,
      envPath,
      log: (line) => logged.push(line),
      fetch: async (_url, init) => {
        tokenBodies.push(String(init?.body));
        return tokenResponse();
      },
      openBrowser: signInWith(),
    });

    expect(result.ok).toBe(true);
    const written = await readFile(envPath, "utf8");
    expect(written).toBe(
      envFixture.replace("GMAIL_REFRESH_TOKEN=\n", `GMAIL_REFRESH_TOKEN=${fixtureRefreshToken}\n`),
    );
    expect((await stat(envPath)).mode & 0o777).toBe(0o600);
    expect(tokenBodies).toHaveLength(1);
    expect(logged.join("\n")).not.toContain(fixtureRefreshToken);
    expect(logged.join("\n")).not.toContain(fixtureClientSecret);
  });

  it("rejects a callback whose state does not match this run and leaves .env unchanged", async () => {
    await writeFile(envPath, envFixture);

    const result = await runGmailAuth({
      ...writeEnvDeps,
      envPath,
      log: () => {},
      fetch: async () => tokenResponse(),
      openBrowser: signInWith("wrong-state"),
    });

    expect(result.ok).toBe(false);
    expect(await readFile(envPath, "utf8")).toBe(envFixture);
  });

  it("fails before opening a browser when the client secret is not set and no terminal can ask", async () => {
    await writeFile(
      envPath,
      envFixture.replace(`GMAIL_CLIENT_SECRET=${fixtureClientSecret}`, "GMAIL_CLIENT_SECRET="),
    );
    let opened = false;

    const result = await runGmailAuth({
      ...writeEnvDeps,
      envPath,
      log: () => {},
      fetch: async () => tokenResponse(),
      openBrowser: () => {
        opened = true;
      },
    });

    expect(result.ok).toBe(false);
    expect(opened).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("GMAIL_CLIENT_SECRET");
  });

  // The user moved the Gmail keys out of .env into Infinitary's Secrets: a new token goes to the
  // clipboard for the hoppy integration's command and never into a file or the log.
  it("copies the new token to the clipboard as the integration word, leaves .env alone, and clears it after the wait", async () => {
    const envWithoutGmail = "# Local settings. Synthetic values.\nHOPPY_CORE_DB_PATH=:memory:\n";
    await writeFile(envPath, envWithoutGmail);
    const { clipboard, writes } = memoryClipboard();
    const logged: string[] = [];

    const result = await runGmailAuth({
      envPath,
      deliver: "clipboard",
      environment: {
        GMAIL_CLIENT_ID: fixtureClientId,
        GMAIL_CLIENT_SECRET: fixtureClientSecret,
      },
      prompt: undefined,
      clipboard,
      clipboardMs: 0,
      log: (line) => logged.push(line),
      fetch: async () => tokenResponse(),
      openBrowser: signInWith(),
    });

    expect(result.ok).toBe(true);
    expect(writes).toEqual([`GMAIL_REFRESH_TOKEN=${fixtureRefreshToken}`, ""]);
    expect(await readFile(envPath, "utf8")).toBe(envWithoutGmail);
    expect(await readdir(directory)).toEqual([".env"]);
    expect(logged.join("\n")).not.toContain(fixtureRefreshToken);
    expect(logged.join("\n")).not.toContain(fixtureClientSecret);
  });

  // With the keys gone from .env, the terminal is where the user gives them for a new sign-in.
  it("asks for the client id and, without echo, the client secret when neither the environment nor .env has them", async () => {
    const asked: Array<{ question: string; hidden: boolean }> = [];
    const tokenBodies: string[] = [];
    const { clipboard, writes } = memoryClipboard();

    const result = await runGmailAuth({
      envPath,
      deliver: "clipboard",
      environment: {},
      prompt: async (question, hidden) => {
        asked.push({ question, hidden });
        return hidden ? ` ${fixtureClientSecret} ` : fixtureClientId;
      },
      clipboard,
      clipboardMs: 0,
      log: () => {},
      fetch: async (_url, init) => {
        tokenBodies.push(String(init?.body));
        return tokenResponse();
      },
      openBrowser: signInWith(),
    });

    expect(result.ok).toBe(true);
    expect(asked.map(({ hidden }) => hidden)).toEqual([false, true]);
    const body = new URLSearchParams(tokenBodies[0]);
    expect(body.get("client_id")).toBe(fixtureClientId);
    expect(body.get("client_secret")).toBe(fixtureClientSecret);
    expect(writes[0]).toBe(`GMAIL_REFRESH_TOKEN=${fixtureRefreshToken}`);
  });
});

// The refresh token must never sit in a file other local users can read, also when restricting
// permissions fails: a follow-up to the review of the auth helper, which wrote into an existing
// world-readable .env before its chmod.
describe("writeEnvFile", () => {
  let directory: string;
  let envPath: string;
  const nextEnv = setEnvValue(envFixture, "GMAIL_REFRESH_TOKEN", fixtureRefreshToken);

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "gmail-auth-write-test-"));
    envPath = join(directory, ".env");
    await writeFile(envPath, envFixture);
    await chmod(envPath, 0o644);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("writes the token only into a file readable by its owner alone, then replaces a world-readable .env", async () => {
    const modesAtWrite: number[] = [];
    const watchingOpen: typeof open = async (path, flags, mode) => {
      const handle = await open(path, flags, mode);
      const writeFileOnDisk = handle.writeFile.bind(handle);
      handle.writeFile = async (data, options) => {
        modesAtWrite.push((await handle.stat()).mode & 0o777);
        return writeFileOnDisk(data, options);
      };
      return handle;
    };

    const result = await writeEnvFile(envPath, nextEnv, watchingOpen);

    expect(result.ok).toBe(true);
    expect(modesAtWrite).toEqual([0o600]);
    expect(await readFile(envPath, "utf8")).toBe(nextEnv);
    expect((await stat(envPath)).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual([".env"]);
  });

  const notPrivate: ReadonlyArray<{ readonly name: string; readonly open: typeof open }> = [
    {
      name: "the permission change fails",
      open: async (path, flags, mode) => {
        const handle = await open(path, flags, mode);
        handle.chmod = async () => {
          throw Object.assign(new Error("EPERM: operation not permitted, fchmod"), {
            code: "EPERM",
          });
        };
        return handle;
      },
    },
    {
      // A disk that accepts chmod but keeps every file readable, such as some FAT or network mounts.
      name: "the permission change leaves the file readable by others",
      open: async (path, flags, mode) => {
        const handle = await open(path, flags, mode);
        await handle.chmod(0o644);
        handle.chmod = async () => {};
        return handle;
      },
    },
  ];

  it.each(notPrivate)("writes no token and leaves .env as it was when $name", async (failing) => {
    const result = await writeEnvFile(envPath, nextEnv, failing.open);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain("GMAIL_REFRESH_TOKEN was not written");
    expect(await readFile(envPath, "utf8")).toBe(envFixture);
    expect(await readdir(directory)).toEqual([".env"]);
  });
});
