import type { AccountError } from "./types";

const MESSAGES: Record<AccountError, string> = {
  account_unavailable: "Premium sign-in isn't available in this build of CoreTools.",
  account_network: "Couldn't reach the CoreTools account server. Check your connection and try again.",
  account_invalid_email: "That doesn't look like an email address.",
  account_rate_limited: "Too many codes asked for. Please wait a while and try again.",
  account_invalid_code: "That code isn't right. Check the latest email and try again.",
  account_code_expired: "That code has expired. Ask for a new one.",
  account_too_many_attempts: "Too many wrong tries for that code. Ask for a new one.",
  account_signed_out: "Your sign-in ended. Please sign in again.",
  account_plan_unavailable: "That plan isn't on sale right now.",
  account_server: "The account server had a problem. Please try again shortly.",
  account_keychain:
    "CoreTools couldn't use this computer's credential store (Windows Credential Manager or Keychain) to keep you signed in.",
  account_bad_response: "The account server sent an answer CoreTools couldn't verify. Please try again.",
};

/** The token an account bridge rejected with (an Error's message, or a string from Rust). */
export function accountErrorToken(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "";
}

export function describeAccountError(error: unknown): string {
  const token = accountErrorToken(error);
  return MESSAGES[token as AccountError] ?? "Something went wrong. Please try again.";
}
