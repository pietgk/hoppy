import {
  Cause,
  ConfigProvider,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { Headers, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientError } from "effect/http/HttpClientError";
import { gmailCredentials } from "./gmail-config.ts";
import { jobAlertQuery, matchesJobAlertSender } from "./job-alert.ts";

/**
 * Fixed failure text. Credential values, mailbox addresses, and message
 * bodies never go into these strings.
 */
export const gmailAccessMessages = {
  tokenRequestFailed: "Gmail token request failed",
  requestFailed: "Gmail request failed",
  unreadable: "Gmail response could not be read",
  labelMissing: "Gmail label was not found",
  messageMissing: "Gmail message was not found",
  labelCreateFailed: "Gmail label could not be created",
  historyRelisted: "Gmail history cursor expired; listed the label again",
  pageLimit: "Gmail list exceeded the page limit",
  rateLimited: "Gmail rate limit was reached",
  timedOut: "Gmail request timed out",
} as const;

/** One Gmail request, including its retries, must finish within this budget per attempt. */
const requestTimeout = "10 seconds";

/** Shorter than the Gmail access-token lifetime of one hour. */
const accessTokenTtl = "45 minutes";

/** How many times a rate-limited request is retried after the first attempt. */
const retryLimit = 3;

/** Cap a Retry-After delay so one header cannot stall a fetch. */
const maxRetryAfter = Duration.seconds(60);

export const gmailRequestFailed = (status: number): string =>
  `${gmailAccessMessages.requestFailed} (${status})`;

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

export interface GmailStatusInput<E404> {
  readonly kind: "gmail" | "token";
  readonly status: number;
  readonly quota: boolean;
  readonly retryAfter: number | null;
  readonly notFound: E404;
}

/** Maps an HTTP status to a Gmail error. A 2xx status returns null. */
export const gmailStatusError = <E404>(
  input: GmailStatusInput<E404>,
): GmailCredentialsError | GmailAccessError | GmailRateLimited | E404 | null => {
  if (input.status >= 200 && input.status < 300) return null;
  const limited = () => new GmailRateLimited({ retryAfter: input.retryAfter });
  if (input.kind === "token") {
    if (input.status === 429 || (input.status >= 500 && input.status <= 599)) return limited();
    if (input.status === 403 && input.quota) return limited();
    if (input.status === 400 || input.status === 401 || input.status === 403) {
      return new GmailCredentialsError({ reason: "invalid" });
    }
    return new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed });
  }
  if (input.status === 401) return new GmailCredentialsError({ reason: "invalid" });
  if (input.status === 403) {
    return input.quota ? limited() : new GmailCredentialsError({ reason: "invalid" });
  }
  if (input.status === 429 || (input.status >= 500 && input.status <= 599)) return limited();
  if (input.status === 404) return input.notFound;
  return new GmailAccessError({ message: gmailRequestFailed(input.status) });
};

const isRateLimited = Predicate.isTagged("GmailRateLimited");

const retryAfterDelay = (error: unknown): Duration.Duration | undefined => {
  if (!isRateLimited(error) || !(error instanceof GmailRateLimited) || error.retryAfter === null) {
    return undefined;
  }
  return Duration.min(Duration.seconds(error.retryAfter), maxRetryAfter);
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
      while: (error: E) => isRateLimited(error),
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
  /**
   * The subscriptions whose senders match the mail's From address, in
   * consumer order (ADR 0016). Absent when none did, and in rows stored before subscriptions.
   */
  routes: Schema.optional(
    Schema.Array(Schema.Struct({ consumer: Schema.String, kind: Schema.String })),
  ),
  /** Set on rows stored under ADR 0014's sender setting, which a later item reads as kind `job-alert`. */
  jobAlert: Schema.optional(Schema.Boolean),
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
  /**
   * One Gmail search per subscription: mail from its senders on or after `after`
   * (`YYYY/MM/DD`) is fetched as well, with or without the label. A message found by several
   * searches, or by a search and the label, is fetched once. Every message carries the routes
   * of all subscriptions whose senders match its From address.
   */
  readonly subscriptions: ReadonlyArray<GmailSubscriptionSearch>;
}

export interface GmailSubscriptionSearch {
  readonly consumer: string;
  readonly kind: string;
  readonly senders: ReadonlyArray<string>;
  readonly after: string;
}

export interface GmailAddLabelInput {
  readonly messageId: string;
  /** Label name. It is created when the mailbox has no such label. */
  readonly label: string;
}

type GmailFailure = GmailCredentialsError | GmailAccessError | GmailRateLimited;

export interface GmailClientShape {
  readonly fetchLabeled: (input: GmailFetchInput) => Effect.Effect<GmailPage, GmailFailure>;
  /**
   * Adds one label to one message and removes nothing. Adding a label the message already
   * has succeeds, so a repeated call is harmless. Needs the `gmail.modify` scope.
   */
  readonly addLabel: (input: GmailAddLabelInput) => Effect.Effect<void, GmailFailure>;
}

/** Gmail access. Tests provide a scripted HttpClient; the live layer calls the API. */
export class GmailClient extends Context.Service<GmailClient, GmailClientShape>()(
  "@hoppy/intake/GmailClient",
) {}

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

const CreatedLabel = Schema.Struct({ id: Schema.NonEmptyString });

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

interface PageCursor {
  readonly token: string | null;
  readonly page: number;
}

const nextToken = (value: string | undefined): string | null => {
  const token = value?.trim() ?? "";
  return token === "" ? null : token;
};

const headerValue = (
  headers: ReadonlyArray<{ readonly name: string; readonly value: string }> | undefined,
  name: string,
): string => headers?.find((item) => item.name.toLowerCase() === name)?.value ?? "";

const byId = (messages: ReadonlyArray<GmailMessage>): Array<GmailMessage> =>
  [...messages].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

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

const quotaExceeded = (response: { readonly json: Effect.Effect<unknown, unknown> }) =>
  response.json.pipe(
    Effect.flatMap((json) => Schema.decodeUnknownEffect(GoogleErrorBody)(json)),
    Effect.map(
      (body) =>
        body.error?.errors?.some(
          (item) => item.reason !== undefined && quotaReasons.has(item.reason),
        ) === true,
    ),
    Effect.catch(() => Effect.succeed(false)),
  );

const isTimeout = (error: HttpClientError): boolean =>
  error.reason._tag === "TransportError" && Cause.isTimeoutError(error.reason.cause);

interface RequestOptions<E404> {
  readonly kind: "gmail" | "token";
  readonly notFound: E404;
  readonly decodeError: GmailAccessError | GmailCredentialsError;
  readonly transportError: GmailAccessError;
}

const failFromHttp = <E404>(error: HttpClientError, options: RequestOptions<E404>) =>
  Effect.gen(function* () {
    if (isTimeout(error)) {
      return yield* Effect.fail(new GmailRateLimited({ retryAfter: null }));
    }
    if (error.reason._tag !== "StatusCodeError") {
      return yield* Effect.fail(options.transportError);
    }
    const response = error.reason.response;
    const quota = response.status === 403 ? yield* quotaExceeded(response) : false;
    const mapped = gmailStatusError({
      kind: options.kind,
      status: response.status,
      quota,
      retryAfter: retryAfterSeconds(response.headers),
      notFound: options.notFound,
    });
    return yield* Effect.fail(mapped ?? options.decodeError);
  });

const execute = <S extends Schema.Constraint, E404, R>(
  send: Effect.Effect<
    { readonly json: Effect.Effect<unknown, HttpClientError> },
    HttpClientError,
    R
  >,
  schema: S,
  options: RequestOptions<E404>,
) =>
  retryTransient(
    Effect.gen(function* () {
      const response = yield* send.pipe(
        Effect.catchTag("HttpClientError", (error) => failFromHttp(error, options)),
      );
      const json = yield* response.json.pipe(Effect.mapError(() => options.decodeError));
      return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.catchTag("SchemaError", () => Effect.fail(options.decodeError)),
      );
    }),
  );

const gmailOptions = <E404>(notFound: E404): RequestOptions<E404> => ({
  kind: "gmail",
  notFound,
  decodeError: new GmailAccessError({ message: gmailAccessMessages.unreadable }),
  transportError: new GmailAccessError({ message: gmailAccessMessages.requestFailed }),
});

const tokenOptions = (): RequestOptions<GmailAccessError> => ({
  kind: "token",
  notFound: new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed }),
  decodeError: new GmailCredentialsError({ reason: "invalid" }),
  transportError: new GmailAccessError({ message: gmailAccessMessages.tokenRequestFailed }),
});

const requestFailed = () => new GmailAccessError({ message: gmailAccessMessages.requestFailed });

const gmailGet = <S extends Schema.Constraint, E404>(
  client: HttpClient.HttpClient,
  path: string,
  urlParams: Query,
  schema: S,
  notFound: E404,
) => execute(client.get(path, { urlParams }), schema, gmailOptions(notFound));

const gmailPost = <S extends Schema.Constraint, E404>(
  client: HttpClient.HttpClient,
  path: string,
  body: unknown,
  schema: S,
  notFound: E404,
) =>
  execute(
    client.execute(HttpClientRequest.post(path).pipe(HttpClientRequest.bodyJsonUnsafe(body))),
    schema,
    gmailOptions(notFound),
  );

const blankSecret = (value: Redacted.Redacted<string>): boolean => Redacted.value(value) === "";

const exchangeToken = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const credentials = yield* gmailCredentials.pipe(
      Effect.catchTag("ConfigError", () =>
        Effect.fail(new GmailCredentialsError({ reason: "missing" })),
      ),
    );
    if (
      blankSecret(credentials.clientId) ||
      blankSecret(credentials.clientSecret) ||
      blankSecret(credentials.refreshToken)
    ) {
      return yield* Effect.fail(new GmailCredentialsError({ reason: "missing" }));
    }
    const request = HttpClientRequest.post(tokenUrl).pipe(
      HttpClientRequest.bodyUrlParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
        grant_type: "refresh_token",
      }),
    );
    const decoded = yield* execute(client.execute(request), TokenBody, tokenOptions());
    return Redacted.make(decoded.access_token);
  }).pipe(retryTransient);

const pageLimit = () => new GmailAccessError({ message: gmailAccessMessages.pageLimit });

const firstPage: PageCursor = { token: null, page: 0 };

const nextPage = (next: string | null, page: number): Option.Option<PageCursor> =>
  next === null ? Option.none() : Option.some({ token: next, page });

const paginate = <A, E, R>(
  load: (
    pageToken: string | null,
  ) => Effect.Effect<{ readonly value: A; readonly nextPageToken: string | undefined }, E, R>,
) =>
  Stream.runCollect(
    Stream.paginate(firstPage, (state) =>
      Effect.gen(function* () {
        if (state.page >= maxPages) return yield* Effect.fail(pageLimit());
        const loaded = yield* load(state.token);
        return [[loaded.value], nextPage(nextToken(loaded.nextPageToken), state.page + 1)] as const;
      }),
    ),
  );

const findLabelId = (client: HttpClient.HttpClient, label: string) =>
  Effect.gen(function* () {
    const found = yield* Stream.runCollect(
      Stream.paginate(firstPage, (state) =>
        Effect.gen(function* () {
          if (state.page >= maxPages) return yield* Effect.fail(pageLimit());
          const params: Query = [];
          if (state.token !== null) params.push(["pageToken", state.token]);
          const body = yield* gmailGet(client, "/labels", params, LabelList, requestFailed());
          const match = body.labels?.find((item) => item.name === label);
          const next = nextToken(body.nextPageToken);
          const stop = match !== undefined || next === null;
          return [
            match === undefined ? [] : [match.id],
            stop ? Option.none() : nextPage(next, state.page + 1),
          ] as const;
        }),
      ),
    );
    const id = found[0];
    if (id === undefined) {
      return yield* Effect.fail(
        new GmailAccessError({ message: gmailAccessMessages.labelMissing }),
      );
    }
    return id;
  });

/**
 * A 409 means another caller created the label first, so the label is looked up again
 * instead of failing the write-back.
 */
const ensureLabelId = (client: HttpClient.HttpClient, label: string) =>
  findLabelId(client, label).pipe(
    Effect.catchIf(
      (error) =>
        error._tag === "GmailAccessError" && error.message === gmailAccessMessages.labelMissing,
      () =>
        gmailPost(
          client,
          "/labels",
          { name: label, labelListVisibility: "labelShow", messageListVisibility: "show" },
          CreatedLabel,
          new GmailAccessError({ message: gmailAccessMessages.labelCreateFailed }),
        ).pipe(
          Effect.map((created) => created.id),
          Effect.catchTag("GmailAccessError", (error) =>
            error.message === gmailAccessMessages.labelCreateFailed ||
            error.message === gmailRequestFailed(409)
              ? findLabelId(client, label)
              : Effect.fail(error),
          ),
        ),
    ),
  );

const addLabel = (
  http: HttpClient.HttpClient,
  accessToken: Effect.Effect<Redacted.Redacted<string>, GmailFailure>,
  input: GmailAddLabelInput,
) =>
  Effect.gen(function* () {
    const token = yield* accessToken;
    const client = http.pipe(
      HttpClient.mapRequest(HttpClientRequest.prependUrl(gmailRoot)),
      HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
    );
    const labelId = yield* ensureLabelId(client, input.label);
    yield* gmailPost(
      client,
      `/messages/${encodeURIComponent(input.messageId)}/modify`,
      { addLabelIds: [labelId] },
      MessageRef,
      new GmailAccessError({ message: gmailAccessMessages.messageMissing }),
    );
  });

/** Ids of the messages a list request matches, `selector` being its `labelIds` or `q` parameter. */
const listMessageIds = (client: HttpClient.HttpClient, selector: readonly [string, string]) =>
  Effect.gen(function* () {
    const pages = yield* paginate((pageToken) => {
      const params: Query = [selector, ["maxResults", "100"]];
      if (pageToken !== null) params.push(["pageToken", pageToken]);
      return gmailGet(client, "/messages", params, MessageList, requestFailed()).pipe(
        Effect.map((body) => ({ value: body.messages ?? [], nextPageToken: body.nextPageToken })),
      );
    });
    const ids: Array<string> = [];
    for (const messages of pages) {
      for (const message of messages) {
        if (!ids.includes(message.id)) ids.push(message.id);
      }
    }
    return ids;
  });

const listHistory = (client: HttpClient.HttpClient, labelId: string, cursor: string) =>
  Effect.gen(function* () {
    const pages = yield* paginate((pageToken) => {
      const params: Query = [
        ["startHistoryId", cursor],
        ["labelId", labelId],
        ["historyTypes", "messageAdded"],
        ["historyTypes", "labelAdded"],
        ["maxResults", "100"],
      ];
      if (pageToken !== null) params.push(["pageToken", pageToken]);
      return gmailGet(client, "/history", params, HistoryList, new GmailHistoryExpired()).pipe(
        Effect.map((body) => ({ value: body, nextPageToken: body.nextPageToken })),
      );
    });
    const ids = new Set<string>();
    let nextCursor: string | undefined;
    for (const body of pages) {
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
    }
    if (nextCursor === undefined) {
      return yield* Effect.fail(new GmailAccessError({ message: gmailAccessMessages.unreadable }));
    }
    return { ids: [...ids], cursor: nextCursor };
  });

/**
 * Reads one message's subject and sender. With a `labelId`, a message without that label is
 * skipped. Without one, as for a search hit, a message whose sender is not in `senders` is
 * skipped, because Gmail's `from:` also matches display names and longer addresses.
 */
const readMessage = (
  client: HttpClient.HttpClient,
  scope: { readonly labelId: string | null; readonly label: string },
  subscriptions: ReadonlyArray<GmailSubscriptionSearch>,
  id: string,
) =>
  Effect.gen(function* () {
    const body = yield* gmailGet(
      client,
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
    if (
      scope.labelId !== null &&
      body.labelIds !== undefined &&
      !body.labelIds.includes(scope.labelId)
    ) {
      return null;
    }
    const headers = body.payload?.headers;
    const from = headerValue(headers, "from");
    const routes = routesOf(subscriptions, from);
    if (scope.labelId === null && routes.length === 0) return null;
    return {
      id: body.id,
      threadId: body.threadId,
      historyId: body.historyId,
      label: scope.label,
      subject: headerValue(headers, "subject"),
      from,
      snippet: body.snippet ?? "",
      internalDate: body.internalDate ?? "",
      ...(routes.length > 0 ? { routes } : {}),
    };
  });

const messageConcurrency = 4;

const readMessages = (
  client: HttpClient.HttpClient,
  scope: { readonly labelId: string | null; readonly label: string },
  subscriptions: ReadonlyArray<GmailSubscriptionSearch>,
  ids: ReadonlyArray<string>,
  knownIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const known = new Set(knownIds);
    const pending = ids.filter((id) => !known.has(id));
    const loaded = yield* Effect.forEach(
      pending,
      (id) => readMessage(client, scope, subscriptions, id),
      {
        concurrency: messageConcurrency,
      },
    );
    const messages: Array<GmailMessage> = [];
    for (const message of loaded) {
      if (message !== null) messages.push(message);
    }
    return byId(messages);
  });

const listLabel = (
  client: HttpClient.HttpClient,
  labelId: string,
  label: string,
  subscriptions: ReadonlyArray<GmailSubscriptionSearch>,
  knownIds: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const profile = yield* gmailGet(client, "/profile", [], Profile, requestFailed());
    const ids = yield* listMessageIds(client, ["labelIds", labelId]);
    const messages = yield* readMessages(client, { labelId, label }, subscriptions, ids, knownIds);
    return { messages, cursor: profile.historyId, notice: null };
  });

/**
 * The subscriptions whose senders match the From address, by consumer name. Gmail's `from:`
 * also matches display names and longer addresses, so the address is what counts. Every
 * message is routed this way, labelled or found by a search, so a labelled mail from a
 * subscribed sender is routed whatever the search window.
 */
const routesOf = (subscriptions: ReadonlyArray<GmailSubscriptionSearch>, from: string) =>
  subscriptions
    .filter((search) => matchesJobAlertSender(from, search.senders))
    .map((search) => ({ consumer: search.consumer, kind: search.kind }))
    .sort((a, b) => (a.consumer < b.consumer ? -1 : a.consumer > b.consumer ? 1 : 0));

/** The ids each subscription's search returns, once each. */
const searchSubscriptions = (
  client: HttpClient.HttpClient,
  searches: ReadonlyArray<GmailSubscriptionSearch>,
) =>
  Effect.gen(function* () {
    const ids = new Set<string>();
    for (const search of searches) {
      for (const id of yield* listMessageIds(client, [
        "q",
        jobAlertQuery(search.senders, search.after),
      ])) {
        ids.add(id);
      }
    }
    return [...ids];
  });

const fetchLabeled = (
  http: HttpClient.HttpClient,
  accessToken: Effect.Effect<
    Redacted.Redacted<string>,
    GmailCredentialsError | GmailAccessError | GmailRateLimited
  >,
  input: GmailFetchInput,
) =>
  Effect.gen(function* () {
    const token = yield* accessToken;
    const client = http.pipe(
      HttpClient.mapRequest(HttpClientRequest.prependUrl(gmailRoot)),
      HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
    );
    const labelId = yield* findLabelId(client, input.label);
    const subscriptions = input.subscriptions;
    const cursor = input.cursor?.trim() ?? "";
    const labeled =
      cursor === ""
        ? yield* listLabel(client, labelId, input.label, subscriptions, input.knownIds)
        : yield* listHistory(client, labelId, cursor).pipe(
            Effect.flatMap((history) =>
              readMessages(
                client,
                { labelId, label: input.label },
                subscriptions,
                history.ids,
                input.knownIds,
              ).pipe(
                Effect.map((messages) => ({ messages, cursor: history.cursor, notice: null })),
              ),
            ),
            Effect.catchTag("GmailHistoryExpired", () =>
              listLabel(client, labelId, input.label, subscriptions, input.knownIds).pipe(
                Effect.map((page) => ({ ...page, notice: gmailAccessMessages.historyRelisted })),
              ),
            ),
          );
    if (subscriptions.length === 0) return labeled;
    const found = yield* searchSubscriptions(client, subscriptions);
    const rest = yield* readMessages(client, { labelId: null, label: "" }, subscriptions, found, [
      ...input.knownIds,
      ...labeled.messages.map((message) => message.id),
    ]);
    return { ...labeled, messages: byId([...labeled.messages, ...rest]) };
  });

/** Live Gmail API. The access token is cached; the refresh token is not stored. */
export const GmailClientLive = Layer.effect(
  GmailClient,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const provider = yield* ConfigProvider.ConfigProvider;
    const timed = http.pipe(HttpClient.timeout(requestTimeout), HttpClient.filterStatusOk);
    const accessToken = yield* exchangeToken(timed).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? accessTokenTtl : 0)),
    );
    return {
      fetchLabeled: (input) => fetchLabeled(timed, accessToken, input),
      addLabel: (input) => addLabel(timed, accessToken, input),
    };
  }),
);
