import pino from "pino";

/**
 * Keys whose values never reach a log line (security review 2026-12-14). A
 * safety net only: callers must still log summaries (count, kind, subject),
 * never email bodies, links, codes, tokens or temporary passwords. Matched at
 * the top level and one level down (`{ payload: { html } }`). `code` is left
 * out on purpose: it is also the reason code on errors (ECONNRESET, Xero
 * reason codes), so one-time codes are logged under none of these names.
 */
export const LOG_REDACTED_KEYS = [
  "password",
  "tempPassword",
  "temporaryPassword",
  "newPassword",
  "token",
  "accessToken",
  "refreshToken",
  "secret",
  "clientSecret",
  "apiKey",
  "authorization",
  "cookie",
  "html",
  "text",
  "link",
  "url",
  "resetUrl",
  "resetLink",
  "inviteUrl",
  "otp",
  "verificationCode",
  "attachments",
] as const;

export const LOG_REDACT_PATHS = LOG_REDACTED_KEYS.flatMap((key) => [key, `*.${key}`]);

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: { paths: LOG_REDACT_PATHS, censor: "[redacted]" },
});
