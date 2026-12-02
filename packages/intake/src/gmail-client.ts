import { Context, Duration, Effect, Layer, Redacted, Schedule, Schema } from "effect";
import { Headers, HttpClient, HttpClientRequest } from "effect/http";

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
  historyRelisted: "Gmail history cursor expired; listed the label again",
  pageLimit: "Gmail list exceeded the page limit",
  rateLimited: "Gmail rate limit was reached",
  timedOut: "Gmail request timed out",
} as const;

/** One Gmail request, including its retries, must finish within this budget per attempt. */
const requestTimeout = "10 seconds";

/** How many times a rate-limited request is retried after the first attempt. */
const retryLimit = 3;

/** Cap a Retry-After delay so one header cannot stall a fetch. */
const maxRetryAfter = Duration.seconds(60);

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

/** `history.list` no longer has this history id. The fetch lists the label again. */
export class GmailHistoryExpired extends Schema.TaggedError<GmailHistoryExpired>()(
  "GmailHistoryExpired",
  {},
) {}

/** `messages.get` returned 404. That message is skipped. */
export class GmailMessageNotFound extends Schema.TaggedError<GmailMessageNotFound>()(
  "GmailMessageNotFound",
  {},
) {}

/**
 * Quota, HTTP 429, HTTP 5xx, or a timed-out request.
 * `retryAfter` is seconds from a Retry-After header, or null when the header is absent.
 */
export class GmailRateLimited extends Schema.TaggedError<GmailRateLimited>()("GmailRateLimited", {
  retryAfter: Schema.NullOr(Schema.Number),
}) {}

const quotaReasons = new Set(["rateLimitExceeded", "userRateLimitExceeded"]);

const retryAfterDelay = (error: unknown): Duration.Duration | undefined => {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "GmailRateLimited" &&
    "retryAfter" in error &&
    typeof error.retryAfter === "number"
  ) {
    return Duration.min(Duration.seconds(error.retryAfter), maxRetryAfter);
  }
  return undefined;
};

/** Exponential backoff from 1 second, with jitter, at most three retries. */
const transientRetry = Schedule.exponential("1 second").pipe(
  Schedule.jittered,
  Schedule.upTo({ times: retryLimit }),
  Schedule.modifyDelay(({ input, duration }) => {
    const headerDelay = retryAfterDelay(input);
    return Effect.succeed(
      headerDelay === undefined ? duration : Duration.max(duration, headerDelay),
    );
  }),
);

const retryTransient = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.retry({
      while: (error: E) =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "GmailRateLimited",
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

export interface GmailFetchInput {
  readonly label: string;
  readonly cursor: string | null;
  /** Message ids already stored. A history relist does not call messages.get for these. */
  readonly knownIds: ReadonlyArray<string>;
}

export interface GmailClientShape {
  readonly fetchLabeled: (
    input: GmailFetchInput,
  ) => Effect.Effect<
    GmailPage,
    GmailCredentialsError | GmailAccessError | GmailRateLimited | GmailHistoryExpired
  >;
}

/** Gmail access. Tests provide an in-memory layer; the live layer calls the API. */
export class GmailClient extends Context.Service<GmailClient, GmailClientShape>()(
  "@hoppy/intake/GmailClient",
) {}

export interface GmailMailbox {
  readonly messages: Array<GmailMessage>;
  historyId: string;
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

/**
 * In-memory mailbox. A null cursor lists every message with the label.
 * A history cursor lists only messages whose history id is newer.
 * It does not retry, follow redirects, or relist an expired history id.
 */
export const gmailClientLayer = (mailbox: GmailMailbox): Layer.Layer<GmailClient> =>
  Layer.succeed(GmailClient, {
    fetchLabeled: (input) =>
      Effect.sync(() => {
        const labeled = byId(mailbox.messages.filter((message) => message.label === input.label));
        const cursor = input.cursor?.trim() ?? "";
        if (cursor === "") {
          return { messages: labeled, cursor: mailbox.historyId, notice: null };
        }
        const fresh = labeled.filter((message) => historyOrder(cursor, message.historyId) === -1);
        return { messages: byId(fresh), cursor: mailbox.historyId, notice: null };
      }),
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

const retryAfterSeconds = (headers: Headers.Headers): number | null => {
  const raw = Headers.get(headers, "retry-after");
  if (raw._tag !== "Some") return null;
  const parsed = Headers.parseRetryAfter(raw.value);
  if (parsed._tag !== "Success") return null;
  const seconds = Math.ceil(
    Duration.toSeconds(Headers.retryAfterDelay(parsed.success, Date.now())),
  );
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.min(seconds, Duration.toSeconds(maxRetryAfter));
};

const rateLimited = (headers: Headers.Headers) =>
  new GmailRateLimited({ retryAfter: retryAfterSeconds(headers) });

const withRequestTimeout = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: requestTimeout,
      orElse: () => Effect.fail(new GmailRateLimited({ retryAfter: null })),
    }),
  );

const gmailGet = <S extends Schema.Constraint, E404>(
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  path: string,
  urlParams: Query,
  schema: S,
  notFound: E404,
) =>
  retryTransient(
    Effect.gen(function* () {
      const response = yield* withRequestTimeout(
        client
          .get(`${gmailRoot}${path}`, {
            headers: { authorization: `Bearer ${Redacted.value(accessToken)}` },
            urlParams,
          })
          .pipe(
            Effect.mapError(
              () => new GmailAccessError({ message: gmailAccessMessages.requestFailed }),
            ),
          ),
      );
      if (response.status === 401) {
        return yield* Effect.fail(new GmailCredentialsError({ reason: "invalid" }));
      }
      if (response.status === 403) {
        const quota = yield* isQuotaResponse(response);
        if (quota) return yield* Effect.fail(rateLimited(response.headers));
        return yield* Effect.fail(new GmailCredentialsError({ reason: "invalid" }));
      }
      if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
        return yield* Effect.fail(rateLimited(response.headers));
      }
      if (response.status === 404) {
        return yield* Effect.fail(notFound);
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
    const response = yield* withRequestTimeout(
      client
        .execute(request)
        .pipe(
          Effect.mapError(
            () => new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed }),
          ),
        ),
    );
    if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
      return yield* Effect.fail(rateLimited(response.headers));
    }
    if (response.status === 403) {
      const quota = yield* isQuotaResponse(response);
      if (quota) return yield* Effect.fail(rateLimited(response.headers));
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
        new GmailAccessError({ message: gmailAccessMessages.requestFailed }),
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
        new GmailAccessError({ message: gmailAccessMessages.requestFailed }),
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
        new GmailHistoryExpired(),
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
      new GmailMessageNotFound(),
    ).pipe(Effect.catchTag("GmailMessageNotFound", () => Effect.succeed(null)));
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

const messageConcurrency = 4;

const readMessages = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  labelId: string,
  label: string,
  ids: ReadonlyArray<string>,
  knownIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const known = new Set(knownIds);
    const pending = ids.filter((id) => !known.has(id));
    const loaded = yield* Effect.forEach(
      pending,
      (id) => readMessage(client, accessToken, labelId, label, id),
      { concurrency: messageConcurrency },
    );
    const messages: Array<GmailMessage> = [];
    for (const message of loaded) {
      if (message !== null) messages.push(message);
    }
    return byId(messages);
  });

const listLabel = (
  client: HttpClient.HttpClient,
  accessToken: Redacted.Redacted<string>,
  labelId: string,
  label: string,
  knownIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const profile = yield* gmailGet(
      client,
      accessToken,
      "/profile",
      [],
      Profile,
      new GmailAccessError({ message: gmailAccessMessages.requestFailed }),
    );
    const ids = yield* listMessageIds(client, accessToken, labelId);
    const messages = yield* readMessages(client, accessToken, labelId, label, ids, knownIds);
    return { messages, cursor: profile.historyId, notice: null };
  });

const fetchLabeled = (
  client: HttpClient.HttpClient,
  settings: GmailSettingsShape,
  input: GmailFetchInput,
) =>
  Effect.gen(function* () {
    const accessToken = yield* exchangeToken(client, settings);
    const labelId = yield* findLabelId(client, accessToken, input.label);
    const cursor = input.cursor?.trim() ?? "";
    if (cursor === "") {
      return yield* listLabel(client, accessToken, labelId, input.label, input.knownIds);
    }
    return yield* Effect.gen(function* () {
      const history = yield* listHistory(client, accessToken, labelId, cursor);
      const messages = yield* readMessages(
        client,
        accessToken,
        labelId,
        input.label,
        history.ids,
        input.knownIds,
      );
      return { messages, cursor: history.cursor, notice: null };
    }).pipe(
      Effect.catchTag("GmailHistoryExpired", () =>
        listLabel(client, accessToken, labelId, input.label, input.knownIds).pipe(
          Effect.map((page) => ({ ...page, notice: gmailAccessMessages.historyRelisted })),
        ),
      ),
    );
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
