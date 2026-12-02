import { Context, Effect, Layer, Redacted, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

/** Default in-label. `GMAIL_LABEL_IN` overrides it. */
export const defaultGmailLabelIn = "Hoppy/In";

/**
 * Fixed failure text. Credential values, mailbox addresses, and message
 * bodies never go into these strings.
 */
export const gmailAccessMessages = {
  tokenRequestFailed: "Gmail token request failed",
  requestFailed: "Gmail request failed",
  unreadable: "Gmail response could not be read",
  labelMissing: "Gmail label was not found",
  historyExpired: "Gmail history cursor expired",
  historyRelisted: "Gmail history cursor expired; listed the label again",
  pageLimit: "Gmail list exceeded the page limit",
  messageMissing: "Gmail message was not found",
  rateLimited: "Gmail rate limit was reached",
  unavailable: "Gmail was unavailable",
} as const;

export const gmailRequestFailed = (status: number): string =>
  `${gmailAccessMessages.requestFailed} (${status})`;

/** Blank or non-string values fall back to {@link defaultGmailLabelIn}. */
export const labelFrom = (value: unknown): string => {
  if (typeof value !== "string") return defaultGmailLabelIn;
  const trimmed = value.trim();
  return trimmed === "" ? defaultGmailLabelIn : trimmed;
};

const CredentialInput = Schema.Struct({
  clientId: Schema.UndefinedOr(Schema.String),
  clientSecret: Schema.UndefinedOr(Schema.String),
  refreshToken: Schema.UndefinedOr(Schema.String),
});

export interface GmailCredentials {
  readonly clientId: Redacted.Redacted<string>;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly refreshToken: Redacted.Redacted<string>;
}

/** Decodes credential fields. A schema failure becomes a missing-credentials error. */
export const credentialsFrom = (input: {
  readonly clientId: string | undefined;
  readonly clientSecret: string | undefined;
  readonly refreshToken: string | undefined;
}) =>
  Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(CredentialInput)(input).pipe(
      Effect.mapError(() => new GmailCredentialsError({ reason: "missing" })),
    );
    const clientId = decoded.clientId?.trim() ?? "";
    const clientSecret = decoded.clientSecret?.trim() ?? "";
    const refreshToken = decoded.refreshToken?.trim() ?? "";
    if (clientId === "" || clientSecret === "" || refreshToken === "") {
      return yield* Effect.fail(new GmailCredentialsError({ reason: "missing" }));
    }
    return {
      clientId: Redacted.make(clientId),
      clientSecret: Redacted.make(clientSecret),
      refreshToken: Redacted.make(refreshToken),
    };
  });

export interface GmailSettingsShape {
  readonly labelIn: string;
  readonly loadCredentials: Effect.Effect<GmailCredentials, GmailCredentialsError>;
}

/** Label and credentials for the Gmail intake source. The live layer reads the environment. */
export class GmailSettings extends Context.Service<GmailSettings, GmailSettingsShape>()(
  "@hoppy/intake/GmailSettings",
) {}

export const GmailSettingsLive = Layer.effect(
  GmailSettings,
  Effect.sync(() => ({
    labelIn: labelFrom(process.env.GMAIL_LABEL_IN),
    loadCredentials: Effect.suspend(() =>
      credentialsFrom({
        clientId: process.env.GMAIL_CLIENT_ID,
        clientSecret: process.env.GMAIL_CLIENT_SECRET,
        refreshToken: process.env.GMAIL_REFRESH_TOKEN,
      }),
    ),
  })),
);

export class GmailCredentialsError extends Schema.TaggedError<GmailCredentialsError>()(
  "GmailCredentialsError",
  {
    reason: Schema.Literals(["missing", "invalid"]),
  },
) {}

export class GmailAccessError extends Schema.TaggedError<GmailAccessError>()("GmailAccessError", {
  message: Schema.String,
}) {}

/** Quota and transient Gmail failures. These are retried. Auth failures are not. */
export class GmailRateLimitError extends Schema.TaggedError<GmailRateLimitError>()(
  "GmailRateLimitError",
  {
    reason: Schema.Literals(["quota", "unavailable"]),
  },
) {}

const quotaReasons = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

/** Three retries after the first attempt, with exponential backoff. */
const transientRetry = Schedule.exponential("20 millis").pipe(Schedule.upTo({ times: 3 }));

const retryTransient = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.retry({
      while: (error: E) =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "GmailRateLimitError",
      schedule: transientRetry,
    }),
  );

/** Fields kept from a Gmail message. Anything else in the API response is dropped. */
export const GmailMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  historyId: Schema.String,
  label: Schema.String,
  subject: Schema.String,
  from: Schema.String,
  snippet: Schema.String,
  internalDate: Schema.String,
});
export type GmailMessage = typeof GmailMessage.Type;

export const GmailPage = Schema.Struct({
  messages: Schema.Array(GmailMessage),
  cursor: Schema.String,
  /** Set when a failed history cursor was replaced by a full label listing. */
  notice: Schema.NullOr(Schema.String),
});
export type GmailPage = typeof GmailPage.Type;

export interface GmailClientShape {
  readonly fetchLabeled: (input: {
    readonly label: string;
    readonly cursor: string | null;
  }) => Effect.Effect<GmailPage, GmailCredentialsError | GmailAccessError | GmailRateLimitError>;
}

/** Gmail access. Tests provide an in-memory layer; the live layer calls the API. */
export class GmailClient extends Context.Service<GmailClient, GmailClientShape>()(
  "@hoppy/intake/GmailClient",
) {}

export type GmailFakeFailure = "quota" | "unavailable" | "auth";

export interface GmailMailbox {
  readonly messages: Array<GmailMessage>;
  historyId: string;
  /** Cursors that behave like a Gmail history 404. The fake lists the label instead. */
  readonly expiredCursors?: ReadonlyArray<string>;
  /** Message ids skipped as if messages.get returned 404. */
  readonly deletedIds?: ReadonlyArray<string>;
  /**
   * Consumed one per attempt. `quota` and `unavailable` are retried.
   * `auth` is a rejected credential and is not retried.
   */
  failures?: Array<GmailFakeFailure>;
  attempts?: number;
}

const byId = (messages: ReadonlyArray<GmailMessage>): Array<GmailMessage> =>
  [...messages].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

const historyOrder = (left: string, right: string): number | undefined => {
  if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) return undefined;
  const a = BigInt(left);
  const b = BigInt(right);
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const visibleMessages = (mailbox: GmailMailbox, label: string): Array<GmailMessage> => {
  const deleted = new Set(mailbox.deletedIds ?? []);
  return byId(
    mailbox.messages.filter((message) => message.label === label && !deleted.has(message.id)),
  );
};

const listMailbox = (
  mailbox: GmailMailbox,
  input: { readonly label: string; readonly cursor: string | null },
): Effect.Effect<GmailPage, GmailAccessError> =>
  Effect.gen(function* () {
    const labeled = visibleMessages(mailbox, input.label);
    const cursor = input.cursor?.trim() ?? "";
    const expired =
      cursor !== "" &&
      (mailbox.expiredCursors?.includes(cursor) === true ||
        historyOrder(cursor, cursor) === undefined);
    if (cursor === "" || expired) {
      return {
        messages: labeled,
        cursor: mailbox.historyId,
        notice: expired ? gmailAccessMessages.historyRelisted : null,
      };
    }
    const fresh = labeled.filter((message) => historyOrder(cursor, message.historyId) === -1);
    return { messages: byId(fresh), cursor: mailbox.historyId, notice: null };
  });

/**
 * In-memory mailbox. A null cursor lists every message with the label.
 * A history cursor lists only messages whose history id is newer.
 * An expired cursor lists the label again and sets a notice.
 * Quota and unavailable failures are retried; an auth failure is not.
 */
export const gmailClientLayer = (mailbox: GmailMailbox): Layer.Layer<GmailClient> =>
  Layer.succeed(GmailClient, {
    fetchLabeled: (input) =>
      retryTransient(
        Effect.gen(function* () {
          mailbox.attempts = (mailbox.attempts ?? 0) + 1;
          const failure = mailbox.failures?.shift();
          if (failure === "quota" || failure === "unavailable") {
            return yield* Effect.fail(new GmailRateLimitError({ reason: failure }));
          }
          if (failure === "auth") {
            return yield* Effect.fail(new GmailCredentialsError({ reason: "invalid" }));
          }
          return yield* listMailbox(mailbox, input);
        }),
      ),
  });

const tokenUrl = "https://oauth2.googleapis.com/token";
const gmailRoot = "https://gmail.googleapis.com/gmail/v1/users/me";
const maxPages = 100;

const TokenBody = Schema.Struct({
  access_token: Schema.NonEmptyString,
});

const LabelList = Schema.Struct({
  labels: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
      }),
    ),
  ),
  nextPageToken: Schema.optional(Schema.String),
});

const Profile = Schema.Struct({
  historyId: Schema.NonEmptyString,
});

const MessageRef = Schema.Struct({
  id: Schema.String,
  threadId: Schema.optional(Schema.String),
  labelIds: Schema.optional(Schema.Array(Schema.String)),
});

const MessageList = Schema.Struct({
  messages: Schema.optional(Schema.Array(MessageRef)),
  nextPageToken: Schema.optional(Schema.String),
});

const HistoryList = Schema.Struct({
  historyId: Schema.optional(Schema.String),
  nextPageToken: Schema.optional(Schema.String),
  history: Schema.optional(
    Schema.Array(
      Schema.Struct({
        messagesAdded: Schema.optional(
          Schema.Array(
            Schema.Struct({
              message: MessageRef,
            }),
          ),
        ),
        labelsAdded: Schema.optional(
          Schema.Array(
            Schema.Struct({
              message: MessageRef,
              labelIds: Schema.optional(Schema.Array(Schema.String)),
            }),
          ),
        ),
      }),
    ),
  ),
});

const MessageResponse = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  historyId: Schema.String,
  labelIds: Schema.optional(Schema.Array(Schema.String)),
  snippet: Schema.optional(Schema.String),
  internalDate: Schema.optional(Schema.String),
  payload: Schema.optional(
    Schema.Struct({
      headers: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            value: Schema.String,
          }),
        ),
      ),
    }),
  ),
});

const GoogleErrorBody = Schema.Struct({
  error: Schema.optional(
    Schema.Struct({
      errors: Schema.optional(
        Schema.Array(
          Schema.Struct({
            reason: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
});

type Query = Array<readonly [string, string]>;

const nextToken = (value: string | undefined): string | null => {
  const token = value?.trim() ?? "";
  return token === "" ? null : token;
};

const headerValue = (
  headers: ReadonlyArray<{ readonly name: string; readonly value: string }> | undefined,
  name: string,
): string => headers?.find((item) => item.name.toLowerCase() === name)?.value ?? "";

const isQuotaResponse = (response: { readonly json: Effect.Effect<unknown, unknown> }) =>
  response.json.pipe(
    Effect.flatMap((json) =>
      Schema.decodeUnknownEffect(GoogleErrorBody)(json).pipe(
        Effect.map(
          (body) =>
            body.error?.errors?.some(
              (item) => item.reason !== undefined && quotaReasons.has(item.reason),
            ) === true,
        ),
      ),
    ),
    Effect.catch(() => Effect.succeed(false)),
  );

const gmailGet = <S extends Schema.Constraint>(
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  path: string,
  urlParams: Query,
  schema: S,
  notFound: string,
) =>
  retryTransient(
    Effect.gen(function* () {
      const response = yield* client
        .get(`${gmailRoot}${path}`, {
          headers: { authorization: `Bearer ${Redacted.value(accessToken)}` },
          urlParams,
        })
        .pipe(
          Effect.mapError(
            () => new GmailAccessError({ message: gmailAccessMessages.requestFailed }),
          ),
        );
      if (response.status === 401) {
        return yield* Effect.fail(new GmailCredentialsError({ reason: "invalid" }));
      }
      if (response.status === 403) {
        const quota = yield* isQuotaResponse(response);
        if (quota) {
          return yield* Effect.fail(new GmailRateLimitError({ reason: "quota" }));
        }
        return yield* Effect.fail(new GmailCredentialsError({ reason: "invalid" }));
      }
      if (response.status === 429) {
        return yield* Effect.fail(new GmailRateLimitError({ reason: "unavailable" }));
      }
      if (response.status === 404) {
        return yield* Effect.fail(new GmailAccessError({ message: notFound }));
      }
      if (response.status >= 500 && response.status <= 599) {
        return yield* Effect.fail(new GmailRateLimitError({ reason: "unavailable" }));
      }
      if (response.status !== 200) {
        return yield* Effect.fail(
          new GmailAccessError({ message: gmailRequestFailed(response.status) }),
        );
      }
      const json = yield* response.json.pipe(
        Effect.mapError(() => new GmailAccessError({ message: gmailAccessMessages.unreadable })),
      );
      return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError(() => new GmailAccessError({ message: gmailAccessMessages.unreadable })),
      );
    }),
  );

const exchangeToken = (client: HttpClient.HttpClient, settings: GmailSettingsShape) =>
  Effect.gen(function* () {
    const credentials = yield* settings.loadCredentials;
    const request = HttpClientRequest.post(tokenUrl).pipe(
      HttpClientRequest.bodyUrlParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
        grant_type: "refresh_token",
      }),
    );
    const response = yield* client
      .execute(request)
      .pipe(
        Effect.mapError(
          () => new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed }),
        ),
      );
    if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
      return yield* Effect.fail(new GmailRateLimitError({ reason: "unavailable" }));
    }
    if (response.status === 403) {
      const quota = yield* isQuotaResponse(response);
      if (quota) {
        return yield* Effect.fail(new GmailRateLimitError({ reason: "quota" }));
      }
    }
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      return yield* Effect.fail(new GmailCredentialsError({ reason: "invalid" }));
    }
    if (response.status !== 200) {
      return yield* Effect.fail(
        new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed }),
      );
    }
    const json = yield* response.json.pipe(
      Effect.mapError(() => new GmailCredentialsError({ reason: "invalid" })),
    );
    const decoded = yield* Schema.decodeUnknownEffect(TokenBody)(json).pipe(
      Effect.mapError(() => new GmailCredentialsError({ reason: "invalid" })),
    );
    return Redacted.make(decoded.access_token);
  }).pipe(retryTransient);

const findLabelId = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  label: string,
) =>
  Effect.gen(function* () {
    let pageToken: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const params: Query = [];
      if (pageToken !== null) params.push(["pageToken", pageToken]);
      const body = yield* gmailGet(
        client,
        accessToken,
        "/labels",
        params,
        LabelList,
        gmailAccessMessages.requestFailed,
      );
      const found = body.labels?.find((item) => item.name === label);
      if (found !== undefined) return found.id;
      pageToken = nextToken(body.nextPageToken);
      if (pageToken === null) {
        return yield* Effect.fail(
          new GmailAccessError({ message: gmailAccessMessages.labelMissing }),
        );
      }
    }
    return yield* Effect.fail(new GmailAccessError({ message: gmailAccessMessages.pageLimit }));
  });

const listMessageIds = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  labelId: string,
) =>
  Effect.gen(function* () {
    const ids: Array<string> = [];
    let pageToken: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const params: Query = [
        ["labelIds", labelId],
        ["maxResults", "100"],
      ];
      if (pageToken !== null) params.push(["pageToken", pageToken]);
      const body = yield* gmailGet(
        client,
        accessToken,
        "/messages",
        params,
        MessageList,
        gmailAccessMessages.requestFailed,
      );
      for (const message of body.messages ?? []) {
        if (!ids.includes(message.id)) ids.push(message.id);
      }
      pageToken = nextToken(body.nextPageToken);
      if (pageToken === null) return ids;
    }
    return yield* Effect.fail(new GmailAccessError({ message: gmailAccessMessages.pageLimit }));
  });

const listHistory = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  labelId: string,
  cursor: string,
) =>
  Effect.gen(function* () {
    const ids = new Set<string>();
    let pageToken: string | null = null;
    let nextCursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const params: Query = [
        ["startHistoryId", cursor],
        ["labelId", labelId],
        ["historyTypes", "messageAdded"],
        ["historyTypes", "labelAdded"],
        ["maxResults", "100"],
      ];
      if (pageToken !== null) params.push(["pageToken", pageToken]);
      const body = yield* gmailGet(
        client,
        accessToken,
        "/history",
        params,
        HistoryList,
        gmailAccessMessages.historyExpired,
      );
      const historyId = body.historyId?.trim() ?? "";
      if (historyId !== "") nextCursor = historyId;
      for (const record of body.history ?? []) {
        for (const added of record.messagesAdded ?? []) {
          if (added.message.labelIds?.includes(labelId) === true) ids.add(added.message.id);
        }
        for (const added of record.labelsAdded ?? []) {
          if (added.labelIds?.includes(labelId) === true) ids.add(added.message.id);
        }
      }
      pageToken = nextToken(body.nextPageToken);
      if (pageToken === null) {
        if (nextCursor === undefined) {
          return yield* Effect.fail(
            new GmailAccessError({ message: gmailAccessMessages.unreadable }),
          );
        }
        return { ids: [...ids], cursor: nextCursor };
      }
    }
    return yield* Effect.fail(new GmailAccessError({ message: gmailAccessMessages.pageLimit }));
  });

const readMessage = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  labelId: string,
  label: string,
  id: string,
) =>
  Effect.gen(function* () {
    const body = yield* gmailGet(
      client,
      accessToken,
      `/messages/${encodeURIComponent(id)}`,
      [
        ["format", "metadata"],
        ["metadataHeaders", "Subject"],
        ["metadataHeaders", "From"],
      ],
      MessageResponse,
      gmailAccessMessages.messageMissing,
    ).pipe(
      Effect.catchIf(
        (error) =>
          error._tag === "GmailAccessError" && error.message === gmailAccessMessages.messageMissing,
        () => Effect.succeed(null),
      ),
    );
    if (body === null) return null;
    if (body.labelIds !== undefined && !body.labelIds.includes(labelId)) return null;
    const headers = body.payload?.headers;
    return {
      id: body.id,
      threadId: body.threadId,
      historyId: body.historyId,
      label,
      subject: headerValue(headers, "subject"),
      from: headerValue(headers, "from"),
      snippet: body.snippet ?? "",
      internalDate: body.internalDate ?? "",
    };
  });

const readMessages = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  labelId: string,
  label: string,
  ids: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const messages: Array<GmailMessage> = [];
    for (const id of ids) {
      const message = yield* readMessage(client, accessToken, labelId, label, id);
      if (message !== null) messages.push(message);
    }
    return byId(messages);
  });

const listLabel = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  labelId: string,
  label: string,
) =>
  Effect.gen(function* () {
    const profile = yield* gmailGet(
      client,
      accessToken,
      "/profile",
      [],
      Profile,
      gmailAccessMessages.requestFailed,
    );
    const ids = yield* listMessageIds(client, accessToken, labelId);
    const messages = yield* readMessages(client, accessToken, labelId, label, ids);
    return { messages, cursor: profile.historyId, notice: null };
  });

const fetchLabeled = (
  client: HttpClient.HttpClient,
  settings: GmailSettingsShape,
  input: { readonly label: string; readonly cursor: string | null },
) =>
  Effect.gen(function* () {
    const accessToken = yield* exchangeToken(client, settings);
    const labelId = yield* findLabelId(client, accessToken, input.label);
    const cursor = input.cursor?.trim() ?? "";
    if (cursor === "") {
      return yield* listLabel(client, accessToken, labelId, input.label);
    }
    const history = yield* Effect.result(listHistory(client, accessToken, labelId, cursor));
    if (history._tag === "Failure") {
      const error = history.failure;
      if (
        error._tag === "GmailAccessError" &&
        error.message === gmailAccessMessages.historyExpired
      ) {
        const page = yield* listLabel(client, accessToken, labelId, input.label);
        return { ...page, notice: gmailAccessMessages.historyRelisted };
      }
      return yield* Effect.fail(error);
    }
    const messages = yield* readMessages(
      client,
      accessToken,
      labelId,
      input.label,
      history.success.ids,
    );
    return { messages, cursor: history.success.cursor, notice: null };
  });

/** Live Gmail API. Each fetch exchanges the refresh token and does not store it. */
export const GmailClientLive = Layer.effect(
  GmailClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const settings = yield* GmailSettings;
    return {
      fetchLabeled: (input) => fetchLabeled(client, settings, input),
    };
  }),
);
