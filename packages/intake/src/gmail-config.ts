import { Config, Redacted } from "effect";

/** Default in-label. `GMAIL_LABEL_IN` overrides it. */
export const defaultGmailLabelIn = "Hoppy/In";

const trimLabel = (value: string): string => {
  const trimmed = value.trim();
  return trimmed === "" ? defaultGmailLabelIn : trimmed;
};

const secret = (name: string) =>
  Config.Redacted(name).pipe(Config.map((value) => Redacted.make(Redacted.value(value).trim())));

const labelIn = Config.String("GMAIL_LABEL_IN").pipe(
  Config.map(trimLabel),
  Config.withDefault(defaultGmailLabelIn),
);

const clientId = secret("GMAIL_CLIENT_ID");
const clientSecret = secret("GMAIL_CLIENT_SECRET");
const refreshToken = secret("GMAIL_REFRESH_TOKEN");

/**
 * Gmail settings. Secrets are redacted. A missing or blank label is `Hoppy/In`.
 * Credential values are checked when an access token is requested.
 */
export const GmailConfig = Config.all({
  clientId,
  clientSecret,
  refreshToken,
  labelIn,
});

/** Label field of {@link GmailConfig}. Safe to read when credentials are absent. */
export const gmailLabel = labelIn;

/** Credential fields of {@link GmailConfig}. */
export const gmailCredentials = Config.all({
  clientId,
  clientSecret,
  refreshToken,
});
