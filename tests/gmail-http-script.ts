import { Effect, Layer } from "effect";
import type { HttpClientRequest } from "effect/http";
import { type HttpBody, HttpClient, HttpClientResponse } from "effect/http";

export type GmailScript =
  | "live"
  | "single"
  | "replay"
  | "later"
  | "invalid"
  | "missing-label"
  | "expired"
  | "quota"
  | "auth-forbidden"
  | "rate"
  | "server"
  | "deleted"
  | "unauthorized-once"
  | "alerts"
  | "alerts-search-refused";

const requestText = (body: HttpBody.HttpBody): string => {
  if (body._tag === "Uint8Array") return body.text ?? new TextDecoder().decode(body.body);
  return "";
};

const jsonResponse = (
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    }),
  );

/**
 * Placeholder mail for the `alerts` script. alertmessage1 is an unlabelled alert, alertmessage2
 * a sender Gmail's `from:` would also match but that is not the listed address, and
 * alertmessage3 an alert that also carries the Hoppy/In label, and alertmessage4 and 5 mail whose
 * display name holds the listed address: 4 carries the label, 5 is found only by search.
 * jobsmessage1 comes from a second subscribed sender, and strangermessage1 from a sender no
 * subscription names.
 */
const alertMessages: Record<
  string,
  { from: string; labelIds: Array<string>; outsideSearch?: true }
> = {
  alertmessage1: { from: "Example Alerts <alerts@example.com>", labelIds: ["INBOX"] },
  alertmessage2: { from: "alerts@example.com.example.net", labelIds: ["INBOX"] },
  alertmessage3: { from: "alerts@example.com", labelIds: ["INBOX", "Label_1"] },
  // The listed address sits inside a quoted display name; the sender is someone else.
  alertmessage4: {
    from: '"<alerts@example.com>" <other@example.net>',
    labelIds: ["INBOX", "Label_1"],
  },
  alertmessage5: { from: '"<alerts@example.com>" <other@example.net>', labelIds: ["INBOX"] },
  // Labelled mail from the subscribed sender that is older than any search window.
  alertmessage6: {
    from: "alerts@example.com",
    labelIds: ["INBOX", "Label_1"],
    outsideSearch: true,
  },
  jobsmessage1: { from: "Example Jobs <jobs@example.org>", labelIds: ["INBOX"] },
  strangermessage1: { from: "stranger@example.net", labelIds: ["INBOX"] },
};

/**
 * What Gmail's `from:(a OR b)` returns: any mail whose From header holds a term, which is
 * looser than the address, so display names and longer addresses match too.
 */
const searchResult = (query: string): Array<string> => {
  const terms = /from:\(([^)]*)\)/.exec(query)?.[1]?.split(" OR ") ?? [];
  return Object.entries(alertMessages)
    .filter(
      ([, mail]) =>
        mail.outsideSearch !== true && terms.some((term) => mail.from.toLowerCase().includes(term)),
    )
    .map(([id]) => id);
};

const messageResponse = (id: string) => {
  const alert = alertMessages[id];
  const subjects: Record<string, string> = {
    examplemessage1: "Application received — Example Co",
    examplemessage2: "Second note — Example Co",
    examplemessage3: "Interview hold — Example Co",
    examplemessage4: "Saved role — Example Co",
    alertmessage1: "3 new roles at Example Co",
    alertmessage2: "Look-alike sender",
    alertmessage3: "Roles you saved at Example Co",
    alertmessage4: "Labelled mail with a spoofed name",
    alertmessage5: "Unlabelled mail with a spoofed name",
    alertmessage6: "Older roles at Example Co",
    jobsmessage1: "New postings at Example Org",
    strangermessage1: "Unrelated newsletter",
  };
  const labelId = id === "examplemessage4" ? "Label_4" : "Label_1";
  return {
    id,
    threadId: `thread-${id}`,
    historyId: id === "examplemessage3" ? "150" : id === "examplemessage4" ? "80" : "90",
    labelIds: alert?.labelIds ?? [labelId],
    snippet:
      id === "examplemessage4"
        ? "Saved for later at Example Co"
        : "Thanks for applying to Example Co",
    internalDate: "1700000000000",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: subjects[id] ?? "" },
        { name: "From", value: alert?.from ?? "hiring@example.com" },
        { name: "To", value: "private-inbox@example.com" },
      ],
    },
  };
};

/**
 * What the scripted mailbox keeps of write-back: the label it created, every message it was
 * asked to label, and how many label requests to refuse first. A refusal is a 403 that is not
 * a quota, which Hoppy treats as rejected credentials and does not retry within the call.
 */
export type ModifyOutcome = "applied" | "refused" | "hung";

export interface ScriptedMailbox {
  readonly createdLabels: Array<string>;
  readonly labeled: Array<{
    readonly messageId: string;
    readonly labelIds: ReadonlyArray<string>;
    /** The Authorization header the request carried, so a call without a token is visible. */
    readonly authorization: string | undefined;
  }>;
  modifyRefusals: number;
  /** Every label request in order, so a refused or hanging attempt counts, not only a success. */
  readonly modifyAttempts: Array<ModifyOutcome>;
  /** When true, a label request never answers, as a stalled connection would. */
  modifyHangs: boolean;
  /** Called when a history response reports the message as added again, so a parent can count replays. */
  readonly onHistory?: () => void;
  /** Called for every write request, so a child process can report to its parent. */
  readonly onWrite?: (entry: {
    readonly path: string;
    readonly body: unknown;
    readonly authorization: string | undefined;
    readonly outcome: ModifyOutcome;
  }) => void;
}

export const newMailbox = (modifyRefusals = 0): ScriptedMailbox => ({
  createdLabels: [],
  labeled: [],
  modifyRefusals,
  modifyAttempts: [],
  modifyHangs: false,
});

const handledLabelId = "Label_H";

/** Scripted Gmail and token HTTP responses. It does not retry or walk history. */
export const scriptedGmail = (
  urls: Array<string>,
  tokenBodies: Array<string>,
  script: GmailScript,
  mailbox: ScriptedMailbox = newMailbox(),
) => {
  let labelStrikes = 0;
  let unauthorizedSent = false;
  return Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => {
      urls.push(url.href);
      if (url.origin === "https://oauth2.googleapis.com") {
        tokenBodies.push(requestText(request.body));
        if (script === "invalid") {
          return Effect.succeed(jsonResponse(request, 400, { error: "invalid_grant" }));
        }
        return Effect.succeed(
          jsonResponse(request, 200, {
            access_token: "example-access-token",
            token_type: "Bearer",
            expires_in: 3600,
          }),
        );
      }
      // Gmail rejects the first API request with 401, as it does for a disabled client secret's token.
      if (script === "unauthorized-once" && !unauthorizedSent) {
        unauthorizedSent = true;
        return Effect.succeed(jsonResponse(request, 401, { error: { code: 401 } }));
      }
      if (request.method === "POST" && url.pathname.endsWith("/labels")) {
        const body: unknown = JSON.parse(requestText(request.body));
        mailbox.onWrite?.({
          path: url.pathname,
          body,
          authorization: request.headers.authorization,
          outcome: "applied",
        });
        const name = (body as { name: string }).name;
        mailbox.createdLabels.push(name);
        return Effect.succeed(jsonResponse(request, 200, { id: handledLabelId, name }));
      }
      if (request.method === "POST" && url.pathname.endsWith("/modify")) {
        const body = JSON.parse(requestText(request.body)) as { addLabelIds: Array<string> };
        const authorization = request.headers.authorization;
        const outcome: ModifyOutcome = mailbox.modifyHangs
          ? "hung"
          : mailbox.modifyRefusals > 0
            ? "refused"
            : "applied";
        mailbox.modifyAttempts.push(outcome);
        mailbox.onWrite?.({ path: url.pathname, body, authorization, outcome });
        if (outcome === "hung") return Effect.never;
        if (outcome === "refused") {
          mailbox.modifyRefusals -= 1;
          return Effect.succeed(
            jsonResponse(request, 403, {
              error: { errors: [{ reason: "insufficientPermissions" }] },
            }),
          );
        }
        const messageId = url.pathname.split("/").at(-2) ?? "";
        mailbox.labeled.push({ messageId, labelIds: body.addLabelIds, authorization });
        return Effect.succeed(
          jsonResponse(request, 200, { id: messageId, labelIds: ["Label_1", ...body.addLabelIds] }),
        );
      }
      if (url.pathname.endsWith("/labels")) {
        labelStrikes += 1;
        if (script === "quota" && labelStrikes <= 2) {
          const reason = labelStrikes === 1 ? "userRateLimitExceeded" : "rateLimitExceeded";
          return Effect.succeed(jsonResponse(request, 403, { error: { errors: [{ reason }] } }));
        }
        if (script === "auth-forbidden") {
          return Effect.succeed(
            jsonResponse(request, 403, {
              error: { errors: [{ reason: "insufficientPermissions" }] },
            }),
          );
        }
        if (script === "rate" && labelStrikes === 1) {
          return Effect.succeed(
            jsonResponse(request, 429, { error: { code: 429 } }, { "retry-after": "2" }),
          );
        }
        if (script === "server") {
          return Effect.succeed(jsonResponse(request, 503, { error: { code: 503 } }));
        }
        const labels =
          script === "missing-label"
            ? [{ id: "Label_9", name: "Other" }]
            : script === "later"
              ? [
                  { id: "Label_1", name: "Hoppy/In" },
                  { id: "Label_4", name: "Hoppy/Later" },
                ]
              : [
                  { id: "Label_9", name: "Other" },
                  { id: "Label_1", name: "Hoppy/In" },
                  ...mailbox.createdLabels.map((name) => ({ id: handledLabelId, name })),
                ];
        return Effect.succeed(jsonResponse(request, 200, { labels }));
      }
      if (script === "expired" && url.pathname.endsWith("/history")) {
        return Effect.succeed(jsonResponse(request, 404, { error: { code: 404 } }));
      }
      if (url.pathname.endsWith("/profile")) {
        return Effect.succeed(
          jsonResponse(request, 200, {
            emailAddress: "profile-address@example.com",
            historyId: "100",
          }),
        );
      }
      if (url.pathname.endsWith("/messages")) {
        if (script === "alerts-search-refused" && url.searchParams.has("q")) {
          return Effect.succeed(
            jsonResponse(request, 403, {
              error: { errors: [{ reason: "insufficientPermissions" }] },
            }),
          );
        }
        if (script === "alerts" || script === "alerts-search-refused") {
          const found = url.searchParams.has("q")
            ? searchResult(url.searchParams.get("q") ?? "")
            : ["examplemessage1", "alertmessage3", "alertmessage4", "alertmessage6"];
          return Effect.succeed(
            jsonResponse(request, 200, {
              messages: found.map((id) => ({ id, threadId: `thread-${id}` })),
            }),
          );
        }
        if (script === "single" || script === "replay" || script === "unauthorized-once") {
          return Effect.succeed(
            jsonResponse(request, 200, {
              messages: [{ id: "examplemessage1", threadId: "threadexample1" }],
            }),
          );
        }
        if (script === "later") {
          return Effect.succeed(
            jsonResponse(request, 200, {
              messages: [{ id: "examplemessage4", threadId: "threadexample4" }],
            }),
          );
        }
        if (url.searchParams.get("pageToken") === "p2") {
          return Effect.succeed(
            jsonResponse(request, 200, {
              messages: [{ id: "examplemessage2", threadId: "threadexample2" }],
            }),
          );
        }
        return Effect.succeed(
          jsonResponse(request, 200, {
            messages: [{ id: "examplemessage1", threadId: "threadexample1" }],
            nextPageToken: "p2",
          }),
        );
      }
      if (
        url.pathname.endsWith("/history") &&
        (script === "single" || script === "unauthorized-once" || script === "alerts")
      ) {
        return Effect.succeed(jsonResponse(request, 200, { historyId: "200", history: [] }));
      }
      // Every fetch after the first reports the same message as added again, as Gmail can.
      if (url.pathname.endsWith("/history") && script === "replay") {
        mailbox.onHistory?.();
        return Effect.succeed(
          jsonResponse(request, 200, {
            historyId: "200",
            history: [
              {
                messagesAdded: [
                  {
                    message: {
                      id: "examplemessage1",
                      threadId: "threadexample1",
                      labelIds: ["Label_1"],
                    },
                  },
                ],
              },
            ],
          }),
        );
      }
      if (url.pathname.endsWith("/history")) {
        return Effect.succeed(
          jsonResponse(request, 200, {
            historyId: "200",
            history: [
              {
                messagesAdded: [
                  {
                    message: {
                      id: "examplemessage3",
                      threadId: "threadexample3",
                      labelIds: ["Label_1"],
                    },
                  },
                  {
                    message: {
                      id: "examplemessageother",
                      threadId: "threadother",
                      labelIds: ["Label_9"],
                    },
                  },
                ],
              },
            ],
          }),
        );
      }
      const id = url.pathname.split("/").at(-1) ?? "";
      if (script === "deleted" && id === "examplemessage2") {
        return Effect.succeed(jsonResponse(request, 404, { error: { code: 404 } }));
      }
      if (url.pathname.includes("/messages/")) {
        return Effect.succeed(jsonResponse(request, 200, messageResponse(id)));
      }
      return Effect.succeed(jsonResponse(request, 599, { unexpected: url.pathname }));
    }),
  );
};
