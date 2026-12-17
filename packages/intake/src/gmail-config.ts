import { Config, Redacted } from "effect";
import { parseJobAlertSenders } from "./job-alert.ts";

/** Default in-label. `GMAIL_LABEL_IN` overrides it. */
export const defaultGmailLabelIn = "Hoppy/In";

/** Default handled-label that write-back applies. `GMAIL_LABEL_HANDLED` overrides it. */
export const defaultGmailLabelHandled = "Hoppy/Handled";

const trimLabel =
  (fallback: string) =>
  (value: string): string => {
    const trimmed = value.trim();
    return trimmed === "" ? fallback : trimmed;
  };

const secret = (name: string) =>
  Config.Redacted(name).pipe(Config.map((value) => Redacted.make(Redacted.value(value).trim())));

const labelIn = Config.String("GMAIL_LABEL_IN").pipe(
  Config.map(trimLabel(defaultGmailLabelIn)),
  Config.withDefault(defaultGmailLabelIn),
);

const labelHandled = Config.String("GMAIL_LABEL_HANDLED").pipe(
  Config.map(trimLabel(defaultGmailLabelHandled)),
  Config.withDefault(defaultGmailLabelHandled),
);

/** Days of job-alert mail a fetch looks back over. `HOPPY_JOB_ALERT_DAYS` overrides it. */
export const defaultJobAlertDays = 3;

const jobAlertSenders = Config.String("HOPPY_JOB_ALERT_FROM").pipe(
  Config.map(parseJobAlertSenders),
  Config.withDefault([] as ReadonlyArray<string>),
);

const jobAlertDays = Config.Int("HOPPY_JOB_ALERT_DAYS").pipe(
  Config.map((days) => (days >= 1 && days <= 30 ? days : defaultJobAlertDays)),
  Config.withDefault(defaultJobAlertDays),
);

/** Job-alert senders and the lookback, read when the intake source layer is built. No senders means no alert search. */
export const gmailJobAlerts = Config.all({ senders: jobAlertSenders, days: jobAlertDays });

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
  labelHandled,
});

/** Label field of {@link GmailConfig}. Safe to read when credentials are absent. */
export const gmailLabel = labelIn;

/** Handled-label field of {@link GmailConfig}. */
export const gmailLabelHandled = labelHandled;

/** Credential fields of {@link GmailConfig}. */
export const gmailCredentials = Config.all({
  clientId,
  clientSecret,
  refreshToken,
});
